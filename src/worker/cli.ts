// pnpm sync <job | erp | facebook | mis | all>   run jobs now (one after another)
// pnpm sync --list                              list jobs
// pnpm sync --runs [n]                          latest runs
// pnpm sync --migrate                           only bring the database schema up to date
//
// Exit code: 0 when every job ended ok or partial, 1 otherwise.

import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { openDb } from '../db/open.ts'
import { env } from './env.ts'
import { jobs, selectJobs } from './jobs/index.ts'
import { migrateDb } from './migrate.ts'
import { markInterrupted, recentRuns, runJob } from './runner.ts'

const [arg, extra] = process.argv.slice(2)

if (!arg || arg === '--help' || arg === '-h') {
  console.log('usage: pnpm sync <job|erp|facebook|mis|all> | --list | --runs [n] | --migrate')
  process.exit(arg ? 0 : 1)
}
if (arg === '--list') {
  for (const j of jobs) console.log(`${j.name.padEnd(20)} ${j.schedule.padEnd(16)} ${j.description}`)
  process.exit(0)
}

const location = env.dbFile
mkdirSync(dirname(resolve(env.root, location.replace(/^file:/, ''))), { recursive: true })
const { db, client } = await openDb(location)
await migrateDb(db, client)
const interrupted = await markInterrupted(db)
if (interrupted) console.log(`marked ${interrupted} interrupted run(s) as failed`)

if (arg === '--migrate') {
  console.log('database is up to date')
} else if (arg === '--runs') {
  console.table(await recentRuns(db, Number(extra) || 20))
} else {
  const selected = selectJobs(arg)
  if (!selected.length) {
    console.error(`unknown job "${arg}". Jobs: ${jobs.map((j) => j.name).join(', ')}`)
    process.exitCode = 1
  }
  let ok = true
  for (const job of selected) {
    const result = await runJob(db, job, 'cli')
    const { failedItems, ...stats } = result.stats as Record<string, unknown>
    if (Object.keys(stats).length) console.log(`  ${JSON.stringify(stats)}`)
    // The runner already logged the first line of the error; show the details under it.
    const details = result.error?.split('\n').slice(1) ?? []
    if (details.length) console.log(`  ${details.join('\n  ')}`)
    if (result.status === 'failed' || result.status === 'skipped') ok = false
  }
  if (!ok) process.exitCode = 1
}
client.close()
