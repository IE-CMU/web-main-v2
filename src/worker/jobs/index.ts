// Job registry, in the order `pnpm sync all` runs them.

import type { SyncJob } from '../types.ts'
import erpAnnouncements from './erp-announcements.ts'
import erpPeople from './erp-people.ts'
import erpScopus from './erp-scopus.ts'
import facebookFeed from './facebook-feed.ts'
import mediaGc from './media-gc.ts'
import misCourses from './mis-courses.ts'

export const jobs: SyncJob[] = [erpPeople, erpAnnouncements, erpScopus, facebookFeed, misCourses, mediaGc]

/** Names for the CLI and the admin API: a job name, a source prefix ("erp"), or "all". */
export function selectJobs(name: string): SyncJob[] {
  if (name === 'all') return jobs
  const exact = jobs.find((j) => j.name === name)
  if (exact) return [exact]
  return jobs.filter((j) => j.name.startsWith(`${name}.`))
}
