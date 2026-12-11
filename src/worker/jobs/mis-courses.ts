// mis.courses: course details from CMU MIS for every course in the curriculum course lists.
// Rules (_note/migration_plan.md §5.3, ported from iel-mko2-71 src/course_des):
//   - one request at a time, MIS_PAUSE_MS apart
//   - current term first; on an empty answer fall back to earlier regular terms (1 and 2 only)
//   - an error or "not found in any term" marks the course failed; it keeps its stored row
//     (missing_since is set), so the page still shows the last known text

import { eq, isNull, notInArray, and } from 'drizzle-orm'
import { allCourseIds } from '../../curriculum/course-lists.ts'
import { course } from '../../db/schema.ts'
import { type Course, type MisCourseTemplate, misResponse, toCourse } from '../contracts/mis.ts'
import { env } from '../env.ts'
import { fetchJson } from '../fetch.ts'
import { currentAcademicTerm, termsToTry } from '../sources/mis-term.ts'
import { defineJob } from '../types.ts'
import { nowUtc, sha256, sleep } from '../util.ts'

const TERMS_TO_TRY = 5

interface Fetched {
  ids: string[]
  found: Record<string, unknown[]> // raw MIS answer for the term that had the course
  failed: Record<string, string>
}
interface Parsed {
  ids: string[]
  courses: Course[]
  failed: string[]
}

export default defineJob<Fetched, Parsed>({
  name: 'mis.courses',
  description: 'Course details from CMU MIS for the courses in the curriculum lists',
  schedule: '0 4 * * *',
  timeoutMs: 60 * 60_000,

  async fetch(ctx) {
    const ids = allCourseIds()
    const terms = termsToTry(env.misAcademicOverride ?? currentAcademicTerm(), TERMS_TO_TRY)
    const out: Fetched = { ids, found: {}, failed: {} }
    let first = true
    for (const id of ids) {
      for (const t of terms) {
        if (!first) await sleep(env.misPauseMs, ctx.signal)
        first = false
        const url = `${env.misUrl}/tqf/v1/course-template?courseid=${id}&academicyear=${t.year}&academicterm=${t.term}`
        try {
          const body = await fetchJson<unknown[]>(url, { timeoutMs: 20_000, retries: 2, signal: ctx.signal })
          if (Array.isArray(body) && body.length > 0) {
            out.found[id] = body
            break
          }
        } catch (error) {
          if (ctx.signal.aborted) throw error
          out.failed[id] = (error as Error).message
          break
        }
      }
      if (!out.found[id] && !out.failed[id]) out.failed[id] = `not found in MIS for ${terms.map((t) => `${t.year}/${t.term}`).join(', ')}`
    }
    ctx.log(`${Object.keys(out.found).length} found, ${Object.keys(out.failed).length} failed of ${ids.length}`)
    return out
  },

  parse(raw, ctx) {
    const courses: Course[] = []
    const failed = Object.keys(raw.failed)
    for (const [id, reason] of Object.entries(raw.failed)) ctx.itemFailed(id, reason)
    for (const [id, body] of Object.entries(raw.found)) {
      const parsed = misResponse.safeParse(body)
      if (!parsed.success) {
        ctx.itemFailed(id, `does not match the contract: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`)
        failed.push(id)
        continue
      }
      courses.push(toCourse(parsed.data[0] as MisCourseTemplate))
    }
    return { ids: raw.ids, courses, failed }
  },

  isEmpty: (p) => p.courses.length === 0,

  async write(p, tx) {
    const syncedAt = nowUtc()
    const before = new Map((await tx.select({ id: course.id, misHash: course.misHash }).from(course)).map((r) => [r.id, r.misHash]))
    let added = 0
    let changed = 0
    for (const c of p.courses) {
      // The hash ignores the term the text came from, so a new term with the same text is no change.
      const { source_year, source_term, ...content } = c
      const misHash = sha256(JSON.stringify(content))
      const row = {
        id: c.id,
        prefixTh: c.prefix_th,
        prefixEn: c.prefix_en,
        titleTh: c.title_th,
        titleEn: c.title_en,
        descriptionTh: c.description_th,
        descriptionEn: c.description_en,
        credits: c.credits,
        creditText: c.credit_text,
        lectureHours: c.lecture_hours,
        labHours: c.lab_hours,
        selfStudyHours: c.self_study_hours,
        prerequisiteTh: c.prerequisite_th,
        prerequisiteEn: c.prerequisite_en,
        geKind: c.ge_kind,
        geGroup: c.ge_group,
        closed: c.closed,
        closedEffective: c.closed_effective,
        replacedBy: c.replaced_by,
        sourceYear: source_year,
        sourceTerm: source_term,
        misHash,
        missingSince: null,
        syncedAt,
      }
      await tx.insert(course).values(row).onConflictDoUpdate({ target: course.id, set: row })
      if (!before.has(c.id)) added++
      else if (before.get(c.id) !== misHash) changed++
    }
    // Failed courses keep their row; remember since when MIS hasn't given them.
    for (const id of p.failed) await tx.update(course).set({ missingSince: syncedAt }).where(and(eq(course.id, id), isNull(course.missingSince)))
    // Courses no longer in any curriculum list.
    const removed = await tx.delete(course).where(notInArray(course.id, p.ids)).returning({ id: course.id })

    return {
      courses: p.ids.length,
      fetched: p.courses.length,
      added,
      changed,
      failed: p.failed.length,
      neverFetched: p.failed.filter((id) => !before.has(id)).length,
      removed: removed.map((r) => r.id),
    }
  },
})
