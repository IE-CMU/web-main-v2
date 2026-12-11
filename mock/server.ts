// Mock upstream server: ERPNext (new contract), Facebook Graph and CMU MIS, served from
// mock/fixtures on the same paths as the real services. Point the website at it with:
//
//   ERP_URL=http://localhost:4500/erp
//   FB_GRAPH_URL=http://localhost:4500/graph
//   MIS_URL=http://localhost:4500/mis
//
// Run:  pnpm mock          (MOCK_PORT to change the port)
// Scenarios: GET/POST /_mock/scenario, POST /_mock/reset — see mock/scenarios.ts and mock/README.md.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ERP_RESOURCES, type ErpResource } from '../src/worker/contracts/erp.ts'
import { GRAPH_VERSION } from '../src/worker/contracts/facebook.ts'
import { currentAcademicTerm } from '../src/worker/sources/mis-term.ts'
import {
  type ScenarioState,
  SOURCES,
  type Source,
  erpTransform,
  facebookFeedTransform,
  frappeError,
  graphError,
  isValidMode,
  misPartial,
} from './scenarios.ts'

const PORT = Number(process.env.MOCK_PORT ?? 4500)
const FIXTURES = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures')
const BASE = '{{BASE}}'
const TIMEOUT_HOLD_MS = 120_000

// ---------------------------------------------------------------- fixtures (loaded once; POST /_mock/reload to re-read)

type Json = any
let erp: Record<string, Json> = {}
let fbPages: { key: string; id: string }[] = []
let fbFeeds: Record<string, Json> = {}
let misIds: string[] = []

function load() {
  erp = Object.fromEntries(
    ERP_RESOURCES.filter((r) => existsSync(join(FIXTURES, 'erp', `${r}.json`))).map((r) => [
      r,
      JSON.parse(readFileSync(join(FIXTURES, 'erp', `${r}.json`), 'utf8')),
    ]),
  )
  const pagesFile = join(FIXTURES, 'facebook', 'pages.json')
  fbPages = existsSync(pagesFile) ? JSON.parse(readFileSync(pagesFile, 'utf8')) : []
  fbFeeds = Object.fromEntries(
    fbPages.map((p) => [p.id, JSON.parse(readFileSync(join(FIXTURES, 'facebook', 'feed', `${p.id}.json`), 'utf8'))]),
  )
  const misDir = join(FIXTURES, 'mis')
  misIds = existsSync(misDir)
    ? readdirSync(misDir)
        .filter((f) => /^\d{6}\.json$/.test(f))
        .map((f) => f.slice(0, 6))
        .sort()
    : []
  console.log(
    `fixtures: erp [${Object.keys(erp).join(', ')}], facebook ${fbPages.length} pages, mis ${misIds.length} courses`,
  )
}

// ---------------------------------------------------------------- scenarios

const initial = (): Record<Source, ScenarioState> => ({ erp: { mode: 'ok' }, facebook: { mode: 'ok' }, mis: { mode: 'ok' } })
let scenarios = initial()

/** The active mode for a request (an erp scenario can be limited to one resource). */
function modeFor(source: Source, resource?: string) {
  const s = scenarios[source]
  if (s.resource && resource && s.resource !== resource) return 'ok'
  return s.mode
}

// ---------------------------------------------------------------- helpers

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(text)
}

/** Replace the {{BASE}} placeholder with this server's URL for the given prefix. */
function withBase(body: Json, base: string, transformUrl?: (url: string) => string): Json {
  let text = JSON.stringify(body).replaceAll(BASE, base)
  if (transformUrl) text = text.replace(new RegExp(`${escapeRe(base)}/cdn/[^"]+`, 'g'), transformUrl)
  return JSON.parse(text)
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
}

/** Serve a file below `root`; anything resolving outside it is a 404. */
function sendFile(res: ServerResponse, root: string, rel: string) {
  const abs = normalize(join(root, decodeURIComponent(rel)))
  if (!abs.startsWith(root + sep) || !existsSync(abs) || !statSync(abs).isFile()) return send(res, 404, { error: 'not found' })
  res.writeHead(200, { 'content-type': MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream' })
  res.end(readFileSync(abs))
}

async function readBody(req: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : {}
}

/** Hold the request open past the client's timeout, then give up. */
function hold(res: ServerResponse) {
  const timer = setTimeout(() => send(res, 504, { error: 'mock timeout' }), TIMEOUT_HOLD_MS)
  res.on('close', () => clearTimeout(timer))
}

const redact = (s: string) => s.replace(/(access_token|input_token)=[^&]+/g, '$1=***')

// ---------------------------------------------------------------- ERPNext

function handleErp(req: IncomingMessage, res: ServerResponse, url: URL, base: string) {
  const path = url.pathname.slice('/erp'.length)

  if (path.startsWith('/files/')) return sendFile(res, join(FIXTURES, 'erp', 'files'), path.slice('/files/'.length))

  const authorized = /^token [^:\s]+:\S+$/.test(req.headers.authorization ?? '')
  if (path.startsWith('/private/files/')) {
    if (!authorized) return send(res, 403, { exc_type: 'PermissionError' })
    return sendFile(res, join(FIXTURES, 'erp', 'private', 'files'), path.slice('/private/files/'.length))
  }

  const m = path.match(/^\/api\/method\/ie_web\.api\.v1\.([a-z_]+)$/)
  if (!m) return send(res, 404, { exc_type: 'DoesNotExistError', exception: `No method ${path}` })
  const resource = m[1] as ErpResource
  if (!erp[resource]) return send(res, 404, { exc_type: 'DoesNotExistError', exception: `Unknown resource ${resource}` })
  if (!authorized) return send(res, 401, { exc_type: 'AuthenticationError', message: 'Missing or invalid token' })

  const mode = modeFor('erp', resource)
  if (mode === 'timeout') return hold(res)
  if (mode === 'error500') return send(res, 500, frappeError())

  let body = erpTransform(resource, erp[resource], mode)

  if (resource === 'announcements') {
    const since = url.searchParams.get('news_since')
    if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since))
      return send(res, 417, { exc_type: 'ValidationError', exception: 'news_since (YYYY-MM-DD) is required' })
    const cutoff = Date.parse(`${since}T00:00:00+07:00`)
    const now = Date.now()
    if (Array.isArray(body.message.data))
      body.message.data = body.message.data.filter(
        (a: Json) =>
          a.kind !== 'news' ||
          (Date.parse(a.published_at) >= cutoff && (!a.expires_at || Date.parse(a.expires_at) > now)),
      )
  }

  body = withBase(body, base + '/erp')
  return send(res, 200, body)
}

// ---------------------------------------------------------------- Facebook Graph

function handleGraph(req: IncomingMessage, res: ServerResponse, url: URL, base: string) {
  const path = url.pathname.slice('/graph'.length)

  // Pictures: the real CDN URL changes on every request; mimic that with a random query.
  if (path.startsWith('/cdn/')) return sendFile(res, join(FIXTURES, 'facebook', 'cdn'), path.slice('/cdn/'.length))

  const token = url.searchParams.get('access_token')
  const mode = modeFor('facebook')
  if (!token) return send(res, 400, graphError(2500, 'An active access token must be used to query information about the current user.'))
  if (mode === 'fb-token-expired')
    return send(res, 400, graphError(190, 'Error validating access token: Session has expired. (mock)'))

  if (path === `/${GRAPH_VERSION}/debug_token`) {
    const days = mode === 'fb-token-expiring' ? 3 : 60
    return send(res, 200, {
      data: {
        is_valid: true,
        type: 'PAGE',
        expires_at: 0,
        data_access_expires_at: Math.floor(Date.now() / 1000) + days * 86_400,
      },
    })
  }

  const m = path.match(new RegExp(`^/${escapeRe(GRAPH_VERSION)}/(\\d+)/feed$`))
  if (!m) return send(res, 400, graphError(100, `Unknown path components: ${path}`, 'GraphMethodException'))
  const pageId = m[1]
  const feed = fbFeeds[pageId]
  if (!feed) return send(res, 400, graphError(100, `Unsupported get request. Object with ID '${pageId}' does not exist.`, 'GraphMethodException'))

  if (mode === 'timeout') return hold(res)
  if (mode === 'error500') return send(res, 500, graphError(2, 'An unexpected error has occurred. Please retry your request later.', 'OAuthException'))

  const limit = Math.min(Number(url.searchParams.get('limit') ?? 25) || 25, 100)
  const body = facebookFeedTransform(pageId, feed, mode, fbPages[0]?.id === pageId)
  body.data = body.data.slice(0, limit)
  const rand = () => Math.random().toString(36).slice(2, 10)
  return send(
    res,
    200,
    withBase(body, base + '/graph', (u) => `${u}?_nc_ohc=${rand()}&oh=${rand()}&oe=${Date.now().toString(16)}`),
  )
}

// ---------------------------------------------------------------- MIS

function handleMis(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (url.pathname !== '/mis/tqf/v1/course-template') return send(res, 404, { message: 'Not Found' })
  const id = url.searchParams.get('courseid')
  const year = Number(url.searchParams.get('academicyear'))
  const term = Number(url.searchParams.get('academicterm'))
  // Like the real API: all three parameters are required.
  if (!id || !year || !term) return send(res, 404, { message: 'Not Found' })

  const mode = modeFor('mis')
  if (mode === 'timeout') return hold(res)
  if (mode === 'error500') return send(res, 500, { message: 'Internal Server Error' })
  if (mode === 'empty') return send(res, 200, [])

  const index = misIds.indexOf(id)
  if (index < 0) return send(res, 200, []) // unknown course: [] with HTTP 200, not an error

  if (mode === 'mis-partial') {
    const outcome = misPartial(index, year, currentAcademicTerm().year)
    if (outcome === 'error') return send(res, 500, { message: 'Internal Server Error' })
    if (outcome === 'empty') return send(res, 200, [])
  }

  const rows = JSON.parse(readFileSync(join(FIXTURES, 'mis', `${id}.json`), 'utf8')) as Json[]
  // The real API has a template row for every term: answer for the term that was asked.
  const body = rows.map((r) => ({ ...r, AcademicYear: String(year), AcademicTerm: term }))
  if (mode === 'bad-shape') delete body[0].CourseID
  return send(res, 200, body)
}

// ---------------------------------------------------------------- control

async function handleControl(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (url.pathname === '/_mock/scenario' && req.method === 'GET') return send(res, 200, scenarios)
  if (url.pathname === '/_mock/scenario' && req.method === 'POST') {
    const { source, mode, resource } = await readBody(req)
    if (!SOURCES.includes(source)) return send(res, 400, { error: `source must be one of ${SOURCES.join(', ')}` })
    if (!isValidMode(source, mode)) return send(res, 400, { error: `unknown mode "${mode}" for ${source}` })
    if (resource && (source !== 'erp' || !ERP_RESOURCES.includes(resource)))
      return send(res, 400, { error: `resource must be one of ${ERP_RESOURCES.join(', ')} (erp only)` })
    scenarios[source as Source] = resource ? { mode, resource } : { mode }
    console.log(`scenario ${source} → ${mode}${resource ? ` (${resource})` : ''}`)
    return send(res, 200, scenarios)
  }
  if (url.pathname === '/_mock/reset' && req.method === 'POST') {
    scenarios = initial()
    return send(res, 200, scenarios)
  }
  if (url.pathname === '/_mock/reload' && req.method === 'POST') {
    load()
    return send(res, 200, { reloaded: true })
  }
  return send(res, 404, { error: 'unknown control path' })
}

// ---------------------------------------------------------------- server

load()

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `localhost:${PORT}`}`)
  const base = `http://${req.headers.host ?? `localhost:${PORT}`}`
  const started = Date.now()
  res.on('finish', () =>
    console.log(`${req.method} ${redact(url.pathname + url.search)} → ${res.statusCode} (${Date.now() - started} ms)`),
  )
  try {
    if (url.pathname.startsWith('/_mock/')) return await handleControl(req, res, url)
    if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' })
    if (url.pathname.startsWith('/erp/')) return handleErp(req, res, url, base)
    if (url.pathname.startsWith('/graph/')) return handleGraph(req, res, url, base)
    if (url.pathname.startsWith('/mis/')) return handleMis(req, res, url)
    if (url.pathname === '/') return send(res, 200, { ok: true, scenarios })
    return send(res, 404, { error: 'not found' })
  } catch (error) {
    console.error(error)
    if (!res.headersSent) send(res, 500, { error: (error as Error).message })
  }
})

server.listen(PORT, () => console.log(`mock upstream listening on http://localhost:${PORT}`))
