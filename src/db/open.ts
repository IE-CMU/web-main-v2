// Open the SQLite database. Used by the web (read-only) and the worker (the only writer).
// Relative imports only: the worker runs this file directly with Node (no path aliases).

import { type Client, createClient } from '@libsql/client'
import { type LibSQLDatabase, drizzle } from 'drizzle-orm/libsql'

export type Db = LibSQLDatabase

export interface OpenedDb {
  db: Db
  client: Client
}

/**
 * @param location a path ("./data/db.sqlite", as drizzle-kit wants it) or a file: URL
 * WAL lets the web read while the worker writes; busy_timeout waits for a lock instead of failing.
 */
export async function openDb(location: string, { readonly = false } = {}): Promise<OpenedDb> {
  if (/^[a-z]+:\/\//i.test(location)) throw new Error(`DB_FILE_NAME must be a local file, got "${location}"`)
  const url = location.startsWith('file:') ? location : `file:${location}`
  const client = createClient({ url })
  await client.execute('PRAGMA busy_timeout = 5000')
  if (!readonly) {
    await client.execute('PRAGMA journal_mode = WAL')
    await client.execute('PRAGMA synchronous = NORMAL')
  }
  await client.execute(`PRAGMA query_only = ${readonly ? 'ON' : 'OFF'}`)
  return { db: drizzle({ client }), client }
}
