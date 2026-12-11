// Facebook pages from env. The order of FB_PAGES is the de-duplication priority (first wins).
//
//   FB_PAGES=IECMU,UG_TH,GRAD,MASTER_IM,LOGIST
//   FB_PAGE_IECMU_ID=...
//   FB_PAGE_IECMU_TOKEN=...

export interface FacebookPage {
  key: string
  id: string
  token: string
  priority: number // 0 = highest
}

export function facebookPagesFromEnv(env: NodeJS.ProcessEnv = process.env): FacebookPage[] {
  const list = env.FB_PAGES?.trim()
  if (!list) throw new Error('FB_PAGES is not set (comma-separated page keys, highest priority first).')

  const keys = list.split(',').map((k) => k.trim().toUpperCase())
  const problems: string[] = []
  const pages = keys.map((key, priority) => {
    if (!/^[A-Z0-9_]+$/.test(key)) problems.push(`invalid page key "${key}"`)
    const id = env[`FB_PAGE_${key}_ID`]?.trim() ?? ''
    const token = env[`FB_PAGE_${key}_TOKEN`]?.trim() ?? ''
    if (!/^\d+$/.test(id)) problems.push(`FB_PAGE_${key}_ID is missing or not numeric`)
    if (!token) problems.push(`FB_PAGE_${key}_TOKEN is missing`)
    return { key, id, token, priority }
  })
  if (new Set(keys).size !== keys.length) problems.push('FB_PAGES lists a key twice')
  if (problems.length) throw new Error(`Facebook page config: ${problems.join('; ')}`)
  return pages
}
