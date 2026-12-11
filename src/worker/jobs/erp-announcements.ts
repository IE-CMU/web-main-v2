// erp.announcements: news (aged out after ANNOUNCEMENT_NEWS_MAX_AGE_MONTHS) and permanent items.
// Bodies are sanitised, and images inside them that live on ERPNext are stored and relinked to /media.

import { notInArray } from 'drizzle-orm'
import sanitizeHtml from 'sanitize-html'
import { announcement, announcementAttachment, announcementType, announcementTypeLink } from '../../db/schema.ts'
import { mediaPath } from '../../lib/media/path.ts'
import { type Announcement, erpResponses } from '../contracts/erp.ts'
import { env } from '../env.ts'
import { erpGet, erpHeaders } from '../sources/erpnext.ts'
import { type FileMap, type FileRequest, defineJob } from '../types.ts'
import { htmlToText, nowUtc, toUtc, truncate } from '../util.ts'

const COVER_WIDTH = 1600
const SUMMARY_LENGTH = 200

export default defineJob<unknown, Announcement[]>({
  name: 'erp.announcements',
  description: 'Announcements (news and permanent) from ERPNext',
  schedule: '25 */6 * * *',
  allowEmpty: true, // no announcements at all is a valid state
  fetch: (ctx) => erpGet('announcements', ctx.signal, { news_since: newsSince(env.newsMaxAgeMonths) }),
  parse: (raw) => erpResponses.announcements.parse(raw).message.data,
  isEmpty: (items) => items.length === 0,

  files(items) {
    const out: FileRequest[] = []
    for (const a of items) {
      const item = { headers: erpHeaders(), optional: true, itemId: a.id }
      if (a.cover) out.push({ ...item, url: a.cover.url, kind: 'img', sourceKey: a.cover.hash, maxWidth: COVER_WIDTH })
      for (const att of a.attachments) out.push({ ...item, url: att.file.url, kind: 'attachment', sourceKey: att.file.hash })
      for (const html of [a.body.th, a.body.en])
        for (const url of erpImages(html)) out.push({ ...item, url, kind: 'img', sourceKey: url, maxWidth: COVER_WIDTH })
    }
    return out
  },

  async write(items, tx, { files }) {
    const syncedAt = nowUtc()
    const before = new Set((await tx.select({ id: announcement.id }).from(announcement)).map((r) => r.id))
    for (const a of items) {
      const bodyTh = cleanBody(a.body.th, files)
      const bodyEn = a.body.en ? cleanBody(a.body.en, files) : null
      const row = {
        id: a.id,
        kind: a.kind,
        titleTh: a.title.th,
        titleEn: a.title.en,
        bodyTh,
        bodyEn,
        summaryTh: a.summary?.th ?? truncate(htmlToText(bodyTh).replace(/\s+/g, ' '), SUMMARY_LENGTH),
        summaryEn: a.summary?.en ?? (bodyEn ? truncate(htmlToText(bodyEn).replace(/\s+/g, ' '), SUMMARY_LENGTH) : null),
        coverHash: a.cover ? (files.get('img', a.cover.url)?.hash ?? null) : null,
        publishedAt: toUtc(a.published_at),
        expiresAt: a.expires_at ? toUtc(a.expires_at) : null,
        pinned: a.pinned,
        displayOrder: a.order,
        legacyWpId: a.legacy_wp_id,
        erpModified: toUtc(a.modified),
        syncedAt,
      }
      await tx.insert(announcement).values(row).onConflictDoUpdate({ target: announcement.id, set: row })
    }

    const ids = items.map((a) => a.id)
    const removed = await tx
      .delete(announcement)
      .where(ids.length ? notInArray(announcement.id, ids) : undefined)
      .returning({ id: announcement.id })

    await tx.delete(announcementTypeLink)
    await tx.delete(announcementAttachment)
    await tx.delete(announcementType)
    const types = new Map(items.flatMap((a) => a.types.map((t) => [t.key, t] as const)))
    for (const t of types.values()) await tx.insert(announcementType).values({ key: t.key, nameTh: t.name.th, nameEn: t.name.en })
    for (const a of items) {
      for (const type of a.types) await tx.insert(announcementTypeLink).values({ announcementId: a.id, typeKey: type.key })
      let position = 0
      for (const att of a.attachments) {
        const stored = files.get('attachment', att.file.url)
        if (!stored) continue // download failed: listed in the run's failed items
        await tx.insert(announcementAttachment).values({
          announcementId: a.id,
          position: position++,
          fileHash: stored.hash,
          filename: decodeURIComponent(new URL(att.file.url).pathname.split('/').pop() ?? 'file'),
          labelTh: att.label?.th ?? null,
          labelEn: att.label?.en ?? null,
        })
      }
    }

    return {
      announcements: items.length,
      news: items.filter((a) => a.kind === 'news').length,
      permanent: items.filter((a) => a.kind === 'permanent').length,
      types: types.size,
      added: ids.filter((id) => !before.has(id)).length,
      removed: removed.map((r) => r.id),
    }
  },
})

/** Today in Bangkok minus `months`, as YYYY-MM-DD. */
export function newsSince(months: number, now = new Date()) {
  const bkk = new Date(now.getTime() + 7 * 3600_000)
  bkk.setUTCMonth(bkk.getUTCMonth() - months)
  return bkk.toISOString().slice(0, 10)
}

/** Images in a body that are stored on ERPNext (absolute or site-relative links). */
function erpImages(html: string | null): string[] {
  if (!html) return []
  const origin = new URL(env.erpUrl).origin
  const out: string[] = []
  for (const m of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    const url = resolveErp(m[1])
    if (url && new URL(url).origin === origin) out.push(url)
  }
  return out
}

function resolveErp(src: string): string | null {
  try {
    return new URL(src, `${env.erpUrl}/`).toString()
  } catch {
    return null
  }
}

/** Relink ERPNext images to /media, then sanitise. Images that couldn't be stored are dropped. */
function cleanBody(html: string, files: FileMap): string {
  const origin = new URL(env.erpUrl).origin
  const relinked = html.replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'][^>]*>)/gi, (whole, pre, src, post) => {
    const url = resolveErp(src)
    if (!url || new URL(url).origin !== origin) return whole
    const stored = files.get('img', url)
    return stored ? `${pre}${mediaPath(stored.hash, stored.mime)}${post}` : ''
  })
  return sanitizeHtml(relinked, {
    allowedTags: [
      ...['p', 'br', 'hr', 'h2', 'h3', 'h4', 'blockquote', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'a', 'img', 'figure', 'figcaption'],
      ...['table', 'thead', 'tbody', 'tr', 'th', 'td', 'caption', 'span', 'div'],
    ],
    allowedAttributes: { a: ['href', 'title', 'rel', 'target'], img: ['src', 'alt', 'width', 'height'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowProtocolRelative: false,
    transformTags: {
      a: (_tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, rel: 'noopener noreferrer', target: '_blank' } }),
      h1: 'h2',
    },
  }).trim()
}
