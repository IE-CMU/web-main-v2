// Facebook Graph API (v25.0) contract: the parts of the page feed the website uses.

import { z } from 'zod'

export const GRAPH_VERSION = 'v25.0'

export const FEED_FIELDS =
  'id,created_time,message,permalink_url,full_picture,status_type,parent_id,attachments{type,media_type,target,url}'

/** Graph timestamps look like 2026-12-08T07:04:12+0000 (no colon in the offset). */
const graphTime = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'expected a Graph timestamp')

/** Graph ids look like <pageId>_<postId>. */
export const postIdPart = (id: string) => id.slice(id.indexOf('_') + 1)

const attachment = z.object({
  type: z.string().optional(),
  media_type: z.string().optional(),
  target: z.object({ id: z.string().optional(), url: z.string().optional() }).optional(),
  url: z.string().optional(),
})

export const graphPost = z.object({
  id: z.string().regex(/^\d+_\d+$/),
  created_time: graphTime,
  message: z.string().optional(),
  permalink_url: z.url(),
  full_picture: z.url().optional(),
  status_type: z.string().optional(),
  parent_id: z
    .string()
    .regex(/^\d+_\d+$/)
    .optional(),
  attachments: z.object({ data: z.array(attachment) }).optional(),
})
export type GraphPost = z.infer<typeof graphPost>

export const graphFeed = z.object({
  data: z.array(graphPost),
  paging: z.unknown().optional(),
})

export const graphError = z.object({
  error: z.object({
    message: z.string(),
    type: z.string().optional(),
    code: z.number().optional(),
    error_subcode: z.number().optional(),
  }),
})

/** Code 190: the access token is invalid or expired. */
export const TOKEN_ERROR_CODE = 190

/** GET /debug_token?input_token=... */
export const debugToken = z.object({
  data: z.object({
    is_valid: z.boolean(),
    expires_at: z.number().int().optional(), // unix seconds; 0 = never
    data_access_expires_at: z.number().int().optional(),
  }),
})

/**
 * Stable key for a post's picture. The full_picture URL changes on every request,
 * so it can't tell whether the image changed: use the attachment target id, else the URL path.
 */
export function imageKey(post: GraphPost): string | null {
  if (!post.full_picture) return null
  const targetId = post.attachments?.data?.[0]?.target?.id
  if (targetId) return targetId
  try {
    return new URL(post.full_picture).pathname
  } catch {
    return null
  }
}

/** De-duplication root: the post-id part of parent_id (for shares), else of the post's own id. */
export const shareRoot = (post: GraphPost) => postIdPart(post.parent_id ?? post.id)
