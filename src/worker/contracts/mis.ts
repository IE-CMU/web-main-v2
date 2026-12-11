// CMU MIS TQF course-template contract (GET https://mis-api.cmu.ac.th/tqf/v1/course-template).
// The API returns a JSON array with zero or one template. Only the fields the website keeps
// are checked; MIS's misspelled keys (LectureHouse, TranferToCourseID) stay inside this file.

import { z } from 'zod'

/** MIS pads empty values with spaces ("    "): treat blank strings as missing. */
const blank = z
  .string()
  .nullish()
  .transform((s) => (s == null || s.trim() === '' ? null : s.trim()))

const num = z.number().nullish()

export const misCourseTemplate = z.object({
  CourseID: z.string().regex(/^\d{6}$/),
  AcademicYear: z.union([z.string(), z.number()]).transform((v) => Number(v)),
  AcademicTerm: z.union([z.string(), z.number()]).transform((v) => Number(v)),
  CourseCodeEng: blank,
  CourseCodeTha: blank,
  CourseTitleEng: blank,
  CourseTitleTha: blank,
  CourseDescriptionEng: blank,
  CourseDescriptionTha: blank,
  Credit: blank, // "3(3-0-6)"
  TotalCredit: num,
  LectureHouse: num,
  LabHour: num,
  SelfLearning: num,
  PreText: blank,
  PreTextTh: blank,
  IsThesisOrISOrGE: blank,
  GroupTypeGeneralEducationID: num,
  CourseTemplateCloseTypeID: num,
  CourseCloseEffectYear: blank,
  CourseCloseEffectTerm: num,
  TranferToCourseID: blank,
})
export type MisCourseTemplate = z.infer<typeof misCourseTemplate>

/** The API's response body: an array with zero or one template. */
export const misResponse = z.array(misCourseTemplate).max(1)

/** A course as the website stores it (the `course` table, see the migration plan §5.3 and §7). */
export interface Course {
  id: string
  prefix_th: string | null
  prefix_en: string | null
  title_th: string | null
  title_en: string | null
  description_th: string | null
  description_en: string | null
  credits: number | null
  credit_text: string | null
  lecture_hours: number | null
  lab_hours: number | null
  self_study_hours: number | null
  prerequisite_th: string | null
  prerequisite_en: string | null
  ge_kind: string | null
  ge_group: number | null
  closed: boolean
  closed_effective: string | null // "2569/1"
  replaced_by: string | null
  source_year: number
  source_term: number
}

const noPrereq = (s: string | null) => (s == null || /^(none|-|ไม่มี)$/i.test(s) ? null : s)

export function toCourse(t: MisCourseTemplate): Course {
  const closed = (t.CourseTemplateCloseTypeID ?? 0) !== 0
  return {
    id: t.CourseID,
    prefix_th: t.CourseCodeTha,
    prefix_en: t.CourseCodeEng,
    title_th: t.CourseTitleTha,
    title_en: t.CourseTitleEng,
    description_th: t.CourseDescriptionTha,
    description_en: t.CourseDescriptionEng,
    credits: t.TotalCredit ?? null,
    credit_text: t.Credit,
    lecture_hours: t.LectureHouse ?? null,
    lab_hours: t.LabHour ?? null,
    self_study_hours: t.SelfLearning ?? null,
    prerequisite_th: noPrereq(t.PreTextTh),
    prerequisite_en: noPrereq(t.PreText),
    ge_kind: t.IsThesisOrISOrGE,
    ge_group: t.GroupTypeGeneralEducationID || null,
    closed,
    closed_effective: closed && t.CourseCloseEffectYear ? `${t.CourseCloseEffectYear}/${t.CourseCloseEffectTerm ?? ''}` : null,
    replaced_by: t.TranferToCourseID && /^\d{6}$/.test(t.TranferToCourseID) ? t.TranferToCourseID : null,
    source_year: t.AcademicYear,
    source_term: t.AcademicTerm,
  }
}
