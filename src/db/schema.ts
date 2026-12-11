// SQLite schema shared by the web (read-only) and the worker (the only writer).
// See _note/migration_plan.md §7. Conventions:
//   - bilingual text: _th / _en column pairs (_en may be null; display falls back to Thai)
//   - times: ISO 8601 UTC strings ("2026-12-01T03:00:00.000Z"), so they sort as text
//   - columns ending in _hash reference file.hash (sha256 of the stored bytes)

import { blob, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>()
const bool = (name: string) => integer(name, { mode: 'boolean' })

// ---------------------------------------------------------------- files (images, CVs, attachments)

export const file = sqliteTable(
  'file',
  {
    hash: text('hash').primaryKey(), // sha256 of `data`
    kind: text('kind', { enum: ['img', 'cv', 'fb', 'attachment'] }).notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    width: integer('width'),
    height: integer('height'),
    phash: text('phash'), // 64-bit dHash as 16 hex chars (Facebook pictures)
    data: blob('data', { mode: 'buffer' }).notNull(),
    createdAt: text('created_at').notNull(),
  },
)

/**
 * Where a stored file came from. The worker skips the download when it already has a file for
 * (kind, source key): ERPNext's content_hash, the Facebook image key, or the URL. Several sources
 * can point to the same bytes, which are stored once.
 */
export const fileSource = sqliteTable(
  'file_source',
  {
    kind: text('kind', { enum: ['img', 'cv', 'fb', 'attachment'] }).notNull(),
    sourceKey: text('source_key').notNull(),
    hash: text('hash').notNull(),
    sourceUrl: text('source_url').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.sourceKey] }), index('file_source_hash_idx').on(t.hash)],
)

// ---------------------------------------------------------------- people

export const person = sqliteTable(
  'person',
  {
    code: text('code').primaryKey(), // upper-case, e.g. "NR"
    type: text('type', { enum: ['faculty', 'staff'] }).notNull(),
    rank: text('rank'),
    hasDoctorate: bool('has_doctorate').notNull(),
    postNominal: text('post_nominal'),
    honorificTh: text('honorific_th'),
    honorificEn: text('honorific_en'),
    firstNameTh: text('first_name_th').notNull(),
    firstNameEn: text('first_name_en'),
    lastNameTh: text('last_name_th').notNull(),
    lastNameEn: text('last_name_en'),
    fullNameTh: text('full_name_th').notNull(), // with rank and "ดร.", computed in the worker
    fullNameEn: text('full_name_en'),
    emails: json<string[]>('emails').notNull(),
    phones: json<{ number: string; label: { th: string; en: string | null } | null }[]>('phones').notNull(),
    education: json<
      {
        degree: { th: string; en: string | null }
        degree_short: { th: string; en: string | null } | null
        field: { th: string; en: string | null } | null
        institution: { th: string; en: string | null }
        year: number | null
      }[]
    >('education').notNull(),
    links: json<Record<'scholar' | 'researchgate' | 'linkedin' | 'homepage' | 'orcid', string | null>>('links').notNull(),
    photoHash: text('photo_hash'),
    cvHash: text('cv_hash'),
    displayOrder: integer('display_order').notNull(),
    erpModified: text('erp_modified').notNull(),
    syncedAt: text('synced_at').notNull(),
  },
  (t) => [index('person_type_order_idx').on(t.type, t.displayOrder)],
)

export const personPosition = sqliteTable(
  'person_position',
  {
    personCode: text('person_code').notNull(),
    kind: text('kind', { enum: ['admin', 'job'] }).notNull(),
    key: text('key').notNull(),
    titleTh: text('title_th'),
    titleEn: text('title_en'),
    displayOrder: integer('display_order').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personCode, t.kind, t.key] }), index('person_position_key_idx').on(t.kind, t.key)],
)

// Research areas arrive inside the people payload; erp.people rebuilds both tables on every run,
// so an area nobody is tagged with disappears. Display order: English name (Thai if none).
export const researchArea = sqliteTable('research_area', {
  key: text('key').primaryKey(),
  nameTh: text('name_th').notNull(),
  nameEn: text('name_en'),
})

export const personResearchArea = sqliteTable(
  'person_research_area',
  {
    personCode: text('person_code').notNull(),
    researchAreaKey: text('research_area_key').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personCode, t.researchAreaKey] }), index('pra_area_idx').on(t.researchAreaKey)],
)

// ---------------------------------------------------------------- announcements

export const announcement = sqliteTable(
  'announcement',
  {
    id: text('id').primaryKey(), // ERPNext name
    kind: text('kind', { enum: ['news', 'permanent'] }).notNull(),
    titleTh: text('title_th').notNull(),
    titleEn: text('title_en'),
    bodyTh: text('body_th').notNull(), // sanitised HTML, ERPNext image links rewritten to /media
    bodyEn: text('body_en'),
    summaryTh: text('summary_th').notNull(), // from ERPNext, or made from the body
    summaryEn: text('summary_en'),
    coverHash: text('cover_hash'),
    publishedAt: text('published_at').notNull(),
    expiresAt: text('expires_at'),
    pinned: bool('pinned').notNull(),
    displayOrder: integer('display_order'),
    legacyWpId: integer('legacy_wp_id'),
    erpModified: text('erp_modified').notNull(),
    syncedAt: text('synced_at').notNull(),
  },
  (t) => [index('announcement_kind_published_idx').on(t.kind, t.publishedAt), uniqueIndex('announcement_wp_idx').on(t.legacyWpId)],
)

// Announcement types arrive inside the announcements payload; erp.announcements rebuilds them.
// Display order: English name (Thai if none).
export const announcementType = sqliteTable('announcement_type', {
  key: text('key').primaryKey(),
  nameTh: text('name_th').notNull(),
  nameEn: text('name_en'),
})

export const announcementTypeLink = sqliteTable(
  'announcement_type_link',
  {
    announcementId: text('announcement_id').notNull(),
    typeKey: text('type_key').notNull(),
  },
  (t) => [primaryKey({ columns: [t.announcementId, t.typeKey] }), index('atl_type_idx').on(t.typeKey)],
)

export const announcementAttachment = sqliteTable(
  'announcement_attachment',
  {
    announcementId: text('announcement_id').notNull(),
    position: integer('position').notNull(),
    fileHash: text('file_hash').notNull(),
    filename: text('filename').notNull(),
    labelTh: text('label_th'),
    labelEn: text('label_en'),
  },
  (t) => [primaryKey({ columns: [t.announcementId, t.position] })],
)

// ---------------------------------------------------------------- courses (CMU MIS)

export const course = sqliteTable('course', {
  id: text('id').primaryKey(), // 6-digit CourseID
  prefixTh: text('prefix_th'),
  prefixEn: text('prefix_en'),
  titleTh: text('title_th'),
  titleEn: text('title_en'),
  descriptionTh: text('description_th'),
  descriptionEn: text('description_en'),
  credits: real('credits'),
  creditText: text('credit_text'),
  lectureHours: real('lecture_hours'),
  labHours: real('lab_hours'),
  selfStudyHours: real('self_study_hours'),
  prerequisiteTh: text('prerequisite_th'),
  prerequisiteEn: text('prerequisite_en'),
  geKind: text('ge_kind'),
  geGroup: integer('ge_group'),
  closed: bool('closed').notNull(),
  closedEffective: text('closed_effective'),
  replacedBy: text('replaced_by'),
  sourceYear: integer('source_year').notNull(),
  sourceTerm: integer('source_term').notNull(),
  misHash: text('mis_hash').notNull(),
  missingSince: text('missing_since'), // set while MIS fails or no longer knows the course
  syncedAt: text('synced_at').notNull(),
})

// ---------------------------------------------------------------- research output (Scopus; curated list pending)

export const scopusAuthor = sqliteTable('scopus_author', {
  personCode: text('person_code').primaryKey(),
  scopusId: text('scopus_id').notNull(),
  orcid: text('orcid'),
  fetchedAt: text('fetched_at').notNull(),
})

export const scopusMetrics = sqliteTable('scopus_metrics', {
  personCode: text('person_code').primaryKey(),
  fromYear: integer('from_year').notNull(),
  toYear: integer('to_year').notNull(),
  scholarlyOutput: integer('scholarly_output').notNull(),
  citations: integer('citations').notNull(),
  hIndex: integer('h_index').notNull(),
  fwci: real('fwci'),
  citationsPerPub: real('citations_per_pub'),
})

export const publication = sqliteTable(
  'publication',
  {
    id: text('id').primaryKey(), // "scopus:<eid>" for now; ERPNext ids once the curated list exists
    source: text('source', { enum: ['scopus', 'manual'] }).notNull(),
    type: text('type'),
    title: text('title').notNull(),
    authors: text('authors'),
    venue: text('venue'),
    year: integer('year'),
    date: text('date'),
    doi: text('doi'),
    url: text('url'),
    scopusEid: text('scopus_eid'),
    citedBy: integer('cited_by'),
    extra: json<Record<string, unknown>>('extra'),
  },
  (t) => [index('publication_year_idx').on(t.year)],
)

export const personPublication = sqliteTable(
  'person_publication',
  {
    personCode: text('person_code').notNull(),
    publicationId: text('publication_id').notNull(),
    displayOrder: integer('display_order').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personCode, t.publicationId] }), index('pp_publication_idx').on(t.publicationId)],
)

// ---------------------------------------------------------------- Facebook

export const facebookPost = sqliteTable(
  'facebook_post',
  {
    id: text('id').primaryKey(), // Graph id: <pageId>_<postId>
    pageKey: text('page_key').notNull(),
    createdTime: text('created_time').notNull(),
    message: text('message'),
    permalinkUrl: text('permalink_url').notNull(),
    statusType: text('status_type'),
    rootId: text('root_id').notNull(), // post-id part of parent_id ?? id
    imageKey: text('image_key'),
    imageHash: text('image_hash'),
    canonicalId: text('canonical_id').notNull(), // the post shown for this post's duplicate group
    fetchedAt: text('fetched_at').notNull(),
  },
  (t) => [index('fb_page_created_idx').on(t.pageKey, t.createdTime), index('fb_canonical_idx').on(t.canonicalId)],
)

// ---------------------------------------------------------------- redirects

export const legacyRedirect = sqliteTable('legacy_redirect', {
  fromPath: text('from_path').primaryKey(),
  toPath: text('to_path').notNull(),
})

// ---------------------------------------------------------------- sync bookkeeping

export const syncRun = sqliteTable(
  'sync_run',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    job: text('job').notNull(),
    trigger: text('trigger', { enum: ['cli', 'api', 'cron', 'startup'] }).notNull(),
    status: text('status', { enum: ['running', 'ok', 'partial', 'failed', 'skipped'] }).notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    durationMs: integer('duration_ms'),
    stats: json<Record<string, unknown>>('stats'),
    error: text('error'),
  },
  (t) => [index('sync_run_job_started_idx').on(t.job, t.startedAt)],
)

export const syncPayload = sqliteTable(
  'sync_payload',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    job: text('job').notNull(),
    runId: integer('run_id').notNull(),
    fetchedAt: text('fetched_at').notNull(),
    payload: text('payload').notNull(), // raw JSON as received
  },
  (t) => [index('sync_payload_job_idx').on(t.job, t.id)],
)

export const jobLock = sqliteTable('job_lock', {
  job: text('job').primaryKey(),
  holder: text('holder').notNull(),
  runId: integer('run_id'),
  lockedUntil: text('locked_until').notNull(),
})

