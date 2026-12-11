// Capture the latest posts of each Facebook page (FB_PAGES in .env) as mock fixtures.
//
//   node scripts/capture/facebook.ts
//
// Writes:
//   mock/fixtures/facebook/pages.json            [{ key, id }] in priority order (no tokens)
//   mock/fixtures/facebook/feed/<pageId>.json    the Graph feed response, full_picture rewritten to the mock CDN
//   mock/fixtures/facebook/cdn/<postId>.<ext>    the pictures
//
// One synthetic post is added: a separate re-upload of an existing picture on another page
// (no parent_id), so the image-hash de-duplication has a case to work on.

import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { FEED_FIELDS, GRAPH_VERSION, type GraphPost, graphError, graphFeed, postIdPart } from '../../src/worker/contracts/facebook.ts'
import { facebookPagesFromEnv } from '../../src/worker/sources/facebook-pages.ts'
import { BASE, FIXTURES, MAX_WIDTH, download, extFromMime, loadDotEnv, redact, shrinkImage, writeBytes, writeJson } from './lib.ts'

const LIMIT = 25
const DIR = join(FIXTURES, 'facebook')

loadDotEnv()
const pages = facebookPagesFromEnv()

rmSync(join(DIR, 'feed'), { recursive: true, force: true })
rmSync(join(DIR, 'cdn'), { recursive: true, force: true })

const feeds = new Map<string, GraphPost[]>()
for (const page of pages) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${page.id}/feed`)
  url.searchParams.set('fields', FEED_FIELDS)
  url.searchParams.set('limit', String(LIMIT))
  url.searchParams.set('access_token', page.token)

  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  const body = await res.json()
  const err = graphError.safeParse(body)
  if (err.success) throw new Error(`${page.key}: Graph error ${err.data.error.code}: ${redact(err.data.error.message)}`)
  const feed = graphFeed.parse(body)

  const posts: GraphPost[] = []
  for (const post of feed.data) {
    if (post.full_picture) {
      try {
        const { data, mime } = await download(post.full_picture)
        const file = `${postIdPart(post.id)}.${extFromMime(mime)}`
        writeBytes(join(DIR, 'cdn', file), await shrinkImage(data, mime, MAX_WIDTH.facebook))
        post.full_picture = `${BASE}/cdn/${file}`
      } catch (error) {
        console.warn(`  ${page.key} ${post.id}: picture not downloaded (${redact((error as Error).message)})`)
        delete post.full_picture
      }
    }
    posts.push(post)
  }
  feeds.set(page.id, posts)
  console.log(`${page.key}: ${posts.length} posts, ${posts.filter((p) => p.full_picture).length} pictures`)
}

// Synthetic re-upload: the newest picture post of the top-priority page, posted again
// separately (new id, no parent_id) on the lowest-priority page a day later.
const top = pages[0]
const last = pages[pages.length - 1]
const original = feeds.get(top.id)!.find((p) => p.full_picture && !p.parent_id)
if (original && top.id !== last.id) {
  const postId = `9${postIdPart(original.id).slice(1)}`
  const copy = {
    ...structuredClone(original),
    _synthetic: `re-upload of ${original.id} (added by scripts/capture/facebook.ts)`,
    id: `${last.id}_${postId}`,
    created_time: new Date(Date.parse(original.created_time) + 24 * 3600_000).toISOString().replace('.000Z', '+0000'),
    permalink_url: `https://www.facebook.com/${last.id}/posts/${postId}`,
    status_type: 'added_photos',
    attachments: { data: [{ type: 'photo', media_type: 'photo', target: { id: `9${postId}` } }] },
  }
  delete (copy as Partial<GraphPost>).parent_id
  feeds.get(last.id)!.unshift(copy)
  console.log(`Added synthetic re-upload on ${last.key} of ${original.id}`)
}

for (const [pageId, posts] of feeds) writeJson(join(DIR, 'feed', `${pageId}.json`), { data: posts })
writeJson(
  join(DIR, 'pages.json'),
  pages.map(({ key, id }) => ({ key, id })),
)
console.log(`Done: ${readdirSync(join(DIR, 'cdn')).length} pictures.`)
