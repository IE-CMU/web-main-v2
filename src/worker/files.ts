// File step of a run (before the write transaction): download what isn't stored yet, check it,
// convert images to WebP, and hand back the rows to insert in the same transaction as the data.

import { and, eq, inArray, sql } from 'drizzle-orm'
import sharp from 'sharp'
import { file, fileSource } from '../db/schema.ts'
import type { Db } from '../db/open.ts'
import { fetchOk } from './fetch.ts'
import { type FileKind, FileMap, type FileRequest, type JobContext, type Tx } from './types.ts'
import { nowUtc, redact, sha256 } from './util.ts'

const MAX_BYTES = 10 * 1024 * 1024
const CONCURRENCY = 4

const ACCEPT: Record<FileKind, (mime: string) => boolean> = {
  img: (m) => m.startsWith('image/'),
  fb: (m) => m.startsWith('image/'),
  cv: (m) => m === 'application/pdf',
  attachment: (m) => m === 'application/pdf' || m.startsWith('image/'),
}

export interface PreparedFiles {
  map: FileMap
  fileRows: (typeof file.$inferInsert)[]
  sourceRows: (typeof fileSource.$inferInsert)[]
  downloaded: number
  reused: number
}

export async function prepareFiles(db: Db, requests: FileRequest[], ctx: JobContext): Promise<PreparedFiles> {
  const out: PreparedFiles = { map: new FileMap(), fileRows: [], sourceRows: [], downloaded: 0, reused: 0 }
  const unique = [...new Map(requests.map((r) => [FileMap.key(r.kind, r.url), r])).values()]

  // Already stored? Look up (kind, source key) → hash.
  const known = new Map<string, { hash: string; mime: string; phash: string | null }>()
  for (const kind of new Set(unique.map((r) => r.kind))) {
    const keys = unique.filter((r) => r.kind === kind).map((r) => r.sourceKey)
    for (let i = 0; i < keys.length; i += 500) {
      const rows = await db
        .select({ key: fileSource.sourceKey, hash: file.hash, mime: file.mime, phash: file.phash })
        .from(fileSource)
        .innerJoin(file, eq(file.hash, fileSource.hash))
        .where(and(eq(fileSource.kind, kind), inArray(fileSource.sourceKey, keys.slice(i, i + 500))))
      for (const r of rows) known.set(`${kind}:${r.key}`, { hash: r.hash, mime: r.mime, phash: r.phash })
    }
  }

  const todo: FileRequest[] = []
  for (const r of unique) {
    const hit = known.get(`${r.kind}:${r.sourceKey}`)
    if (hit && (!r.phash || hit.phash)) {
      out.map.set(r.kind, r.url, hit)
      out.reused++
    } else todo.push(r)
  }

  const seenHashes = new Set<string>()
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const r = todo[next++]
      try {
        const stored = await download(r, ctx.signal)
        out.map.set(r.kind, r.url, { hash: stored.hash, mime: stored.mime, phash: stored.phash })
        if (!seenHashes.has(stored.hash)) {
          seenHashes.add(stored.hash)
          out.fileRows.push({ ...stored, kind: r.kind, createdAt: nowUtc() })
        }
        out.sourceRows.push({ kind: r.kind, sourceKey: r.sourceKey, hash: stored.hash, sourceUrl: redact(r.url), createdAt: nowUtc() })
        out.downloaded++
      } catch (error) {
        const reason = `file ${redact(r.url)}: ${(error as Error).message}`
        if (r.optional) ctx.itemFailed(r.itemId ?? r.url, reason)
        else throw new Error(reason)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker))
  return out
}

/** Insert prepared files inside the run's transaction. Identical bytes are stored once. */
export async function insertFiles(tx: Tx, prepared: PreparedFiles) {
  // The same bytes may already be stored by another job without a perceptual hash: add it.
  for (const row of prepared.fileRows)
    await tx
      .insert(file)
      .values(row)
      .onConflictDoUpdate({ target: file.hash, set: { phash: sql`coalesce(${file.phash}, excluded.phash)` } })
  for (const row of prepared.sourceRows)
    await tx
      .insert(fileSource)
      .values(row)
      .onConflictDoUpdate({ target: [fileSource.kind, fileSource.sourceKey], set: { hash: row.hash, sourceUrl: row.sourceUrl } })
}

async function download(r: FileRequest, signal: AbortSignal) {
  const res = await fetchOk(r.url, { headers: r.headers, timeoutMs: 60_000, retries: 2, signal })
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > MAX_BYTES) throw new Error(`too large (${declared} bytes)`)
  let data: Buffer = Buffer.from(await res.arrayBuffer())
  if (data.length > MAX_BYTES) throw new Error(`too large (${data.length} bytes)`)

  let mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  const sniffed = sniff(data)
  if (sniffed) mime = sniffed // trust the bytes over the header
  if (!ACCEPT[r.kind](mime)) throw new Error(`unexpected type ${mime || 'unknown'} for ${r.kind}`)

  let width: number | null = null
  let height: number | null = null
  let phash: string | null = null
  if (mime.startsWith('image/')) {
    if (r.phash) phash = await dHash(data)
    if (r.maxWidth) {
      data = await sharp(data).rotate().resize({ width: r.maxWidth, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer()
      mime = 'image/webp'
    }
    const meta = await sharp(data).metadata()
    width = meta.width ?? null
    height = meta.height ?? null
  }
  return { hash: sha256(data), mime, size: data.length, width, height, phash, data }
}

/** Identify common types from the first bytes. */
function sniff(b: Buffer): string | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (/^\s*<(!doctype|html)/i.test(b.subarray(0, 64).toString('latin1'))) return 'text/html'
  return null
}

/** 64-bit difference hash: robust to re-encoding and resizing, so a re-uploaded picture matches. */
export async function dHash(data: Uint8Array): Promise<string> {
  const px = await sharp(data).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer()
  let bits = 0n
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits = (bits << 1n) | (px[y * 9 + x] < px[y * 9 + x + 1] ? 1n : 0n)
  return bits.toString(16).padStart(16, '0')
}

export function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`)
  let n = 0
  while (x) {
    n += Number(x & 1n)
    x >>= 1n
  }
  return n
}
