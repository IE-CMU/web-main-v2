// Failure and change scenarios for the mock upstream server.
// Switch at runtime:  POST /_mock/scenario  {"source":"erp","mode":"v2"}  (optional "resource" for erp)

export const SOURCES = ['erp', 'facebook', 'mis'] as const
export type Source = (typeof SOURCES)[number]

export const MODES = {
  common: ['ok', 'empty', 'error500', 'timeout', 'bad-shape'],
  erp: ['v2'],
  facebook: ['v2', 'fb-token-expired', 'fb-token-expiring'],
  mis: ['mis-partial'],
} as const

export type Mode = string

export interface ScenarioState {
  mode: Mode
  resource?: string // erp only: limit the scenario to one resource
}

export function isValidMode(source: Source, mode: string) {
  return (MODES.common as readonly string[]).includes(mode) || (MODES[source] as readonly string[]).includes(mode)
}

type Json = any

// ---------------------------------------------------------------- ERPNext

/** Apply a scenario to an ERPNext response body ({ message: { version, generated_at, data } }). */
export function erpTransform(resource: string, body: Json, mode: Mode): Json {
  const out = structuredClone(body)
  const env = out.message
  switch (mode) {
    case 'empty':
      env.data = []
      return out
    case 'bad-shape':
      // A contract violation the worker must refuse (and keep serving the old data).
      if (Array.isArray(env.data) && env.data.length) {
        const first = env.data[0]
        if ('code' in first) first.code = 42
        else if ('title' in first) delete first.title
      }
      return out
    case 'v2':
      return erpV2(resource, out)
    default:
      return out
  }
}

/** Plausible edits since the last sync: tests diffing, deletions, changed files and media GC. */
function erpV2(resource: string, out: Json): Json {
  const env = out.message
  const now = new Date().toISOString().replace(/\.\d+Z$/, '+00:00')
  env.generated_at = now
  if (resource === 'people') {
    const faculty = env.data.filter((p: Json) => p.type === 'faculty')
    // One person leaves (the last faculty member by order).
    const leaving = faculty[faculty.length - 1]
    env.data = env.data.filter((p: Json) => p !== leaving)
    // One photo is replaced: reuse another person's picture, so the hash changes.
    const a = env.data.find((p: Json) => p.type === 'faculty' && p.photo)
    const b = env.data.find((p: Json) => p.type === 'staff' && p.photo)
    if (a && b) {
      a.photo = { ...b.photo }
      a.modified = now
    }
    // One research area is renamed in ERPNext: every person tagged with it carries the new name.
    const renamed = env.data.find((p: Json) => p.research_areas?.length)?.research_areas[0]?.key
    for (const p of env.data)
      for (const t of p.research_areas ?? [])
        if (t.key === renamed) {
          t.name = { th: `${t.name.th} (ใหม่)`, en: `${t.name.en ?? t.name.th} (renamed)` }
          p.modified = now
        }
    // One phone number changes.
    if (env.data[0]?.phones?.[0]) {
      env.data[0].phones[0].number = '053-944-000'
      env.data[0].modified = now
    }
  }
  if (resource === 'announcements') {
    const news = env.data.find((a: Json) => a.kind === 'news')
    if (news) {
      news.title.th = `${news.title.th} (แก้ไข)`
      news.modified = now
    }
    // One news item is withdrawn.
    const lastNews = [...env.data].reverse().find((a: Json) => a.kind === 'news')
    if (lastNews) env.data = env.data.filter((a: Json) => a !== lastNews)
  }
  if (resource === 'scopus' && env.data[0]) {
    env.data[0].metrics && (env.data[0].metrics.citations += 5)
    env.data[0].fetched_at = now
  }
  return out
}

/** Frappe's error body for an unhandled exception. */
export const frappeError = () => ({
  exc_type: 'ValidationError',
  exception: 'frappe.exceptions.ValidationError: mock server error',
  _server_messages: '["{\\"message\\": \\"Mock server error\\"}"]',
})

// ---------------------------------------------------------------- Facebook

export function facebookFeedTransform(pageId: string, body: Json, mode: Mode, isTopPage: boolean): Json {
  const out = structuredClone(body)
  switch (mode) {
    case 'empty':
      out.data = []
      return out
    case 'bad-shape':
      if (out.data[0]) out.data[0].id = 123456
      return out
    case 'v2':
      // The top-priority page deleted its newest post.
      if (isTopPage) out.data = out.data.slice(1)
      return out
    default:
      return out
  }
}

export const graphError = (code: number, message: string, type = 'OAuthException') => ({
  error: { message, type, code, fbtrace_id: 'MOCK' },
})

// ---------------------------------------------------------------- MIS

/**
 * mis-partial: every 7th course (by sorted id) fails with HTTP 500, and the next one
 * returns [] for the current academic year, so the job has to fall back to the previous year.
 */
export function misPartial(index: number, requestedYear: number, currentYear: number): 'error' | 'empty' | 'ok' {
  if (index % 7 === 0) return 'error'
  if (index % 7 === 1 && requestedYear >= currentYear) return 'empty'
  return 'ok'
}
