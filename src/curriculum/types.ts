// Shared shapes for curriculum versions (_note/migration_plan.md §5.4). Each program version
// owns its pages; only the course list has a common shape, so /courses can search across programs
// and the worker knows which courses to read from CMU MIS.

export type ProgramCode = 'bachelor-ie' | 'bachelor-iel' | 'master-ie' | 'master-logistics' | 'master-im' | 'phd-ie'

export interface CourseGroup {
  key: string
  title: { th: string; en: string | null }
  /** 6-digit CMU course ids. Details come from MIS (table `course`). */
  courses: string[]
}

export interface CourseList {
  program: ProgramCode
  /** First intake year, B.E. ("IEL 2571"). */
  year: number
  groups: CourseGroup[]
}
