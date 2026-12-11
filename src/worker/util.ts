// Small helpers shared by the worker's runner and jobs.

import { createHash } from 'node:crypto'

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (ms <= 0) return resolve()
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(signal.reason)
    })
  })

/** Any parseable timestamp (with offset, or Graph's +0000 form) → ISO 8601 UTC. */
export const toUtc = (s: string) => new Date(Date.parse(s)).toISOString()
export const nowUtc = () => new Date().toISOString()

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')

/** Never let a token reach a log, a DB row or a Telegram message. */
export const redact = (s: string) =>
  s
    .replace(/(access_token|input_token|client_secret)=[^&\s"']+/g, '$1=***')
    .replace(/(Authorization:\s*(?:token|Bearer)\s+)\S+/gi, '$1***')
    .replace(/\btoken [^:\s]+:\S+/g, 'token ***')

/** Upstream failures that are worth retrying (network errors, timeouts, 429, 5xx). */
export class UpstreamError extends Error {
  readonly status: number | null
  readonly retryable: boolean
  readonly body: string | undefined
  constructor(message: string, status: number | null, retryable: boolean, body?: string) {
    super(redact(message))
    this.name = 'UpstreamError'
    this.status = status
    this.retryable = retryable
    this.body = body
  }
}

/** Plain text from HTML, for summaries. */
export function htmlToText(html: string) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
}

export function truncate(s: string, max: number) {
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}
