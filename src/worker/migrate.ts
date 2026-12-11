// Bring the database up to date: incremental auto-vacuum, then the Drizzle migrations.
// The worker is the only process that migrates (the web opens the DB read-only).

import { join } from 'node:path'
import type { Client } from '@libsql/client'
import { migrate } from 'drizzle-orm/libsql/migrator'
import type { Db } from '../db/open.ts'

const MIGRATIONS = join(import.meta.dirname, '..', 'db', 'migration')

export async function migrateDb(db: Db, client: Client) {
  // auto_vacuum only takes effect on an empty database or after a VACUUM. Set it once, so space
  // freed by deleted files can be reclaimed with PRAGMA incremental_vacuum (job media.gc).
  const mode = Number((await client.execute('PRAGMA auto_vacuum')).rows[0]?.[0] ?? 0)
  if (mode !== 2) {
    await client.execute('PRAGMA auto_vacuum = INCREMENTAL')
    await client.execute('VACUUM')
  }
  const result = await migrate(db, { migrationsFolder: MIGRATIONS })
  if (result && typeof result === 'object' && 'exitCode' in result) throw new Error(`migration failed: ${JSON.stringify(result)}`)
}
