// facebook.feed: latest posts of every page in FB_PAGES, pictures stored, duplicates grouped.
// Ported from ie-network-2027 (src/lib/facebook/sync.ts) and extended to several pages.
//
// De-duplication (_note/migration_plan.md §5.2):
//   - same share root: the post-id part of parent_id ?? id
//   - or same picture (dHash within HAMMING_MAX) posted within SAME_PICTURE_DAYS
//   The post shown for a group is the one from the highest-priority page (order of FB_PAGES),
//   then the earliest. canonical_id is recomputed over all stored posts on every run.

import { and, eq, gte, inArray, lt, notInArray } from 'drizzle-orm'
import { facebookPost, file } from '../../db/schema.ts'
import {
  FEED_FIELDS,
  GRAPH_VERSION,
  type GraphPost,
  TOKEN_ERROR_CODE,
  graphError,
  graphFeed,
  imageKey,
  shareRoot,
} from '../contracts/facebook.ts'
import { env } from '../env.ts'
import { fetchJson } from '../fetch.ts'
import { hamming } from '../files.ts'
import { type FacebookPage, facebookPagesFromEnv } from '../sources/facebook-pages.ts'
import { type FileRequest, type Tx, defineJob } from '../types.ts'
import { UpstreamError, nowUtc, toUtc } from '../util.ts'

const PICTURE_WIDTH = 1200
const HAMMING_MAX = 6
const SAME_PICTURE_DAYS = 14

interface PageResult {
  key: string
  ok: boolean
  body?: unknown
  error?: string
}
interface Parsed {
  pages: FacebookPage[]
  refreshed: { page: FacebookPage; posts: GraphPost[] }[] // pages whose feed came back non-empty and valid
}

export default defineJob<PageResult[], Parsed>({
  name: 'facebook.feed',
  description: 'Latest posts of the Facebook pages, with pictures; duplicates grouped',
  schedule: '*/30 * * * *',

  async fetch(ctx) {
    const pages = facebookPagesFromEnv()
    const results: PageResult[] = []
    const tokenErrors: string[] = []
    for (const page of pages) {
      const url = new URL(`${env.fbGraphUrl}/${GRAPH_VERSION}/${page.id}/feed`)
      url.searchParams.set('fields', FEED_FIELDS)
      url.searchParams.set('limit', String(env.fbPostLimit))
      url.searchParams.set('access_token', page.token) // the URL is never logged unredacted
      try {
        results.push({ key: page.key, ok: true, body: await fetchJson(url.toString(), { timeoutMs: 20_000, retries: 2, signal: ctx.signal }) })
      } catch (error) {
        const message = describeGraphError(error)
        if (message.code === TOKEN_ERROR_CODE) tokenErrors.push(page.key)
        results.push({ key: page.key, ok: false, error: message.text })
        ctx.itemFailed(`page ${page.key}`, message.text)
      }
    }
    if (results.every((r) => !r.ok)) {
      throw new Error(
        tokenErrors.length
          ? `Facebook access token invalid or expired (code 190) for ${tokenErrors.join(', ')}. Generate new page tokens and update FB_PAGE_<KEY>_TOKEN in .env.`
          : `Facebook Graph API failed for every page: ${results[0]?.error}`,
      )
    }
    return results
  },

  parse(results, ctx) {
    const pages = facebookPagesFromEnv()
    const refreshed: Parsed['refreshed'] = []
    const problems: string[] = []
    for (const r of results.filter((r) => r.ok)) {
      const page = pages.find((p) => p.key === r.key)!
      const feed = graphFeed.safeParse(r.body)
      if (!feed.success) {
        const issue = feed.error.issues[0]
        const reason = `feed does not match the contract: ${issue?.path.join('.')} ${issue?.message}`
        ctx.itemFailed(`page ${r.key}`, reason)
        problems.push(`${r.key}: ${reason}`)
        continue
      }
      // An empty feed is far more likely an API hiccup than a page without posts: keep its cache.
      if (feed.data.data.length === 0) {
        ctx.itemFailed(`page ${r.key}`, 'empty feed; kept the stored posts')
        continue
      }
      refreshed.push({ page, posts: feed.data.data })
    }
    // Every page failed the contract: that is a contract problem, not an empty upstream.
    if (!refreshed.length && problems.length) throw new Error(`no usable feed from any page\n${problems.join('\n')}`)
    return { pages, refreshed }
  },

  isEmpty: (p) => p.refreshed.length === 0,

  files(p) {
    const out: FileRequest[] = []
    for (const { posts } of p.refreshed)
      for (const post of posts) {
        const key = imageKey(post)
        if (post.full_picture && key)
          out.push({ url: post.full_picture, kind: 'fb', sourceKey: key, maxWidth: PICTURE_WIDTH, phash: true, optional: true, itemId: post.id })
      }
    return out
  },

  async write(p, tx, { files }) {
    const fetchedAt = nowUtc()
    let added = 0
    let removed = 0

    for (const { page, posts } of p.refreshed) {
      const existing = new Map(
        (await tx.select({ id: facebookPost.id, imageHash: facebookPost.imageHash }).from(facebookPost).where(eq(facebookPost.pageKey, page.key))).map((r) => [
          r.id,
          r,
        ]),
      )
      for (const post of posts) {
        const before = existing.get(post.id)
        // A picture that failed to download keeps the stored one; the next run tries again.
        const imageHash = post.full_picture ? (files.get('fb', post.full_picture)?.hash ?? before?.imageHash ?? null) : null
        const row = {
          id: post.id,
          pageKey: page.key,
          createdTime: toUtc(post.created_time),
          message: post.message?.trim() || null,
          permalinkUrl: post.permalink_url,
          statusType: post.status_type ?? null,
          rootId: shareRoot(post),
          imageKey: imageKey(post),
          imageHash,
          canonicalId: post.id, // recomputed below
          fetchedAt,
        }
        await tx.insert(facebookPost).values(row).onConflictDoUpdate({ target: facebookPost.id, set: { ...row, canonicalId: undefined } })
        if (!before) added++
      }
      // Posts inside the fetched window that are no longer in the feed were deleted on Facebook.
      const oldest = posts.map((x) => toUtc(x.created_time)).sort()[0]
      const ids = posts.map((x) => x.id)
      const gone = await tx
        .delete(facebookPost)
        .where(and(eq(facebookPost.pageKey, page.key), gte(facebookPost.createdTime, oldest), notInArray(facebookPost.id, ids)))
        .returning({ id: facebookPost.id })
      removed += gone.length
      removed += await keepLatest(tx, page.key, env.fbRetentionPerPage)
    }

    // Pages no longer configured: drop their posts.
    const keys = p.pages.map((x) => x.key)
    removed += (await tx.delete(facebookPost).where(notInArray(facebookPost.pageKey, keys)).returning({ id: facebookPost.id })).length

    const groups = await recomputeCanonical(tx, p.pages)
    return {
      pagesRefreshed: p.refreshed.map((r) => r.page.key),
      postsFetched: p.refreshed.reduce((n, r) => n + r.posts.length, 0),
      added,
      removed,
      duplicateGroups: groups.groups,
      hiddenDuplicates: groups.hidden,
    }
  },
})

async function keepLatest(tx: Tx, pageKey: string, keep: number) {
  const cutoff = await tx
    .select({ createdTime: facebookPost.createdTime })
    .from(facebookPost)
    .where(eq(facebookPost.pageKey, pageKey))
    .orderBy(facebookPost.createdTime)
    .limit(1)
    .offset(Math.max(0, (await tx.$count(facebookPost, eq(facebookPost.pageKey, pageKey))) - keep))
  if (!cutoff[0]) return 0
  const gone = await tx
    .delete(facebookPost)
    .where(and(eq(facebookPost.pageKey, pageKey), lt(facebookPost.createdTime, cutoff[0].createdTime)))
    .returning({ id: facebookPost.id })
  return gone.length
}

/** Group duplicates over all stored posts and point every post at its group's shown post. */
async function recomputeCanonical(tx: Tx, pages: FacebookPage[]) {
  const priority = new Map(pages.map((p) => [p.key, p.priority]))
  const posts = await tx
    .select({ id: facebookPost.id, pageKey: facebookPost.pageKey, createdTime: facebookPost.createdTime, rootId: facebookPost.rootId, imageHash: facebookPost.imageHash })
    .from(facebookPost)
  const hashes = [...new Set(posts.map((p) => p.imageHash).filter((h): h is string => !!h))]
  const phash = new Map<string, string>()
  for (let i = 0; i < hashes.length; i += 500)
    for (const r of await tx.select({ hash: file.hash, phash: file.phash }).from(file).where(inArray(file.hash, hashes.slice(i, i + 500))))
      if (r.phash) phash.set(r.hash, r.phash)

  // Union-find over posts.
  const parent = posts.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const union = (a: number, b: number) => {
    parent[find(a)] = find(b)
  }
  const byRoot = new Map<string, number>()
  posts.forEach((p, i) => {
    const j = byRoot.get(p.rootId)
    if (j == null) byRoot.set(p.rootId, i)
    else union(i, j)
  })
  // Same picture (identical bytes, or perceptual hashes close enough) on two pages, close in time.
  const window = SAME_PICTURE_DAYS * 86_400_000
  for (let i = 0; i < posts.length; i++) {
    const hi = posts[i].imageHash
    if (!hi) continue
    for (let j = i + 1; j < posts.length; j++) {
      const hj = posts[j].imageHash
      if (!hj || posts[i].pageKey === posts[j].pageKey) continue
      if (Math.abs(Date.parse(posts[i].createdTime) - Date.parse(posts[j].createdTime)) > window) continue
      const a = phash.get(hi)
      const b = phash.get(hj)
      if (hi === hj || (a && b && hamming(a, b) <= HAMMING_MAX)) union(i, j)
    }
  }

  const best = new Map<number, number>()
  posts.forEach((p, i) => {
    const g = find(i)
    const cur = best.get(g)
    const rank = (k: number) => [priority.get(posts[k].pageKey) ?? 99, posts[k].createdTime] as const
    if (cur == null) return best.set(g, i)
    const [pa, ta] = rank(i)
    const [pb, tb] = rank(cur)
    if (pa < pb || (pa === pb && ta < tb)) best.set(g, i)
  })

  let hidden = 0
  const sizes = new Map<number, number>()
  for (let i = 0; i < posts.length; i++) {
    const g = find(i)
    sizes.set(g, (sizes.get(g) ?? 0) + 1)
    const canonical = posts[best.get(g)!].id
    if (canonical !== posts[i].id) hidden++
    await tx.update(facebookPost).set({ canonicalId: canonical }).where(eq(facebookPost.id, posts[i].id))
  }
  return { groups: [...sizes.values()].filter((n) => n > 1).length, hidden }
}

function describeGraphError(error: unknown): { code: number | null; text: string } {
  if (error instanceof UpstreamError && error.body) {
    try {
      const parsed = graphError.safeParse(JSON.parse(error.body))
      if (parsed.success) return { code: parsed.data.error.code ?? null, text: `Graph error ${parsed.data.error.code}: ${parsed.data.error.message}` }
    } catch {
      // not JSON
    }
  }
  return { code: null, text: (error as Error).message }
}
