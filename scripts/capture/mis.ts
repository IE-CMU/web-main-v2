// Capture raw CMU MIS course templates as fixtures for the mock server.
//
//   node scripts/capture/mis.ts --ids-from <csv with a course_number column>
//   node scripts/capture/mis.ts            (re-capture the ids already in the fixtures)
//   node scripts/capture/mis.ts --refresh  (fetch again even if a fixture exists)
//
// Writes mock/fixtures/mis/<courseId>.json (the API's raw JSON array, unchanged)
// and mock/fixtures/mis/_index.json ({ id: { year, term } } for the template captured).
// Sequential, 1.5 s apart, the same pacing the website's job uses.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { currentAcademicTerm, termsToTry } from '../../src/worker/sources/mis-term.ts'
import { FIXTURES, fetchJson, readJson, sleep, writeJson } from './lib.ts'

const API = 'https://mis-api.cmu.ac.th/tqf/v1/course-template'
const PAUSE_MS = 1500
const DIR = join(FIXTURES, 'mis')
const INDEX = join(DIR, '_index.json')

const args = process.argv.slice(2)
const idsFrom = args.includes('--ids-from') ? args[args.indexOf('--ids-from') + 1] : null
const refresh = args.includes('--refresh')

type Index = Record<string, { year: number; term: number } | null>
const index: Index = existsSync(INDEX) ? readJson<Index>(INDEX) : {}

let ids: string[]
if (idsFrom) {
  const lines = readFileSync(idsFrom, 'utf8').replace(/^﻿/, '').split(/\r?\n/)
  const col = lines[0].split(',').indexOf('course_number')
  if (col < 0) throw new Error(`No course_number column in ${idsFrom}`)
  ids = lines.slice(1).map((l) => l.split(',')[col]?.trim()).filter((s): s is string => !!s)
} else {
  ids = Object.keys(index)
}
ids = [...new Set(ids)].filter((id) => /^\d{6}$/.test(id) && !id.startsWith('999')).sort()

const terms = termsToTry(currentAcademicTerm())
console.log(`${ids.length} course ids; terms to try: ${terms.map((t) => `${t.year}/${t.term}`).join(' → ')}`)

let fetched = 0
let missing = 0
for (const [i, id] of ids.entries()) {
  const file = join(DIR, `${id}.json`)
  if (!refresh && existsSync(file) && index[id]) continue

  let found = false
  for (const { year, term } of terms) {
    const url = new URL(API)
    url.searchParams.set('courseid', id)
    url.searchParams.set('academicyear', String(year))
    url.searchParams.set('academicterm', String(term))
    try {
      const body = await fetchJson<unknown[]>(url, { headers: { accept: 'application/json' } }, 15_000)
      await sleep(PAUSE_MS)
      if (Array.isArray(body) && body.length > 0) {
        writeJson(file, body)
        index[id] = { year, term }
        found = true
        break
      }
    } catch (error) {
      console.warn(`  ${id} ${year}/${term}: ${(error as Error).message}`)
      await sleep(PAUSE_MS)
    }
  }
  if (found) fetched++
  else {
    missing++
    index[id] = null
  }
  console.log(`[${i + 1}/${ids.length}] ${id} ${found ? `${index[id]!.year}/${index[id]!.term}` : 'not found'}`)
  writeJson(INDEX, sortKeys(index)) // persist as we go, so an interrupted run can resume
}

writeJson(INDEX, sortKeys(index))
console.log(`Done: ${fetched} fetched, ${missing} not found.`)

function sortKeys<T>(o: Record<string, T>) {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
}
