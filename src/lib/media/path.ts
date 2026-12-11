// URL of a stored file, served by the /media route. Content-addressed, so it can be cached forever.

const EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
}

export const mediaPath = (hash: string, mime: string) => `/media/${hash}.${EXT[mime] ?? 'bin'}`

/** The hashes referenced by /media links in a piece of HTML. */
export const mediaHashesIn = (html: string) => [...html.matchAll(/\/media\/([0-9a-f]{64})\./g)].map((m) => m[1])
