// ERPNext client: GET one resource of the website API (_note/erpnext_api.md).

import { type ErpResource, erpMethodPath } from '../contracts/erp.ts'
import { env } from '../env.ts'
import { fetchJson } from '../fetch.ts'

export function erpGet(resource: ErpResource, signal: AbortSignal, query: Record<string, string> = {}) {
  const url = new URL(env.erpUrl + erpMethodPath(resource))
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
  return fetchJson(url.toString(), { headers: erpHeaders(), timeoutMs: 30_000, retries: 2, signal })
}

/** ERPNext files (private CVs included) are downloaded with the same token. */
export const erpHeaders = () => ({ authorization: env.erpAuth, accept: 'application/json' })
