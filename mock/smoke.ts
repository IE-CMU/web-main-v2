// Smoke test for the mock upstream: every endpoint answers in the contract shape, and every
// scenario fails (or changes the data) the way the worker will have to handle.
//
//   pnpm mock            (in another terminal, or in the background)
//   pnpm mock:smoke      (MOCK_URL to point elsewhere; default http://localhost:4500)

import { readFileSync } from 'node:fs'
import type { z } from 'zod'
import { ERP_RESOURCES, type ErpResource, erpMethodPath, erpResponses } from '../src/worker/contracts/erp.ts'
import { FEED_FIELDS, GRAPH_VERSION, debugToken, graphError, graphFeed, imageKey, shareRoot } from '../src/worker/contracts/facebook.ts'
import { misResponse, toCourse } from '../src/worker/contracts/mis.ts'
import { currentAcademicTerm } from '../src/worker/sources/mis-term.ts'

const MOCK = process.env.MOCK_URL ?? 'http://localhost:4500'
const AUTH = { authorization: 'token mock-key:mock-secret' }
let failures = 0

function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '  ok ' : 'FAIL '} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

async function get(path: string, headers: Record<string, string> = {}, timeoutMs = 10_000) {
  try {
    const res = await fetch(MOCK + path, { headers, signal: AbortSignal.timeout(timeoutMs) })
    const type = res.headers.get('content-type') ?? ''
    const body = type.includes('json') ? await res.json() : await res.arrayBuffer()
    return { status: res.status, type, body: body as any }
  } catch (error) {
    return { status: 0, type: '', body: null, error: (error as Error).name }
  }
}

async function scenario(source: string, mode: string, resource?: string) {
  const res = await fetch(`${MOCK}/_mock/scenario`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source, mode, resource }),
  })
  if (!res.ok) throw new Error(`could not set scenario ${source}/${mode}: ${await res.text()}`)
}

const erpPath = (r: ErpResource) => `/erp${erpMethodPath(r)}${r === 'announcements' ? '?news_since=2024-12-11' : ''}`
const parseErp = (r: ErpResource, body: unknown) => (erpResponses[r] as z.ZodType).safeParse(body)

await fetch(`${MOCK}/_mock/reset`, { method: 'POST' })

// ---------------------------------------------------------------- ERPNext
console.log('ERPNext')
let samplePhoto = ''
let sampleCv = ''
for (const r of ERP_RESOURCES) {
  const res = await get(erpPath(r), AUTH)
  const parsed = parseErp(r, res.body)
  const n = Array.isArray(res.body?.message?.data) ? res.body.message.data.length : 'object'
  check(`${r} matches the contract`, res.status === 200 && parsed.success, `HTTP ${res.status}, ${n} items`)
  if (r === 'people' && parsed.success) {
    const people = (parsed.data as any).message.data
    samplePhoto = people.find((p: any) => p.photo)?.photo.url ?? ''
    sampleCv = people.find((p: any) => p.cv)?.cv.url ?? ''
  }
}
check('no token → 401', (await get(erpPath('people'))).status === 401)
check('announcements without news_since → error', (await get(`/erp${erpMethodPath('announcements')}`, AUTH)).status >= 400)
{
  const all = (await get(erpPath('announcements'), AUTH)).body.message.data
  const recent = (await get(`/erp${erpMethodPath('announcements')}?news_since=2099-01-01`, AUTH)).body.message.data
  check(
    'news_since drops old news, keeps permanent',
    recent.every((a: any) => a.kind === 'permanent') && recent.length < all.length && recent.length > 0,
    `${all.length} → ${recent.length}`,
  )
}
{
  const photo = await get(new URL(samplePhoto).pathname)
  check('public photo downloads', photo.status === 200 && photo.type.startsWith('image/'), photo.type)
  const cvPath = new URL(sampleCv).pathname
  check('private CV needs the token', (await get(cvPath)).status === 403)
  const cv = await get(cvPath, AUTH)
  check('private CV downloads with the token', cv.status === 200 && cv.type === 'application/pdf')
  check('path traversal is refused', (await get('/erp/files/..%2F..%2Fscenarios.ts')).status === 404)
}

for (const mode of ['empty', 'error500', 'bad-shape', 'v2']) {
  await scenario('erp', mode)
  const res = await get(erpPath('people'), AUTH)
  const parsed = parseErp('people', res.body)
  const len = res.body?.message?.data?.length
  const expect = {
    empty: res.status === 200 && parsed.success && len === 0,
    error500: res.status === 500,
    'bad-shape': res.status === 200 && !parsed.success,
    v2: res.status === 200 && parsed.success && len > 0,
  }[mode]!
  check(`erp scenario ${mode}`, expect, `HTTP ${res.status}${len != null ? `, ${len} people` : ''}${parsed.success ? '' : ', contract refused'}`)
}
await scenario('erp', 'error500', 'scopus')
check(
  'erp scenario limited to one resource',
  (await get(erpPath('scopus'), AUTH)).status === 500 && (await get(erpPath('people'), AUTH)).status === 200,
)
await scenario('erp', 'timeout')
check('erp scenario timeout (client gives up)', (await get(erpPath('people'), AUTH, 2000)).status === 0)
await fetch(`${MOCK}/_mock/reset`, { method: 'POST' })

// ---------------------------------------------------------------- Facebook
console.log('Facebook')
const pageList: { key: string; id: string }[] = JSON.parse(readFileSync(new URL('./fixtures/facebook/pages.json', import.meta.url), 'utf8'))
const feedPath = (id: string) => `/graph/${GRAPH_VERSION}/${id}/feed?fields=${encodeURIComponent(FEED_FIELDS)}&limit=25&access_token=mock`
const allPosts: any[] = []
for (const page of pageList) {
  const res = await get(feedPath(page.id))
  const parsed = graphFeed.safeParse(res.body)
  check(`${page.key} feed matches the contract`, res.status === 200 && parsed.success, `${parsed.success ? parsed.data.data.length : '?'} posts`)
  if (parsed.success) allPosts.push(...parsed.data.data.map((p) => ({ ...p, page: page.key })))
}
{
  const first = (await get(feedPath(pageList[0].id))).body.data.find((p: any) => p.full_picture)
  const second = (await get(feedPath(pageList[0].id))).body.data.find((p: any) => p.id === first.id)
  check('picture URL changes per request, image key does not', first.full_picture !== second.full_picture && imageKey(first) === imageKey(second))
  const pic = await get(new URL(first.full_picture).pathname + new URL(first.full_picture).search)
  check('picture downloads', pic.status === 200 && pic.type.startsWith('image/'))
  const groups = new Map<string, Set<string>>()
  for (const p of allPosts) groups.set(shareRoot(p), (groups.get(shareRoot(p)) ?? new Set()).add(p.page))
  const cross = [...groups.values()].filter((s) => s.size > 1).length
  check('fixtures contain cross-page shares to de-duplicate', cross > 0, `${cross} groups`)
  const lastFeed = readFileSync(new URL(`./fixtures/facebook/feed/${pageList.at(-1)!.id}.json`, import.meta.url), 'utf8')
  check('fixtures contain a synthetic re-upload', lastFeed.includes('"_synthetic"'))
  const dbg = await get(`/graph/${GRAPH_VERSION}/debug_token?input_token=x&access_token=mock`)
  check('debug_token matches the contract', debugToken.safeParse(dbg.body).success)
}
await scenario('facebook', 'fb-token-expired')
{
  const res = await get(feedPath(pageList[0].id))
  const err = graphError.safeParse(res.body)
  check('fb scenario fb-token-expired → code 190', res.status === 400 && err.success && err.data.error.code === 190)
}
await scenario('facebook', 'fb-token-expiring')
{
  const dbg = debugToken.parse((await get(`/graph/${GRAPH_VERSION}/debug_token?input_token=x&access_token=mock`)).body)
  const days = ((dbg.data.data_access_expires_at ?? 0) - Date.now() / 1000) / 86_400
  check('fb scenario fb-token-expiring → expires within 7 days', days > 0 && days < 7, `${days.toFixed(1)} days`)
}
await scenario('facebook', 'v2')
{
  const before = allPosts.filter((p) => p.page === pageList[0].key).length
  const after = (await get(feedPath(pageList[0].id))).body.data.length
  check('fb scenario v2 → top page lost a post', after === before - 1, `${before} → ${after}`)
}
for (const mode of ['empty', 'error500', 'bad-shape']) {
  await scenario('facebook', mode)
  const res = await get(feedPath(pageList[0].id))
  const ok = { empty: res.status === 200 && res.body.data.length === 0, error500: res.status === 500, 'bad-shape': !graphFeed.safeParse(res.body).success }[mode]!
  check(`fb scenario ${mode}`, ok, `HTTP ${res.status}`)
}
await fetch(`${MOCK}/_mock/reset`, { method: 'POST' })

// ---------------------------------------------------------------- MIS
console.log('MIS')
const { year, term } = currentAcademicTerm()
const misPath = (id: string, y = year, t = term) => `/mis/tqf/v1/course-template?courseid=${id}&academicyear=${y}&academicterm=${t}`
{
  const res = await get(misPath('259103'))
  const parsed = misResponse.safeParse(res.body)
  check('known course matches the contract', res.status === 200 && parsed.success && parsed.data.length === 1)
  if (parsed.success) {
    const c = toCourse(parsed.data[0])
    check('normalised course', c.id === '259103' && c.credits === 3 && c.prerequisite_en === null && !!c.title_th, `${c.title_en}, ${c.credit_text}`)
  }
  const unknown = await get(misPath('000000'))
  check('unknown course → [] with HTTP 200', unknown.status === 200 && unknown.body.length === 0)
  check('missing parameters → 404', (await get('/mis/tqf/v1/course-template?courseid=259103')).status === 404)
}
await scenario('mis', 'mis-partial')
{
  const ids: string[] = Object.keys(JSON.parse(readFileSync(new URL('./fixtures/mis/_index.json', import.meta.url), 'utf8'))).sort()
  const failing = await get(misPath(ids[0]))
  const empty = await get(misPath(ids[1]))
  const older = await get(misPath(ids[1], year - 1, 2))
  check('mis-partial: some courses fail', failing.status === 500)
  check('mis-partial: some need an older year', empty.body.length === 0 && older.body.length === 1)
}
await scenario('mis', 'bad-shape')
check('mis scenario bad-shape', !misResponse.safeParse((await get(misPath('259103'))).body).success)
await fetch(`${MOCK}/_mock/reset`, { method: 'POST' })

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exitCode = failures ? 1 : 0
