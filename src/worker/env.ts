// Worker settings from the environment. Read lazily, so a job only needs the settings it uses
// (e.g. `pnpm sync mis.courses` works without ERPNext credentials).

import { existsSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'))

function required(name: string): string {
  const value = process.env[name]?.trim().replace(/^(['"])(.*)\1$/, '$2')
  if (!value) throw new Error(`Missing environment variable: ${name}`)
  return value
}
const optional = (name: string) => process.env[name]?.trim().replace(/^(['"])(.*)\1$/, '$2') || undefined
const number = (name: string, fallback: number) => {
  const v = optional(name)
  if (v == null) return fallback
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${v}"`)
  return n
}
const stripSlash = (s: string) => s.replace(/\/+$/, '')

export const env = {
  root,
  get dbFile() {
    return required('DB_FILE_NAME')
  },
  get erpUrl() {
    return stripSlash(required('ERP_URL'))
  },
  get erpAuth() {
    return `token ${required('ERP_API_KEY')}:${required('ERP_API_SECRET')}`
  },
  get fbGraphUrl() {
    return stripSlash(required('FB_GRAPH_URL')) // https://graph.facebook.com in production
  },
  get misUrl() {
    return stripSlash(required('MIS_URL')) // https://mis-api.cmu.ac.th in production
  },
  /** Pause between MIS requests (the real API is paced at 1.5 s; set lower against the mock). */
  get misPauseMs() {
    return number('MIS_PAUSE_MS', 1500)
  },
  get misAcademicOverride() {
    const year = optional('MIS_ACADEMIC_YEAR')
    const term = optional('MIS_ACADEMIC_TERM')
    return year && term ? { year: Number(year), term: Number(term) as 1 | 2 } : null
  },
  get newsMaxAgeMonths() {
    return number('ANNOUNCEMENT_NEWS_MAX_AGE_MONTHS', 24)
  },
  get fbPostLimit() {
    return number('FB_POST_LIMIT', 25)
  },
  get fbRetentionPerPage() {
    return number('FB_RETENTION_PER_PAGE', 50)
  },
}
