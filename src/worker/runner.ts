// Runs one sync job by the rules in _note/migration_plan.md §6:
//   lock → run record → fetch → keep payload → parse (contract) → empty check → files →
//   one BEGIN IMMEDIATE transaction (files + write) → run record. Any error rolls back,
//   so the previous data keeps serving.

import { hostname } from 'node:os'
import { and, desc, eq, gt, lt, notInArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/open.ts'
import { jobLock, syncPayload, syncRun } from '../db/schema.ts'
import { insertFiles, prepareFiles } from './files.ts'
import type { JobContext, SyncJob, Trigger, WriteStats } from './types.ts'
import { nowUtc, redact } from './util.ts'

const PAYLOADS_KEPT = 5
const DEFAULT_TIMEOUT_MS = 10 * 60_000

export interface RunResult {
  runId: number
  job: string
  status: 'ok' | 'partial' | 'failed' | 'skipped'
  stats: WriteStats
  failedItems: { id: string; reason: string }[]
  error: string | null
  durationMs: number
}

export class EmptyPayloadError extends Error {
  constructor(job: string) {
    super(`${job}: the upstream returned nothing; keeping the current data`)
  }
}

export async function runJob(db: Db, job: SyncJob, trigger: Trigger, log: (m: string) => void = console.log): Promise<RunResult> {
  const started = Date.now()
  const timeoutMs = job.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const holder = `${hostname()}:${process.pid}`

  // ---- record the run, then take the lock (a run already in progress wins)
  const [run] = await db
    .insert(syncRun)
    .values({ job: job.name, trigger, status: 'running', startedAt: nowUtc() })
    .returning({ id: syncRun.id })
  const runId = run.id

  const locked = await acquireLock(db, job.name, holder, runId, timeoutMs + 60_000)
  if (!locked.ok) {
    const error = `already running (run ${locked.runId})`
    await finish(db, runId, 'skipped', {}, error, started)
    log(`${job.name}: skipped, ${error}`)
    return { runId, job: job.name, status: 'skipped', stats: {}, failedItems: [], error, durationMs: Date.now() - started }
  }

  const failedItems: { id: string; reason: string }[] = []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`timed out after ${timeoutMs / 1000} s`)), timeoutMs)
  const ctx: JobContext = {
    db,
    runId,
    trigger,
    signal: controller.signal,
    log: (m) => log(`${job.name}: ${redact(m)}`),
    itemFailed: (id, reason) => {
      failedItems.push({ id, reason: redact(reason) })
      log(`${job.name}: item ${id} failed: ${redact(reason)}`)
    },
  }

  let status: RunResult['status'] = 'failed'
  let stats: WriteStats = {}
  let error: string | null = null
  try {
    const raw = await job.fetch(ctx)
    if (job.storePayload !== false && raw !== undefined) await keepPayload(db, job.name, runId, raw)

    let parsed: unknown
    try {
      parsed = job.parse(raw, ctx)
    } catch (e) {
      if (e instanceof z.ZodError) throw new Error(`${job.name}: the payload does not match the contract\n${z.prettifyError(e).slice(0, 2000)}`)
      throw e
    }
    if (!job.allowEmpty && job.isEmpty?.(parsed)) throw new EmptyPayloadError(job.name)

    const prepared = await prepareFiles(db, job.files?.(parsed, ctx) ?? [], ctx)
    controller.signal.throwIfAborted()

    stats = await db.transaction(
      async (tx) => {
        await insertFiles(tx, prepared)
        return job.write(parsed, tx, { ...ctx, files: prepared.map })
      },
      { behavior: 'immediate' },
    )
    if (prepared.downloaded || prepared.reused) stats = { ...stats, filesDownloaded: prepared.downloaded, filesReused: prepared.reused }
    await job.after?.(ctx)
    status = failedItems.length ? 'partial' : 'ok'
  } catch (e) {
    error = redact(controller.signal.aborted ? String((controller.signal.reason as Error)?.message ?? e) : (e as Error).message)
    status = 'failed'
  } finally {
    clearTimeout(timer)
    if (failedItems.length) stats = { ...stats, failedItems: failedItems.map((f) => `${f.id}: ${f.reason}`).slice(0, 50) }
    await finish(db, runId, status, stats, error, started)
    await db.delete(jobLock).where(and(eq(jobLock.job, job.name), eq(jobLock.holder, holder)))
  }

  log(`${job.name}: ${status}${error ? ` — ${error.split('\n')[0]}` : ''} (${Date.now() - started} ms)`)
  return { runId, job: job.name, status, stats, failedItems, error, durationMs: Date.now() - started }
}

async function acquireLock(db: Db, job: string, holder: string, runId: number, ttlMs: number) {
  return db.transaction(
    async (tx) => {
      const now = nowUtc()
      const [current] = await tx.select().from(jobLock).where(and(eq(jobLock.job, job), gt(jobLock.lockedUntil, now)))
      if (current) return { ok: false as const, runId: current.runId }
      const lockedUntil = new Date(Date.now() + ttlMs).toISOString()
      await tx
        .insert(jobLock)
        .values({ job, holder, runId, lockedUntil })
        .onConflictDoUpdate({ target: jobLock.job, set: { holder, runId, lockedUntil } })
      return { ok: true as const }
    },
    { behavior: 'immediate' },
  )
}

async function finish(db: Db, runId: number, status: RunResult['status'], stats: WriteStats, error: string | null, started: number) {
  await db
    .update(syncRun)
    .set({ status, stats, error, finishedAt: nowUtc(), durationMs: Date.now() - started })
    .where(eq(syncRun.id, runId))
}

async function keepPayload(db: Db, job: string, runId: number, raw: unknown) {
  await db.insert(syncPayload).values({ job, runId, fetchedAt: nowUtc(), payload: JSON.stringify(raw) })
  const keep = await db
    .select({ id: syncPayload.id })
    .from(syncPayload)
    .where(eq(syncPayload.job, job))
    .orderBy(desc(syncPayload.id))
    .limit(1)
    .offset(PAYLOADS_KEPT - 1)
  if (keep[0]) await db.delete(syncPayload).where(and(eq(syncPayload.job, job), lt(syncPayload.id, keep[0].id)))
}

/** Runs left 'running' by a process that died (no live lock): mark them failed. */
export async function markInterrupted(db: Db) {
  const live = db.select({ job: jobLock.job }).from(jobLock).where(gt(jobLock.lockedUntil, nowUtc()))
  const rows = await db
    .update(syncRun)
    .set({ status: 'failed', error: 'interrupted (the worker stopped during the run)', finishedAt: nowUtc() })
    .where(and(eq(syncRun.status, 'running'), notInArray(syncRun.job, live)))
    .returning({ id: syncRun.id })
  return rows.length
}

/** Latest runs, for the CLI and (later) the admin API. */
export const recentRuns = (db: Db, limit = 20) =>
  db
    .select({
      id: syncRun.id,
      job: syncRun.job,
      trigger: syncRun.trigger,
      status: syncRun.status,
      startedAt: syncRun.startedAt,
      durationMs: syncRun.durationMs,
      error: sql<string | null>`substr(${syncRun.error}, 1, 200)`,
    })
    .from(syncRun)
    .orderBy(desc(syncRun.id))
    .limit(limit)
