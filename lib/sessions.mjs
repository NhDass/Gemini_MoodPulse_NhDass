import { normalizeKnownSessions } from './mood.mjs'

const MAX_PREVIEW_LEN = 36

export function recordKnownSession(state, { conversationId = '', text = '', now = Date.now() } = {}) {
  const cid = String(conversationId || '').trim()
  if (!cid) return state
  const prev = state?.knownSessions?.[cid]
  const cleanPreview = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_PREVIEW_LEN)
  const preview = cleanPreview || (typeof prev?.preview === 'string' ? prev.preview : '')
  const nextKnown = normalizeKnownSessions({
    ...(state?.knownSessions || {}),
    [cid]: {
      id: cid,
      lastSeenAt: Number.isFinite(now) ? now : Date.now(),
      preview,
    },
  })
  return {
    ...state,
    knownSessions: nextKnown,
  }
}

export function mergeSessionsList({ liveSessions = [], state = null, config = null } = {}) {
  const liveMap = new Map()
  if (Array.isArray(liveSessions)) {
    for (const item of liveSessions) {
      if (!item || typeof item !== 'object') continue
      const id = String(item.id || '').trim()
      if (!id) continue
      const title = typeof item.title === 'string' ? item.title.trim() : ''
      const lastSeenAt = typeof item.lastSeenAt === 'number' && Number.isFinite(item.lastSeenAt) ? item.lastSeenAt : 0
      liveMap.set(id, { id, title, lastSeenAt })
    }
  }

  const knownMap = state?.knownSessions && typeof state.knownSessions === 'object' ? state.knownSessions : {}
  const digestMap = state?.lastTurnDigests && typeof state.lastTurnDigests === 'object' ? state.lastTurnDigests : {}
  const enabledList = Array.isArray(config?.behaviorSessions) ? config.behaviorSessions : []
  const enabledSet = new Set(enabledList.map((x) => String(x || '').trim()).filter(Boolean))
  const aliasMap = config?.sessionAliases && typeof config.sessionAliases === 'object' ? config.sessionAliases : {}
  const currentId = String(state?.lastActiveConversationId || '').trim()

  const idSet = new Set()
  for (const id of liveMap.keys()) idSet.add(id)
  for (const id of Object.keys(knownMap)) {
    const clean = String(id || '').trim()
    if (clean) idSet.add(clean)
  }
  for (const id of Object.keys(digestMap)) {
    const clean = String(id || '').trim()
    if (clean && clean !== '__global__') idSet.add(clean)
  }
  for (const id of enabledSet) idSet.add(id)
  for (const id of Object.keys(aliasMap)) {
    const clean = String(id || '').trim()
    if (clean) idSet.add(clean)
  }
  if (currentId) idSet.add(currentId)

  const merged = []
  for (const id of idSet) {
    const live = liveMap.get(id)
    const known = knownMap[id]
    const digest = digestMap[id]
    const title = live?.title || ''
    const alias = typeof aliasMap[id] === 'string' ? aliasMap[id].trim() : ''
    const preview = typeof known?.preview === 'string' ? known.preview.trim() : ''
    const lastSeenAt = Math.max(
      typeof known?.lastSeenAt === 'number' && Number.isFinite(known.lastSeenAt) ? known.lastSeenAt : 0,
      typeof digest?.at === 'number' && Number.isFinite(digest.at) ? digest.at : 0,
      live?.lastSeenAt || 0,
    )
    const shortId = id.length > 10 ? id.slice(0, 8) : id
    const displayTitle = alias || title || preview || shortId
    const enabled = enabledSet.has(id)
    const isCurrent = Boolean(currentId && id === currentId)
    const source = live ? 'live' : (known || digest ? 'known' : 'manual')
    merged.push({
      id,
      title,
      alias,
      displayTitle,
      preview,
      lastSeenAt,
      enabled,
      isCurrent,
      source,
    })
  }

  merged.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1
    if (b.lastSeenAt !== a.lastSeenAt) return b.lastSeenAt - a.lastSeenAt
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
    return a.id.localeCompare(b.id)
  })

  return merged
}

export async function fetchLiveAntigravitySessions({
  timeoutMs = 1200,
  env = process.env,
  fetchFn = globalThis.fetch,
} = {}) {
  try {
    const addr = String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim()
    const token = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim()
    if (!addr || !token || typeof fetchFn !== 'function') {
      return []
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), Math.max(100, timeoutMs)) : null
    try {
      const url = addr.startsWith('http://') || addr.startsWith('https://')
        ? `${addr.replace(/\/+$/, '')}/product.v1.ConversationService/ListConversations`
        : `http://${addr}/product.v1.ConversationService/ListConversations`
      const resp = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': token,
        },
        body: JSON.stringify({ pageSize: 30, includeArchived: false }),
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!resp || !resp.ok) return []
      const data = await resp.json()
      const rawList = Array.isArray(data?.conversations)
        ? data.conversations
        : (Array.isArray(data?.items) ? data.items : (Array.isArray(data?.results) ? data.results : []))
      const out = []
      const seen = new Set()
      for (const c of rawList) {
        if (!c || typeof c !== 'object') continue
        const id = String(c.id || c.conversationId || c.cascadeId || '').trim()
        if (!id || seen.has(id)) continue
        seen.add(id)
        const title = String(
          c.title ||
          c.annotations?.title ||
          c.metadata?.title ||
          c.state?.summary ||
          '',
        ).trim()
        const tsRaw = c.updatedAt || c.lastModifiedTime || c.createdAt || ''
        const tsParsed = typeof tsRaw === 'number' && Number.isFinite(tsRaw) ? tsRaw : Date.parse(String(tsRaw || ''))
        out.push({
          id,
          title,
          lastSeenAt: Number.isFinite(tsParsed) && tsParsed > 0 ? tsParsed : 0,
        })
      }
      return out
    } finally {
      if (timer) clearTimeout(timer)
    }
  } catch {
    return []
  }
}
