// CMU academic year and term, used to pick which MIS course template to read.
//
// CMU's calendar (approximate, good enough for picking a template):
//   term 1: June to October, term 2: November to March, term 3 (summer): April to May.
// The academic year is in Buddhist Era and starts in June.
// MIS has a template row for every term, but term 3 (summer) is skipped: the regular
// terms carry the canonical description.

export interface AcademicTerm {
  year: number // B.E., e.g. 2569
  term: 1 | 2
}

export function currentAcademicTerm(now = new Date()): AcademicTerm {
  // Use Bangkok time so the switch happens on the right day.
  const bkk = new Date(now.getTime() + 7 * 60 * 60 * 1000)
  const month = bkk.getUTCMonth() + 1
  const ceYear = bkk.getUTCFullYear()
  const year = (month >= 6 ? ceYear : ceYear - 1) + 543
  if (month >= 6 && month <= 10) return { year, term: 1 }
  return { year, term: 2 } // November to May (summer counts as term 2)
}

/** The current term, then earlier regular terms: (2569,2) → (2569,1) → (2568,2) → ... */
export function termsToTry(start: AcademicTerm, count = 5): AcademicTerm[] {
  const out: AcademicTerm[] = []
  let { year, term } = start
  for (let i = 0; i < count; i++) {
    out.push({ year, term })
    if (term === 2) term = 1
    else {
      term = 2
      year -= 1
    }
  }
  return out
}
