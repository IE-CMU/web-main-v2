// media.gc: delete stored files nothing points to any more, then give the space back.
// A file is kept for GRACE_DAYS after it was stored, so a page rendered just before a sync
// that dropped it can still load it.

import { and, lt, notInArray, sql } from 'drizzle-orm'
import { announcement, announcementAttachment, facebookPost, file, fileSource, person } from '../../db/schema.ts'
import { mediaHashesIn } from '../../lib/media/path.ts'
import { defineJob } from '../types.ts'

const GRACE_DAYS = 7

export default defineJob<null, null>({
  name: 'media.gc',
  description: 'Delete unreferenced stored files and reclaim the space',
  schedule: '30 4 * * 0',
  allowEmpty: true,
  storePayload: false,
  fetch: async () => null,
  parse: () => null,

  async write(_, tx) {
    const used = new Set<string>()
    const add = (h: string | null) => h && used.add(h)
    for (const r of await tx.select({ a: person.photoHash, b: person.cvHash }).from(person)) add(r.a), add(r.b)
    for (const r of await tx.select({ a: announcement.coverHash, th: announcement.bodyTh, en: announcement.bodyEn }).from(announcement)) {
      add(r.a)
      for (const h of mediaHashesIn(`${r.th}${r.en ?? ''}`)) used.add(h)
    }
    for (const r of await tx.select({ a: announcementAttachment.fileHash }).from(announcementAttachment)) add(r.a)
    for (const r of await tx.select({ a: facebookPost.imageHash }).from(facebookPost)) add(r.a)

    const cutoff = new Date(Date.now() - GRACE_DAYS * 86_400_000).toISOString()
    const keep = [...used]
    const gone = await tx
      .delete(file)
      .where(and(lt(file.createdAt, cutoff), keep.length ? notInArray(file.hash, keep) : undefined))
      .returning({ hash: file.hash, size: file.size })
    const sources = await tx
      .delete(fileSource)
      .where(sql`${fileSource.hash} not in (select ${file.hash} from ${file})`)
      .returning({ key: fileSource.sourceKey })
    return {
      filesDeleted: gone.length,
      bytesFreed: gone.reduce((n, f) => n + f.size, 0),
      sourcesDeleted: sources.length,
      filesKept: (await tx.select({ n: sql<number>`count(*)` }).from(file))[0].n,
    }
  },

  async after(ctx) {
    await ctx.db.run(sql`PRAGMA incremental_vacuum`)
  },
})
