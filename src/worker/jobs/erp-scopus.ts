// erp.scopus: Scopus author ids, metrics and publications per faculty member.
// The contract is pending a redesign (curated publication list, _note/erpnext_api.md §7);
// the tables are already shaped for it (publication.source = 'scopus' | 'manual').

import { and, eq, notInArray } from 'drizzle-orm'
import { personPublication, publication, scopusAuthor, scopusMetrics } from '../../db/schema.ts'
import { type ScopusProfile, erpResponses } from '../contracts/erp.ts'
import { erpGet } from '../sources/erpnext.ts'
import { defineJob } from '../types.ts'
import { toUtc } from '../util.ts'

export default defineJob<unknown, ScopusProfile[]>({
  name: 'erp.scopus',
  description: 'Scopus metrics and publications from ERPNext',
  schedule: '0 3 * * *',
  fetch: (ctx) => erpGet('scopus', ctx.signal),
  parse: (raw) => erpResponses.scopus.parse(raw).message.data,
  isEmpty: (profiles) => profiles.length === 0,

  async write(profiles, tx) {
    await tx.delete(scopusAuthor)
    await tx.delete(scopusMetrics)
    await tx.delete(personPublication)

    const publicationIds = new Set<string>()
    for (const p of profiles) {
      await tx.insert(scopusAuthor).values({ personCode: p.code, scopusId: p.scopus_id, orcid: p.orcid, fetchedAt: toUtc(p.fetched_at) })
      if (p.metrics)
        await tx.insert(scopusMetrics).values({
          personCode: p.code,
          fromYear: p.metrics.from_year,
          toYear: p.metrics.to_year,
          scholarlyOutput: p.metrics.scholarly_output,
          citations: p.metrics.citations,
          hIndex: p.metrics.h_index,
          fwci: p.metrics.fwci,
          citationsPerPub: p.metrics.citations_per_pub,
        })
      for (const [order, pub] of p.publications.entries()) {
        const id = `scopus:${pub.eid}`
        const row = {
          id,
          source: 'scopus' as const,
          type: pub.type,
          title: pub.title,
          authors: null,
          venue: pub.venue,
          year: Number(pub.cover_date.slice(0, 4)),
          date: pub.cover_date,
          doi: pub.doi,
          url: `https://www.scopus.com/record/display.uri?eid=${encodeURIComponent(pub.eid)}&origin=resultslist`,
          scopusEid: pub.eid,
          citedBy: pub.cited_by,
          extra: null,
        }
        // A co-authored paper appears under each author: store it once.
        if (!publicationIds.has(id)) await tx.insert(publication).values(row).onConflictDoUpdate({ target: publication.id, set: row })
        publicationIds.add(id)
        await tx.insert(personPublication).values({ personCode: p.code, publicationId: id, displayOrder: order }).onConflictDoNothing()
      }
    }

    const removed = await tx
      .delete(publication)
      .where(and(eq(publication.source, 'scopus'), publicationIds.size ? notInArray(publication.id, [...publicationIds]) : undefined))
      .returning({ id: publication.id })

    return {
      profiles: profiles.length,
      withMetrics: profiles.filter((p) => p.metrics).length,
      publications: publicationIds.size,
      publicationsRemoved: removed.length,
    }
  },
})
