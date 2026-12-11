// erp.people: faculty and staff, their positions and research areas (sent inside each person),
// photos and CVs.

import { notInArray } from 'drizzle-orm'
import { type AcademicRank, academicRanks } from '../../data/academic-ranks.ts'
import { person, personPosition, personResearchArea, researchArea } from '../../db/schema.ts'
import { type Person, erpResponses } from '../contracts/erp.ts'
import { erpGet, erpHeaders } from '../sources/erpnext.ts'
import { type FileRequest, defineJob } from '../types.ts'
import { nowUtc, toUtc } from '../util.ts'

const PORTRAIT_WIDTH = 800

export default defineJob<unknown, Person[]>({
  name: 'erp.people',
  description: 'Faculty and staff from ERPNext, with photos and public CVs',
  schedule: '20 */6 * * *',
  fetch: (ctx) => erpGet('people', ctx.signal),
  parse: (raw) => erpResponses.people.parse(raw).message.data,
  isEmpty: (people) => people.length === 0,

  files(people) {
    const out: FileRequest[] = []
    for (const p of people) {
      if (p.photo)
        out.push({ url: p.photo.url, kind: 'img', sourceKey: p.photo.hash, maxWidth: PORTRAIT_WIDTH, headers: erpHeaders(), optional: true, itemId: `${p.code} photo` })
      if (p.cv) out.push({ url: p.cv.url, kind: 'cv', sourceKey: p.cv.hash, headers: erpHeaders(), optional: true, itemId: `${p.code} CV` })
    }
    return out
  },

  async write(people, tx, { files }) {
    const existing = new Map(
      (await tx.select({ code: person.code, photoHash: person.photoHash, cvHash: person.cvHash, erpModified: person.erpModified }).from(person)).map(
        (r) => [r.code, r],
      ),
    )
    const syncedAt = nowUtc()
    let added = 0
    let updated = 0

    for (const p of people) {
      const before = existing.get(p.code)
      // A photo or CV that failed to download keeps the previous file (the run is `partial`).
      const photoHash = p.photo ? (files.get('img', p.photo.url)?.hash ?? before?.photoHash ?? null) : null
      const cvHash = p.cv ? (files.get('cv', p.cv.url)?.hash ?? before?.cvHash ?? null) : null
      const row = {
        code: p.code,
        type: p.type,
        rank: p.rank,
        hasDoctorate: p.has_doctorate,
        postNominal: p.post_nominal,
        honorificTh: p.honorific?.th ?? null,
        honorificEn: p.honorific?.en ?? null,
        firstNameTh: p.first_name.th,
        firstNameEn: p.first_name.en,
        lastNameTh: p.last_name.th,
        lastNameEn: p.last_name.en,
        ...fullNames(p),
        emails: p.emails,
        phones: p.phones,
        education: p.education,
        links: p.links,
        photoHash,
        cvHash,
        displayOrder: p.order,
        erpModified: toUtc(p.modified),
        syncedAt,
      }
      await tx.insert(person).values(row).onConflictDoUpdate({ target: person.code, set: row })
      if (!before) added++
      else if (before.erpModified !== row.erpModified || before.photoHash !== photoHash || before.cvHash !== cvHash) updated++
    }

    const codes = people.map((p) => p.code)
    const removed = await tx.delete(person).where(notInArray(person.code, codes)).returning({ code: person.code })

    // Positions and research areas: replace them all (small tables, one transaction).
    await tx.delete(personPosition)
    await tx.delete(personResearchArea)
    await tx.delete(researchArea)
    const areas = new Map(people.flatMap((p) => p.research_areas.map((a) => [a.key, a] as const)))
    for (const a of areas.values()) await tx.insert(researchArea).values({ key: a.key, nameTh: a.name.th, nameEn: a.name.en })
    for (const p of people) {
      for (const pos of p.positions)
        await tx
          .insert(personPosition)
          .values({ personCode: p.code, kind: pos.kind, key: pos.key, titleTh: pos.title?.th ?? null, titleEn: pos.title?.en ?? null, displayOrder: pos.order })
          .onConflictDoNothing()
      for (const area of p.research_areas) await tx.insert(personResearchArea).values({ personCode: p.code, researchAreaKey: area.key })
    }

    return {
      people: people.length,
      faculty: people.filter((p) => p.type === 'faculty').length,
      researchAreas: areas.size,
      added,
      updated,
      removed: removed.map((r) => r.code),
    }
  },
})

/** "ผศ.ดร.นิรันดร์ พิสุทธอานนท์" / "Asst. Prof. Nirand Pisutha-Arnond, Ph.D." */
export function fullNames(p: Person) {
  const rank = p.rank ? academicRanks[p.rank as AcademicRank] : null
  const th =
    p.type === 'staff'
      ? `${p.honorific?.th ?? ''}${p.first_name.th} ${p.last_name.th}`
      : `${rank?.thShort ?? ''}${p.has_doctorate ? 'ดร.' : ''}${p.first_name.th} ${p.last_name.th}`
  let en: string | null = null
  if (p.first_name.en && p.last_name.en) {
    const prefix = p.type === 'staff' ? (p.honorific?.en ?? '') : (rank?.enShort ?? '')
    en = [prefix, p.first_name.en, p.last_name.en].filter(Boolean).join(' ')
    if (p.type === 'faculty' && p.post_nominal) en += `, ${p.post_nominal}`
  }
  return { fullNameTh: th, fullNameEn: en }
}
