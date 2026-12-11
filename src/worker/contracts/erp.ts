// ERPNext → website contract, v1. The prose version is _note/erpnext_api.md;
// keep the two in step.

import { z } from 'zod'
import { bilingual, bilingualHtml, date, datetime, envelope, fileRef, frappe, key, optionalText, text } from './common.ts'

// ---------------------------------------------------------------- shared keys (§2)

export const ACADEMIC_RANKS = [
  'lecturer',
  'assistant_professor',
  'associate_professor',
  'professor',
  'professor_emeritus',
  'professor_practice',
] as const
export const academicRank = z.enum(ACADEMIC_RANKS)

export const ADMIN_POSITION_KEYS = [
  'dept-head',
  'dept-vice-head',
  'dept-assistant-head',
  'chair-phd-ie',
  'chair-master-ie',
  'chair-master-logistics',
  'chair-master-im',
  'chair-bachelor-ie',
  'chair-bachelor-iel',
] as const
export type AdminPositionKey = (typeof ADMIN_POSITION_KEYS)[number]

const position = z
  .object({
    kind: z.enum(['admin', 'job']),
    key,
    title: bilingual.nullable(),
    order: z.number().int(),
  })
  .superRefine((p, ctx) => {
    if (p.kind === 'admin' && !(ADMIN_POSITION_KEYS as readonly string[]).includes(p.key))
      ctx.addIssue({ code: 'custom', path: ['key'], message: `unknown admin position key "${p.key}"` })
    if (p.kind === 'job' && !p.title)
      ctx.addIssue({ code: 'custom', path: ['title'], message: 'a job position needs a title' })
  })

// ---------------------------------------------------------------- people (§3)

export const person = z.object({
  code: z.string().regex(/^[A-Z]{2,4}$/, 'expected 2–4 upper-case letters'),
  type: z.enum(['faculty', 'staff']),
  order: z.number().int(),
  rank: academicRank.nullable(),
  has_doctorate: z.boolean(),
  post_nominal: optionalText,
  honorific: bilingual.nullable(),
  first_name: bilingual,
  last_name: bilingual,
  emails: z.array(z.email()),
  phones: z.array(z.object({ number: text, label: bilingual.nullable() })),
  positions: z.array(position),
  education: z.array(
    z.object({
      degree: bilingual,
      degree_short: bilingual.nullable(),
      field: bilingual.nullable(),
      institution: bilingual,
      year: z.number().int().min(1900).max(2200).nullable(),
    }),
  ),
  links: z.object({
    scholar: z.url().nullable(),
    researchgate: z.url().nullable(),
    linkedin: z.url().nullable(),
    homepage: z.url().nullable(),
    orcid: z
      .string()
      .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/, 'expected a bare ORCID id')
      .nullable(),
  }),
  research_areas: z.array(key),
  photo: fileRef.nullable(),
  cv: fileRef.nullable(),
  modified: datetime,
})
export type Person = z.infer<typeof person>

// ---------------------------------------------------------------- taxonomies (§5)

const term = z.object({ key, name: bilingual, order: z.number().int() })

export const taxonomies = z.object({
  research_areas: z.array(term),
  announcement_types: z.array(term),
})
export type Taxonomies = z.infer<typeof taxonomies>

// ---------------------------------------------------------------- announcements (§6)

export const announcement = z
  .object({
    id: text,
    legacy_wp_id: z.number().int().nullable(),
    kind: z.enum(['news', 'permanent']),
    title: bilingual,
    body: bilingualHtml,
    summary: bilingual.nullable(),
    cover: fileRef.nullable(),
    types: z.array(key),
    published_at: datetime,
    expires_at: datetime.nullable(),
    pinned: z.boolean(),
    order: z.number().int().nullable(),
    attachments: z.array(z.object({ file: fileRef, label: bilingual.nullable() })),
    modified: datetime,
  })
  .superRefine((a, ctx) => {
    if (a.kind === 'permanent' && a.expires_at)
      ctx.addIssue({ code: 'custom', path: ['expires_at'], message: 'permanent items do not expire' })
    if (a.kind === 'permanent' && a.pinned)
      ctx.addIssue({ code: 'custom', path: ['pinned'], message: 'only news can be pinned' })
    if (a.kind === 'news' && a.order != null)
      ctx.addIssue({ code: 'custom', path: ['order'], message: 'order is for permanent items only' })
  })
export type Announcement = z.infer<typeof announcement>

// ---------------------------------------------------------------- scopus (§7, pending redesign)

export const scopusProfile = z.object({
  code: z.string().regex(/^[A-Z]{2,4}$/),
  scopus_id: z.string().regex(/^\d+$/),
  orcid: z
    .string()
    .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/)
    .nullable(),
  fetched_at: datetime,
  metrics: z
    .object({
      from_year: z.number().int(),
      to_year: z.number().int(),
      scholarly_output: z.number().int().nonnegative(),
      citations: z.number().int().nonnegative(),
      h_index: z.number().int().nonnegative(),
      fwci: z.number().nonnegative().nullable(),
      citations_per_pub: z.number().nonnegative().nullable(),
    })
    .nullable(),
  publications: z.array(
    z.object({
      eid: text,
      title: text,
      venue: optionalText,
      cover_date: date,
      cited_by: z.number().int().nonnegative(),
      doi: optionalText,
      type: optionalText,
    }),
  ),
})
export type ScopusProfile = z.infer<typeof scopusProfile>

// ---------------------------------------------------------------- responses

export const erpResponses = {
  people: frappe(envelope(z.array(person))),
  taxonomies: frappe(envelope(taxonomies)),
  announcements: frappe(envelope(z.array(announcement))),
  scopus: frappe(envelope(z.array(scopusProfile))),
} as const
export type ErpResource = keyof typeof erpResponses
export const ERP_RESOURCES = Object.keys(erpResponses) as ErpResource[]

/** Method path for a resource: /api/method/ie_web.api.v1.<resource> */
export const erpMethodPath = (resource: ErpResource) => `/api/method/ie_web.api.v1.${resource}`
