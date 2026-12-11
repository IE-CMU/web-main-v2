// Build the ERPNext mock fixtures in the NEW contract (_note/erpnext_api.md) from:
//   - the old WordPress GraphQL (people, research areas, announcement types, 1 announcement)
// Research centers are not part of the API: they are static pages in the website, like the curriculum.
//   - _previous/src/scopus/output/*.json (Scopus)
//   - the old hard-coded executives page (admin position keys)
//   - mock/fixtures/facebook (run scripts/capture/facebook.ts first): realistic news items,
//     because WordPress holds only one announcement
//
//   node scripts/capture/erp.ts
//
// Writes mock/fixtures/erp/<resource>.json (the full Frappe response: { message: envelope })
// and the files under mock/fixtures/erp/files/ and mock/fixtures/erp/private/files/.
// The output doubles as the initial data import into ERPNext.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import {
  type AdminPositionKey,
  type Announcement,
  type ErpResource,
  type Person,
  type ScopusProfile,
  type Tag,
  erpResponses,
} from '../../src/worker/contracts/erp.ts'
import type { FileRef } from '../../src/worker/contracts/common.ts'
import { type GraphPost, postIdPart } from '../../src/worker/contracts/facebook.ts'
import { BASE, FIXTURES, MAX_WIDTH, ROOT, download, extFromMime, md5, readJson, shrinkFile, shrinkImage, sleep, writeBytes, writeJson } from './lib.ts'

const WP_GRAPHQL = 'https://ieadmin.eng.cmu.ac.th/graphql'
const DIR = join(FIXTURES, 'erp')
const GENERATED_AT = new Date().toISOString().replace(/\.\d+Z$/, '+00:00')

// ---------------------------------------------------------------- WordPress

const QUERY = `
fragment Img on MediaItem { sourceUrl mimeType }
query Dump {
  faculties(first: 200) { nodes { databaseId modified
    faculty_fields { ieCode emailJson firstnameEn firstnameTh lastnameEn lastnameTh phoneThJson phoneEnJson isPhd educationJson academicRank displayOrder displayWebsite linkCv linkGoogleScholar linkPersonalHomepage linkResearchGate nameSuffixEn linkLinkedin profileImage { ...Img } }
    researchAreas { nodes { slug name } } } }
  staffs(first: 200) { nodes { databaseId modified
    staff_fields { ieCode displayOrder displayWebsite emailJson firstnameEn firstnameTh lastnameEn lastnameTh phoneThJson phoneEnJson positionEnJson positionThJson titleEn titleTh profileImage { ...Img } } } }
  researchAreas(first: 200) { nodes { slug name } }
  announcementTypes(first: 100) { nodes { slug name } }
  announcements(first: 1000) { nodes { databaseId date modified title content
    announcement_fields { titleEn titleTh coverPhoto { ...Img } }
    announcementTypes { nodes { slug } } } }
}`

type Img = { sourceUrl: string; mimeType: string } | null
type Wp = {
  faculties: { nodes: { databaseId: number; modified: string; faculty_fields: Record<string, any>; researchAreas: { nodes: { slug: string }[] } }[] }
  staffs: { nodes: { databaseId: number; modified: string; staff_fields: Record<string, any> }[] }
  researchAreas: { nodes: { slug: string; name: string }[] }
  announcementTypes: { nodes: { slug: string; name: string }[] }
  announcements: {
    nodes: {
      databaseId: number
      date: string
      modified: string
      title: string
      content: string
      announcement_fields: { titleEn: string | null; titleTh: string | null; coverPhoto: Img }
      announcementTypes: { nodes: { slug: string }[] }
    }[]
  }
}

const res = await fetch(WP_GRAPHQL, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: QUERY }),
  signal: AbortSignal.timeout(60_000),
})
const wpBody = (await res.json()) as { data: Wp; errors?: unknown }
if (wpBody.errors) throw new Error(`WordPress GraphQL: ${JSON.stringify(wpBody.errors)}`)
const wp = wpBody.data

// Downloads are cached (source URL → stored file) so a re-run doesn't hammer the old host,
// which starts answering HTTP 468 when hit too fast. Files no longer referenced are removed at the end.
const SOURCES = join(DIR, '_sources.json')
const sources: Record<string, string> = existsSync(SOURCES) ? readJson(SOURCES) : {}
const used = new Set<string>()

// ---------------------------------------------------------------- helpers

/** WordPress dates are site-local (Asia/Bangkok) without an offset. */
const bkk = (s: string) => `${s.replace(/\.\d+$/, '')}+07:00`

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

/** The old *Json fields were JSON arrays in strings, sometimes written with single quotes. */
const jsonArray = (s: string | null | undefined): string[] => {
  if (!s) return []
  let parsed: unknown[]
  try {
    parsed = JSON.parse(s)
  } catch {
    parsed = JSON.parse(s.replace(/\s*'\s*/g, '"'))
  }
  return parsed.map((x) => String(x).trim()).filter(Boolean)
}

const url = (s: string | null | undefined) => {
  const t = s?.trim()
  if (!t) return null
  try {
    return new URL(t).toString()
  } catch {
    return null
  }
}

const enOrNull = (s: string | null | undefined) => (s?.trim() ? s.trim() : null)

/** Store bytes under mock/fixtures/erp/<rel> and return the contract file object. */
function fileRef(rel: string, data: Uint8Array, mime: string): FileRef {
  writeBytes(join(DIR, rel), data)
  return { url: `${BASE}/${rel}`, hash: md5(data), size: data.length, mime }
}

const MIME_BY_EXT: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' }

async function fetchFile(src: string, relNoExt: string): Promise<FileRef | null> {
  // CVs must be PDFs (some old links point to Google Drive folders or SharePoint pages); everything else an image.
  const accept = relNoExt.startsWith('private/files/cv/') ? (m: string) => m === 'application/pdf' : (m: string) => m.startsWith('image/')
  const maxWidth = relNoExt.startsWith('files/people/') ? MAX_WIDTH.portrait : MAX_WIDTH.cover
  const cached = sources[src]
  if (cached && existsSync(join(DIR, cached)) && accept(MIME_BY_EXT[cached.split('.').pop()!] ?? '')) {
    used.add(cached)
    await shrinkFile(join(DIR, cached), maxWidth)
    const data = readFileSync(join(DIR, cached))
    return { url: `${BASE}/${cached}`, hash: md5(data), size: data.length, mime: MIME_BY_EXT[cached.split('.').pop()!] }
  }
  for (const wait of [0, 15_000, 60_000]) {
    if (wait) {
      console.warn(`  throttled, waiting ${wait / 1000} s`)
      await sleep(wait)
    }
    try {
      await sleep(800) // pace requests to the old host
      const downloaded = await download(src.replace(/^http:\/\//, 'https://'))
      const { mime } = downloaded
      const data = await shrinkImage(downloaded.data, mime, maxWidth)
      if (!accept(mime)) {
        console.warn(`  not used: ${src} is ${mime}`)
        return null
      }
      const rel = `${relNoExt}.${extFromMime(mime)}`
      sources[src] = rel
      used.add(rel)
      writeJson(SOURCES, sources)
      return fileRef(rel, data, mime)
    } catch (error) {
      const message = (error as Error).message
      if (/HTTP (468|429|503)/.test(message)) continue
      console.warn(`  file not downloaded: ${src} (${message})`)
      return null
    }
  }
  console.warn(`  file not downloaded (still throttled): ${src}`)
  return null
}

// ---------------------------------------------------------------- tags (sent inside people and announcements)

const researchAreas = wp.researchAreas.nodes
  .map((n) => ({ key: slug(n.slug), name: { th: n.name.trim(), en: n.name.trim() } }))

const TYPE_TH: Record<string, string> = {
  undergraduate: 'ปริญญาตรี',
  master: 'ปริญญาโท',
  doctoral: 'ปริญญาเอก',
  conference: 'ประชุมวิชาการ',
}
const announcementTypes = [
  { key: 'general', name: { th: 'ทั่วไป', en: 'General' } },
  ...wp.announcementTypes.nodes.map((n) => ({ key: slug(n.slug), name: { th: TYPE_TH[n.slug] ?? n.name, en: n.name } })),
  { key: 'policy', name: { th: 'ระเบียบและแนวปฏิบัติ', en: 'Policies and Regulations' } },
]

const tagLookup = (tags: Tag[]) => {
  const byKey = new Map(tags.map((t) => [t.key, t]))
  return (key: string): Tag => {
    const t = byKey.get(key)
    if (!t) throw new Error(`unknown tag ${key}`)
    return t
  }
}
const researchArea = tagLookup(researchAreas)
const announcementType = tagLookup(announcementTypes)

// ---------------------------------------------------------------- people

// From the old hard-coded executives page (_previous/pages/people/executive/index.tsx).
const EXECUTIVES: [string, AdminPositionKey, string, string][] = [
  ['CN', 'dept-head', 'หัวหน้าภาควิชาฯ', 'Head of Department'],
  ['RP', 'dept-vice-head', 'รองหัวหน้าภาควิชาฯ', 'Vice Head of Department'],
  ['ND', 'dept-assistant-head', 'ผู้ช่วยหัวหน้าภาควิชาฯ', 'Assistant Head of Department'],
  ['WS', 'chair-phd-ie', 'ประธานกรรมการบริหารหลักสูตร ป.เอก', 'Director of the Ph.D. Program'],
  ['RC', 'chair-master-ie', 'ประธานกรรมการบริหารหลักสูตร ป.โท IE', "Director of the Master's Program (IE)"],
  ['WR', 'chair-master-logistics', 'ประธานกรรมการบริหารหลักสูตร ป.โท Logistics', "Director of the Master's Program (Logistics)"],
  ['CB', 'chair-master-im', 'ประธานกรรมการบริหารหลักสูตร ป.โท IM', "Director of the Master's Program (IM)"],
  ['AC', 'chair-bachelor-ie', 'ประธานกรรมการบริหารหลักสูตร ป.ตรี (ไทย)', "Director of the Bachelor's Program (IE)"],
  ['TP', 'chair-bachelor-ie', 'ประธานกรรมการบริหารหลักสูตร ป.ตรี (ไทย)', "Director of the Bachelor's Program (IE)"],
  ['NR', 'chair-bachelor-iel', 'ประธานกรรมการบริหารหลักสูตร ป.ตรี (นานาชาติ)', "Director of the Bachelor's Program (IEL)"],
]

const SCOPUS_DIR = join(ROOT, '_previous', 'src', 'scopus', 'output')
type OldScopus = {
  author: { scopusId: string; orcid?: string }
  pubs: { eid: string; dcTitle: string; coverDate: string; prismPublicationName?: string; citedbyCount: string }[]
  metrics: {
    metricsStartYear: number
    metricsEndYear: number
    scholarlyOutput: number
    citationCount: number
    HIndices: number
    FieldWeightedCitationImpact: number
    CitationsPerPublication: number
  } | null
}
const oldScopus = (code: string): OldScopus | null => {
  const f = join(SCOPUS_DIR, `${code}.json`)
  return existsSync(f) ? readJson<OldScopus>(f) : null
}
const orcidOf = (s: string | undefined) => s?.match(/\d{4}-\d{4}-\d{4}-\d{3}[\dX]/)?.[0] ?? null

const POST_NOMINAL: Record<string, string> = { 'Ph.D.': 'Ph.D.', 'D.Eng': 'D.Eng.', 'M.Eng': 'M.Eng.' }

const people: Person[] = []

// WordPress has codes used twice (TY: a lecturer and a staff member). Codes are unique in ERPNext,
// so a repeated code gets a placeholder suffix here until the real one is assigned there.
const usedCodes = new Set<string>()
function uniqueCode(raw: unknown, who: string) {
  let code = String(raw).trim().toUpperCase()
  if (usedCodes.has(code)) {
    const alt = `${code.slice(0, 3)}S`
    console.warn(`  code ${code} is used twice in WordPress; ${who} gets placeholder ${alt}`)
    code = alt
  }
  usedCodes.add(code)
  return code
}
const legacyPeople: Record<number, string> = {}

for (const node of wp.faculties.nodes) {
  const f = node.faculty_fields
  if (!f.displayWebsite) continue
  const code = uniqueCode(f.ieCode, `${f.firstnameEn} ${f.lastnameEn}`)
  legacyPeople[node.databaseId] = code
  const phonesTh = jsonArray(f.phoneThJson)
  const scopus = oldScopus(code)
  people.push({
    code,
    type: 'faculty',
    order: f.displayOrder ?? 999,
    rank: f.academicRank,
    has_doctorate: f.isPhd === 'Yes',
    post_nominal: POST_NOMINAL[f.nameSuffixEn?.trim()] ?? enOrNull(f.nameSuffixEn),
    honorific: null,
    first_name: { th: f.firstnameTh.trim(), en: enOrNull(f.firstnameEn) },
    last_name: { th: f.lastnameTh.trim(), en: enOrNull(f.lastnameEn) },
    emails: jsonArray(f.emailJson),
    phones: phonesTh.map((number) => ({ number, label: null })),
    positions: EXECUTIVES.filter(([c]) => c === code).map(([, key, th, en], i) => ({
      kind: 'admin' as const,
      key,
      title: { th, en },
      order: i + 1,
    })),
    education: (JSON.parse(f.educationJson || '[]') as Record<string, any>[]).map((e) => ({
      degree: { th: e.degree_th?.trim() || e.degree_en.trim(), en: enOrNull(e.degree_en) },
      degree_short: e.degree_abbre_th || e.degree_abbre_en ? { th: (e.degree_abbre_th || e.degree_abbre_en).trim(), en: enOrNull(e.degree_abbre_en) } : null,
      field: e.field_th || e.field_en ? { th: (e.field_th || e.field_en).trim(), en: enOrNull(e.field_en) } : null,
      institution: { th: (e.institution_th || e.institution_en).trim(), en: enOrNull(e.institution_en) },
      // Some entries hold Buddhist years in the CE field (e.g. 2548): convert them.
      year: ((y: number) => (y > 2400 ? y - 543 : y))(Number(e.year_graduated_en)) || null,
    })),
    links: {
      scholar: url(f.linkGoogleScholar),
      researchgate: url(f.linkResearchGate),
      linkedin: url(f.linkLinkedin),
      homepage: url(f.linkPersonalHomepage),
      orcid: orcidOf(scopus?.author?.orcid),
    },
    research_areas: node.researchAreas.nodes.map((n) => researchArea(slug(n.slug))),
    photo: f.profileImage ? await fetchFile(f.profileImage.sourceUrl, `files/people/${code.toLowerCase()}`) : null,
    // CVs are private files in ERPNext: downloaded with the API token.
    cv: f.linkCv ? await fetchFile(f.linkCv, `private/files/cv/${code}-CV`) : null,
    modified: bkk(node.modified),
  })
  process.stdout.write('.')
}

for (const node of wp.staffs.nodes) {
  const s = node.staff_fields
  if (!s.displayWebsite) continue
  const code = uniqueCode(s.ieCode, `${s.firstnameEn} ${s.lastnameEn}`)
  legacyPeople[node.databaseId] = code
  const posTh = jsonArray(s.positionThJson)
  const posEn = jsonArray(s.positionEnJson)
  people.push({
    code,
    type: 'staff',
    order: s.displayOrder ?? 999,
    rank: null,
    has_doctorate: false,
    post_nominal: null,
    honorific: s.titleTh ? { th: s.titleTh.trim(), en: enOrNull(s.titleEn) } : null,
    first_name: { th: s.firstnameTh.trim(), en: enOrNull(s.firstnameEn) },
    last_name: { th: s.lastnameTh.trim(), en: enOrNull(s.lastnameEn) },
    emails: jsonArray(s.emailJson),
    phones: jsonArray(s.phoneThJson).map((number) => ({ number, label: null })),
    positions: posTh.map((th, i) => ({
      kind: 'job' as const,
      key: slug(posEn[i] ?? '') || `job-${i + 1}`,
      title: { th, en: posEn[i] ?? null },
      order: i + 1,
    })),
    education: [],
    links: { scholar: null, researchgate: null, linkedin: null, homepage: null, orcid: null },
    research_areas: [],
    photo: s.profileImage ? await fetchFile(s.profileImage.sourceUrl, `files/people/${code.toLowerCase()}`) : null,
    cv: null,
    modified: bkk(node.modified),
  })
  process.stdout.write('.')
}
console.log()
people.sort((a, b) => a.type.localeCompare(b.type) || a.order - b.order || a.code.localeCompare(b.code))

// ---------------------------------------------------------------- scopus

const scopus: ScopusProfile[] = []
for (const p of people.filter((p) => p.type === 'faculty')) {
  const s = oldScopus(p.code)
  if (!s?.author?.scopusId) continue
  scopus.push({
    code: p.code,
    scopus_id: s.author.scopusId,
    orcid: orcidOf(s.author.orcid),
    fetched_at: '2026-12-10T03:00:00+07:00',
    metrics: s.metrics
      ? {
          from_year: s.metrics.metricsStartYear,
          to_year: s.metrics.metricsEndYear,
          scholarly_output: s.metrics.scholarlyOutput,
          citations: s.metrics.citationCount,
          h_index: s.metrics.HIndices,
          fwci: s.metrics.FieldWeightedCitationImpact ?? null,
          citations_per_pub: s.metrics.CitationsPerPublication ?? null,
        }
      : null,
    publications: s.pubs
      .map((pub) => ({
        eid: pub.eid,
        title: pub.dcTitle,
        venue: pub.prismPublicationName ?? null,
        cover_date: pub.coverDate,
        cited_by: Number(pub.citedbyCount) || 0,
        doi: null,
        type: null,
      }))
      .sort((a, b) => b.cover_date.localeCompare(a.cover_date)),
  })
}

// ---------------------------------------------------------------- announcements

const announcements: Announcement[] = []
let seq = 0
const annId = (iso: string) => `ANN-${iso.slice(0, 4)}-${String(++seq).padStart(5, '0')}`

// 1) The real WordPress announcements become "permanent" items (the one there today is an exam policy).
for (const a of wp.announcements.nodes) {
  let body = a.content.replace(/\s+(srcset|sizes)="[^"]*"/g, '')
  const images: FileRef[] = []
  for (const m of [...body.matchAll(/<img[^>]+src="([^"]+)"/g)]) {
    const ref = await fetchFile(m[1], `files/announcements/wp-${a.databaseId}-${images.length + 1}`)
    if (!ref) continue
    images.push(ref)
    body = body.replace(m[1], ref.url) // body images point to ERPNext files; the worker rewrites them
  }
  const id = annId(a.date)
  announcements.push({
    id,
    legacy_wp_id: a.databaseId,
    kind: 'permanent',
    title: { th: (a.announcement_fields.titleTh || a.title).trim(), en: enOrNull(a.announcement_fields.titleEn) },
    body: { th: body.trim(), en: null },
    summary: null,
    cover: a.announcement_fields.coverPhoto ? await fetchFile(a.announcement_fields.coverPhoto.sourceUrl, `files/announcements/${id}-cover`) : null,
    types: ['policy', ...a.announcementTypes.nodes.map((n) => slug(n.slug))].map(announcementType),
    published_at: bkk(a.date),
    expires_at: null,
    pinned: false,
    order: announcements.filter((x) => x.kind === 'permanent').length + 1,
    attachments: images.slice(0, 1).map((file) => ({ file, label: { th: 'ประกาศฉบับเต็ม (ภาพ)', en: 'Full announcement (image)' } })),
    modified: bkk(a.modified),
  })
}

// 2) News items derived from real Facebook posts (own posts with a picture and real text).
const FB_DIR = join(FIXTURES, 'facebook')
if (!existsSync(join(FB_DIR, 'pages.json'))) throw new Error('Run scripts/capture/facebook.ts first.')
const fbPages = readJson<{ key: string; id: string }[]>(join(FB_DIR, 'pages.json'))
const PAGE_TYPES: Record<string, string[]> = {
  IECMU: ['general'],
  UG_TH: ['undergraduate'],
  GRAD: ['master', 'doctoral'],
  MASTER_IM: ['master'],
  LOGIST: ['master'],
}
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const firstLine = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.replace(/^[^\p{L}\p{N}]+/u, '').trim())
    .find((l) => l.length >= 10) ?? ''

const candidates = fbPages.flatMap((page) =>
  readJson<{ data: GraphPost[] }>(join(FB_DIR, 'feed', `${page.id}.json`))
    .data.filter((p) => !p.parent_id && p.full_picture && (p.message?.length ?? 0) > 60 && !('_synthetic' in p))
    .map((p) => ({ page, post: p })),
)
candidates.sort((a, b) => Date.parse(b.post.created_time) - Date.parse(a.post.created_time))

const news = candidates.slice(0, 16)
for (const [i, { page, post }] of news.entries()) {
  const published = new Date(Date.parse(post.created_time)).toISOString().replace(/\.\d+Z$/, '+00:00')
  const id = annId(published)
  const title = firstLine(post.message!).slice(0, 140)
  const paragraphs = post.message!.split(/\n\s*\n/).map((p) => `<p>${escapeHtml(p.trim()).replace(/\r?\n/g, '<br>')}</p>`)
  const picture = post.full_picture!.replace(`${BASE}/cdn/`, '')
  const src = join(FB_DIR, 'cdn', picture)
  const rel = `files/announcements/${id}-cover.${picture.split('.').pop()}`
  mkdirSync(dirname(join(DIR, rel)), { recursive: true })
  copyFileSync(src, join(DIR, rel))
  used.add(rel)
  const bytes = readFileSync(join(DIR, rel))
  announcements.push({
    id,
    legacy_wp_id: null,
    kind: 'news',
    title: { th: title, en: null },
    body: { th: paragraphs.join('\n'), en: null },
    summary: i === 1 ? { th: title, en: null } : null,
    cover: { url: `${BASE}/${rel}`, hash: md5(bytes), size: bytes.length, mime: picture.endsWith('png') ? 'image/png' : 'image/jpeg' },
    types: (PAGE_TYPES[page.key] ?? ['general']).map(announcementType),
    published_at: published,
    // One item expires in the future, so the field is exercised; expired items are never returned.
    expires_at: i === 2 ? '2027-06-30T23:59:59+07:00' : null,
    pinned: i === 0,
    order: null,
    attachments: [],
    modified: published,
  })
}

// ---------------------------------------------------------------- write and validate

const out: Record<ErpResource, unknown> = {
  people,
  announcements,
  scopus,
}

for (const [resource, data] of Object.entries(out) as [ErpResource, unknown][]) {
  const response = { message: { version: 1, generated_at: GENERATED_AT, data } }
  // Validate as the website will see it, with the base URL filled in.
  const served = JSON.parse(JSON.stringify(response).replaceAll(BASE, 'http://localhost:4500/erp'))
  const result = (erpResponses[resource] as z.ZodType).safeParse(served)
  if (!result.success) {
    console.error(`${resource}: does not match the contract`)
    console.error(JSON.stringify(result.error.issues.slice(0, 10), null, 2))
    process.exitCode = 1
  }
  writeJson(join(DIR, `${resource}.json`), response)
}

// Remove stored files that nothing references any more.
const walk = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])) : []
for (const abs of [...walk(join(DIR, 'files')), ...walk(join(DIR, 'private'))]) {
  const rel = abs.slice(DIR.length + 1).replaceAll('\\', '/')
  if (!used.has(rel)) rmSync(abs)
}
writeJson(SOURCES, Object.fromEntries(Object.entries(sources).filter(([, rel]) => used.has(rel))))

// Old WordPress ids → person codes, for the 301 map (people URLs change from /people/faculty/<wpId>).
writeJson(join(FIXTURES, 'legacy', 'wp-people.json'), legacyPeople)

const count = (dir: string): number =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(join(dir, e.name)) : 1), 0) : 0
console.log(
  `people ${people.length} (faculty ${people.filter((p) => p.type === 'faculty').length}), ` +
    `research areas ${researchAreas.length}, announcements ${announcements.length} (news ${news.length}), scopus ${scopus.length}; ` +
    `files ${count(join(DIR, 'files')) + count(join(DIR, 'private'))}`,
)
