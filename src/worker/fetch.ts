// HTTP for upstream calls: timeout, retries with exponential backoff for retryable failures,
// and error messages without tokens.

import { UpstreamError, redact, sleep } from './util.ts'

export interface FetchOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  retries?: number // extra attempts after the first (retryable failures only)
  backoffMs?: number // first wait; doubles each time
  signal?: AbortSignal
}

const DEFAULTS = { timeoutMs: 30_000, retries: 2, backoffMs: 1000 }

async function attempt(url: string, opts: FetchOptions): Promise<Response> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULTS.timeoutMs)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  try {
    return await fetch(url, { headers: opts.headers, signal, redirect: 'follow' })
  } catch (error) {
    if (opts.signal?.aborted) throw error
    const e = error as Error
    const what = e.name === 'TimeoutError' ? `timed out after ${opts.timeoutMs ?? DEFAULTS.timeoutMs} ms` : e.message
    throw new UpstreamError(`${redact(url)}: ${what}`, null, true)
  }
}

/** GET with retries. Returns the response once it is 2xx; throws UpstreamError otherwise. */
export async function fetchOk(url: string, opts: FetchOptions = {}): Promise<Response> {
  const retries = opts.retries ?? DEFAULTS.retries
  let wait = opts.backoffMs ?? DEFAULTS.backoffMs
  for (let i = 0; ; i++) {
    let error: UpstreamError
    try {
      const res = await attempt(url, opts)
      if (res.ok) return res
      const body = await res.text().catch(() => '')
      const retryable = res.status === 429 || res.status >= 500
      error = new UpstreamError(`${redact(url)}: HTTP ${res.status} ${body.slice(0, 300)}`, res.status, retryable, body)
    } catch (e) {
      if (!(e instanceof UpstreamError)) throw e
      error = e
    }
    if (!error.retryable || i >= retries) throw error
    await sleep(wait, opts.signal)
    wait *= 2
  }
}

export async function fetchJson<T = unknown>(url: string, opts: FetchOptions = {}): Promise<T> {
  const res = await fetchOk(url, opts)
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new UpstreamError(`${redact(url)}: response is not JSON (${text.slice(0, 120)})`, res.status, false)
  }
}
