// Every curriculum version's course list. Add a version here when its courses.ts is created.
// Relative imports only: the worker (plain Node) reads this file too.

import bachelorIel2571 from './bachelor-iel/2571/courses.ts'
import type { CourseList } from './types.ts'

export const courseLists: CourseList[] = [bachelorIel2571]

/** All course ids across programs and versions, sorted, without MIS placeholders (999xxx). */
export const allCourseIds = () =>
  [...new Set(courseLists.flatMap((l) => l.groups.flatMap((g) => g.courses)))].filter((id) => /^\d{6}$/.test(id) && !id.startsWith('999')).sort()
