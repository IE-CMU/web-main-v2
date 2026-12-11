// Shared helpers for the one-off capture scripts (scripts/capture/*.ts).
// They read real upstreams once and write committed fixtures for the mock server.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const FIXTURES = join(ROOT, 'mock', 'fixtures')

/** Placeholder for the mock server's base URL inside fixtures; replaced when served. */
export const BASE = '{{BASE}}'

export function loadDotEnv() {
  const file = join(ROOT, '.env')
  if (existsSync(file)) process.loadEnvFile(file)
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing environment variable: ${name}`)
  return value
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n', 'utf8')
}

export function readJson<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

export function writeBytes(path: string, data: Uint8Array) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}

/** Frappe's File.content_hash is an MD5 of the file bytes. */
export const md5 = (data: Uint8Array) => createHash('md5').update(data).digest('hex')

export async function fetchJson<T = unknown>(url: string | URL, init?: RequestInit, timeoutMs = 30_000): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  const body = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${redact(String(url))}: ${body.slice(0, 300)}`)
  return JSON.parse(body) as T
}

export async function download(url: string, timeoutMs = 60_000): Promise<{ data: Uint8Array; mime: string }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${redact(url)}`)
  const mime = res.headers.get('content-type')?.split(';')[0].trim() ?? 'application/octet-stream'
  return { data: new Uint8Array(await res.arrayBuffer()), mime }
}

/** Never print access tokens: strip them from any URL before logging. */
export const redact = (s: string) => s.replace(/(access_token|input_token)=[^&\s]+/g, '$1=***')

export const extFromMime = (mime: string) =>
  ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' })[mime] ??
  'bin'

// ---------------------------------------------------------------- images

/** Widest an image is kept in the fixtures, by kind. */
export const MAX_WIDTH = { portrait: 800, cover: 1600, facebook: 1200 } as const

/**
 * Shrink an image so fixtures stay small: at most `maxWidth` wide, JPEG quality 80 (PNG stays PNG).
 * Images that are already small enough are returned as they are, so re-running a capture
 * never re-encodes (and degrades) a picture twice.
 */
export async function shrinkImage(data: Uint8Array, mime: string, maxWidth: number): Promise<Uint8Array> {
  if (mime !== 'image/jpeg' && mime !== 'image/png') return data
  const { default: sharp } = await import('sharp')
  const meta = await sharp(data).metadata()
  if ((meta.width ?? 0) <= maxWidth && data.length <= 400_000) return data
  const pipeline = sharp(data).rotate().resize({ width: maxWidth, withoutEnlargement: true })
  const out =
    mime === 'image/png'
      ? await pipeline.png({ compressionLevel: 9, palette: true, quality: 90 }).toBuffer()
      : await pipeline.jpeg({ quality: 80, mozjpeg: true }).toBuffer()
  return out.length < data.length ? new Uint8Array(out) : data
}

/** Shrink an image file in place. Returns the bytes saved. */
export async function shrinkFile(path: string, maxWidth: number): Promise<number> {
  const mime = path.endsWith('.png') ? 'image/png' : /\.jpe?g$/.test(path) ? 'image/jpeg' : ''
  if (!mime) return 0
  const before = new Uint8Array(readFileSync(path))
  const after = await shrinkImage(before, mime, maxWidth)
  if (after !== before) writeFileSync(path, after)
  return before.length - after.length
}
