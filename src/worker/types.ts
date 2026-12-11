// The job interface every sync implements. See _note/migration_plan.md §6.

import type { Db } from '../db/open.ts'

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
export type Trigger = 'cli' | 'api' | 'cron' | 'startup'
export type FileKind = 'img' | 'cv' | 'fb' | 'attachment'

export interface FileRequest {
  url: string
  kind: FileKind
  /** Decides "unchanged, skip the download": ERPNext content_hash, Facebook image key, or the URL. */
  sourceKey: string
  headers?: Record<string, string>
  /** Images: convert to WebP at most this wide. Without it, images are stored as they are. */
  maxWidth?: number
  /** Compute a perceptual hash (Facebook de-duplication). */
  phash?: boolean
  /** A failure marks this item failed (run becomes `partial`) instead of failing the run. */
  optional?: boolean
  /** Item id for partial reports (person code, post id, ...). */
  itemId?: string
}

export interface StoredFile {
  hash: string
  mime: string
  phash: string | null
}

/** The files of a run (downloaded now or already stored), looked up by kind and URL. */
export class FileMap {
  #map = new Map<string, StoredFile>()
  static key = (kind: FileKind, url: string) => `${kind} ${url}`
  get = (kind: FileKind, url: string) => this.#map.get(FileMap.key(kind, url))
  set = (kind: FileKind, url: string, f: StoredFile) => void this.#map.set(FileMap.key(kind, url), f)
}

export interface JobContext {
  db: Db
  runId: number
  trigger: Trigger
  signal: AbortSignal
  log(message: string): void
  /** Record a failed item: the run ends `partial` and the item keeps its previous data. */
  itemFailed(itemId: string, reason: string): void
}

export interface WriteContext extends JobContext {
  files: FileMap
}

export type WriteStats = Record<string, number | string | string[]>

export interface SyncJob<TRaw = unknown, TParsed = unknown> {
  name: string
  description: string
  schedule: string // cron; used once the scheduler exists
  timeoutMs?: number // whole run; default 10 minutes
  /** An empty payload is normal for this job (otherwise it fails the run and keeps the data). */
  allowEmpty?: boolean
  /** Keep the raw payload in sync_payload (default true). */
  storePayload?: boolean
  fetch(ctx: JobContext): Promise<TRaw>
  /** Validate against the contract; throw on a violation. */
  parse(raw: TRaw, ctx: JobContext): TParsed
  isEmpty?(parsed: TParsed): boolean
  files?(parsed: TParsed, ctx: JobContext): FileRequest[]
  /** Runs inside one BEGIN IMMEDIATE transaction, after the new files are inserted. */
  write(parsed: TParsed, tx: Tx, ctx: WriteContext): Promise<WriteStats>
  /** After the commit (e.g. VACUUM, which can't run in a transaction). */
  after?(ctx: JobContext): Promise<void>
}

export const defineJob = <TRaw, TParsed>(job: SyncJob<TRaw, TParsed>) => job as SyncJob<unknown, unknown>
