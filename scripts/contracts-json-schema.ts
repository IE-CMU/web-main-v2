// Export the ERPNext contract (src/worker/contracts/erp.ts) as JSON Schema, so the Frappe app
// can test its responses against exactly what the website accepts.
//
//   node scripts/contracts-json-schema.ts   → _note/erpnext_api.schema.json
//
// Cross-field rules (e.g. "permanent items do not expire", admin position keys) are zod
// refinements and do not appear in JSON Schema; _note/erpnext_api.md describes them.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ERP_RESOURCES, erpResponses } from '../src/worker/contracts/erp.ts'
import { ROOT } from './capture/lib.ts'

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'IE website ← ERPNext API v1 (generated from src/worker/contracts/erp.ts)',
  description: 'One schema per resource: the full HTTP body, i.e. Frappe\'s { "message": { version, generated_at, data } }.',
  $defs: Object.fromEntries(
    ERP_RESOURCES.map((r) => [r, z.toJSONSchema(erpResponses[r], { io: 'input', unrepresentable: 'any' })]),
  ),
}

const out = join(ROOT, '_note', 'erpnext_api.schema.json')
writeFileSync(out, JSON.stringify(schema, null, 2) + '\n')
console.log(`wrote ${out}`)
