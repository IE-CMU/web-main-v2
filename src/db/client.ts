// The web's database handle: read-only. Only the worker writes (src/worker).

import { DB_FILE_NAME } from '@lib/env'
import { openDb } from './open.ts'

const { db } = await openDb(DB_FILE_NAME, { readonly: true })

export { db }
