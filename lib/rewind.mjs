import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const PLUGIN_ROOT = path.resolve(__dirname, '..')
export const DEFAULT_REWIND_PATH = path.join(PLUGIN_ROOT, '.rewind-snapshots.json')

export const MAX_REWIND_CONVERSATIONS = 8
export const MAX_SNAPSHOTS_PER_CONV = 8
const MAX_WISHES = 40

export function resolveRewindPath(customPath, statePath) {
  if (customPath) return customPath
  if (process.env.MOOD_PULSE_REWIND_PATH) return process.env.MOOD_PULSE_REWIND_PATH
  const refState = statePath || process.env.MOOD_PULSE_STATE_PATH
  if (refState) {
    return path.join(path.dirname(refState), '.rewind-snapshots.json')
  }
  return DEFAULT_REWIND_PATH
}

function deepClone(val) {
  if (val === null || val === undefined) return val
  return JSON.parse(JSON.stringify(val))
}

function loadStore(rewindPath) {
  try {
    if (!rewindPath || !fs.existsSync(rewindPath)) {
      return { version: 1, conversations: {} }
    }
    const raw = JSON.parse(fs.readFileSync(rewindPath, 'utf8'))
    if (!raw || typeof raw !== 'object' || typeof raw.conversations !== 'object' || raw.conversations === null) {
      return { version: 1, conversations: {} }
    }
    return { version: 1, conversations: raw.conversations }
  } catch {
    return { version: 1, conversations: {} }
  }
}

function saveStore(store, rewindPath) {
  const convEntries = Object.entries(store.conversations || {})
    .filter(([, v]) => v && typeof v === 'object' && Array.isArray(v.snapshots) && v.snapshots.length > 0)
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
    .slice(0, MAX_REWIND_CONVERSATIONS)
  const out = {
    version: 1,
    conversations: Object.fromEntries(convEntries),
  }
  fs.mkdirSync(path.dirname(rewindPath), { recursive: true })
  const tmpPath = `${rewindPath}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 8)}`
  fs.writeFileSync(tmpPath, JSON.stringify(out, null, 2) + '\n', 'utf8')
  fs.renameSync(tmpPath, rewindPath)
  return out
}

function buildSnapshot(state, { conversationId, stepIndex, turnKey, capturedAt }) {
  return {
    stepIndex,
    turnKey,
    capturedAt,
    updatedAt: typeof state?.updatedAt === 'number' && Number.isFinite(state.updatedAt) ? state.updatedAt : capturedAt,
    lastActiveConversationId: state?.lastActiveConversationId || '',
    values: deepClone(state?.values || {}),
    baselines: deepClone(state?.baselines || {}),
    body: deepClone(state?.body || {}),
    lastTier: state?.lastTier || 'calm',
    turnsSinceInject: state?.turnsSinceInject || 0,
    lastInjectedAt: state?.lastInjectedAt || 0,
    lastInjectedTier: state?.lastInjectedTier || '',
    lastInjectedLine: state?.lastInjectedLine || '',
    recentInjectedLines: deepClone(Array.isArray(state?.recentInjectedLines) ? state.recentInjectedLines : []),
    injectCount: state?.injectCount || 0,
    lastWishInjectedAt: state?.lastWishInjectedAt || 0,
    turnsSinceWishInject: state?.turnsSinceWishInject || 0,
    lastWishInjectedId: state?.lastWishInjectedId || '',
    wishInjectCount: state?.wishInjectCount || 0,
    lastUserAt: state?.lastUserAt ?? null,
    lastUserDigest: state?.lastUserDigest || '',
    waitingAccruedMs: state?.waitingAccruedMs || 0,
    lastTurnDigest: state?.lastTurnDigests?.[conversationId] ? deepClone(state.lastTurnDigests[conversationId]) : null,
    noteWatermark: state?.noteWatermarks?.[conversationId] ?? null,
    pinWatermark: state?.pinRehydrateWatermarks?.[conversationId]
      ? deepClone(state.pinRehydrateWatermarks[conversationId])
      : null,
    contextGuardWatermark: state?.contextGuardWatermarks?.[conversationId]
      ? deepClone(state.contextGuardWatermarks[conversationId])
      : null,
    wishes: deepClone(Array.isArray(state?.wishes) ? state.wishes : []),
  }
}

export function reconcileRewind(
  state,
  {
    conversationId = '',
    latestUserStep = null,
    now = Date.now(),
    rewindPath,
    statePath,
  } = {},
) {
  void now
  const cid = String(conversationId || '').trim()
  if (
    !cid ||
    !latestUserStep ||
    typeof latestUserStep.stepIndex !== 'number' ||
    !Number.isFinite(latestUserStep.stepIndex) ||
    !latestUserStep.turnKey
  ) {
    return { state, rewound: false, sameTurnKey: false, freshStep: false, rewoundFromCapturedAt: null }
  }

  const targetPath = resolveRewindPath(rewindPath, statePath)
  const store = loadStore(targetPath)
  const convEntry = store.conversations[cid]
  const snaps = Array.isArray(convEntry?.snapshots) ? convEntry.snapshots : []

  if (snaps.length === 0) {
    return { state, rewound: false, sameTurnKey: false, freshStep: true, rewoundFromCapturedAt: null }
  }

  const lastSnap = snaps[snaps.length - 1]
  if (lastSnap.turnKey === latestUserStep.turnKey) {
    return { state, rewound: false, sameTurnKey: true, freshStep: false, rewoundFromCapturedAt: null }
  }

  if (latestUserStep.stepIndex > lastSnap.stepIndex) {
    return { state, rewound: false, sameTurnKey: false, freshStep: true, rewoundFromCapturedAt: null }
  }

  // REWIND DETECTED: latestUserStep.stepIndex <= lastSnap.stepIndex && turnKey !== lastSnap.turnKey
  const earliestKept = snaps[0]
  if (latestUserStep.stepIndex < earliestKept.stepIndex) {
    delete store.conversations[cid]
    saveStore(store, targetPath)

    const nextDigests = { ...(state.lastTurnDigests || {}) }
    delete nextDigests[cid]

    const nextPinWms = { ...(state.pinRehydrateWatermarks || {}) }
    const curPinWm = nextPinWms[cid]
    if (curPinWm && typeof curPinWm.injectedAtStep === 'number' && curPinWm.injectedAtStep >= latestUserStep.stepIndex) {
      delete nextPinWms[cid]
    }

    const nextCtxWms = { ...(state.contextGuardWatermarks || {}) }
    const curCtxWm = nextCtxWms[cid]
    if (curCtxWm && typeof curCtxWm.injectedAtStep === 'number' && curCtxWm.injectedAtStep >= latestUserStep.stepIndex) {
      delete nextCtxWms[cid]
    }

    return {
      state: {
        ...state,
        lastTurnDigests: nextDigests,
        pinRehydrateWatermarks: nextPinWms,
        contextGuardWatermarks: nextCtxWms,
      },
      rewound: true,
      sameTurnKey: false,
      freshStep: true,
      rewoundFromCapturedAt: earliestKept?.capturedAt ?? null,
    }
  }

  const anchorSnap = snaps.find((s) => s.stepIndex >= latestUserStep.stepIndex) || null
  const remaining = snaps.filter((s) => s.stepIndex < latestUserStep.stepIndex)
  if (remaining.length > 0) {
    store.conversations[cid] = {
      updatedAt: remaining[remaining.length - 1].capturedAt || Date.now(),
      snapshots: remaining,
    }
  } else {
    delete store.conversations[cid]
  }
  saveStore(store, targetPath)

  if (!anchorSnap) {
    return { state, rewound: true, sameTurnKey: false, freshStep: true, rewoundFromCapturedAt: null }
  }

  const noOtherWindowMutated = !state.lastActiveConversationId || state.lastActiveConversationId === cid
  let nextState = { ...state }

  if (noOtherWindowMutated) {
    nextState = {
      ...nextState,
      ...(typeof anchorSnap.updatedAt === 'number' && Number.isFinite(anchorSnap.updatedAt)
        ? { updatedAt: anchorSnap.updatedAt }
        : {}),
      values: deepClone(anchorSnap.values),
      baselines: deepClone(anchorSnap.baselines),
      body: deepClone(anchorSnap.body),
      lastTier: anchorSnap.lastTier,
      turnsSinceInject: anchorSnap.turnsSinceInject,
      lastInjectedAt: anchorSnap.lastInjectedAt,
      lastInjectedTier: anchorSnap.lastInjectedTier,
      lastInjectedLine: anchorSnap.lastInjectedLine,
      recentInjectedLines: deepClone(anchorSnap.recentInjectedLines),
      injectCount: anchorSnap.injectCount,
      lastWishInjectedAt: anchorSnap.lastWishInjectedAt ?? 0,
      turnsSinceWishInject: anchorSnap.turnsSinceWishInject ?? 0,
      lastWishInjectedId: anchorSnap.lastWishInjectedId ?? '',
      wishInjectCount: anchorSnap.wishInjectCount ?? 0,
      lastUserAt: anchorSnap.lastUserAt,
      lastUserDigest: anchorSnap.lastUserDigest,
      waitingAccruedMs: anchorSnap.waitingAccruedMs,
    }
  }

  // Roll back this conversation's post-anchor notes while keeping other conversations' notes intact
  const prevNotes = Array.isArray(state.notes) ? state.notes : []
  const filteredNotes = prevNotes.filter((n) => {
    if (!n || typeof n !== 'object') return false
    const noteTs = Date.parse(n.at)
    if (!Number.isFinite(noteTs) || noteTs < anchorSnap.capturedAt) return true
    if (n.cid && n.cid !== cid) return true
    if (n.cid === cid) return false
    return !noOtherWindowMutated
  })

  // Restore pre-snapshot wishes + preserve wishes created after anchorSnap.capturedAt by other conversations
  const baseWishes = deepClone(Array.isArray(anchorSnap.wishes) ? anchorSnap.wishes : [])
  const baseWishIds = new Set(baseWishes.map((w) => w?.id).filter(Boolean))
  const otherNewWishes = (Array.isArray(state.wishes) ? state.wishes : []).filter((w) => {
    if (!w || typeof w !== 'object' || baseWishIds.has(w.id)) return false
    if (!w.cid || w.cid === cid) return false
    const ts = Date.parse(w.createdAt)
    return Number.isFinite(ts) && ts >= anchorSnap.capturedAt
  })
  const mergedWishes = [...baseWishes, ...otherNewWishes].slice(-MAX_WISHES)

  const nextDigests = { ...(state.lastTurnDigests || {}) }
  if (anchorSnap.lastTurnDigest) nextDigests[cid] = deepClone(anchorSnap.lastTurnDigest)
  else delete nextDigests[cid]

  const nextNoteWms = { ...(state.noteWatermarks || {}) }
  if (anchorSnap.noteWatermark) nextNoteWms[cid] = anchorSnap.noteWatermark
  else delete nextNoteWms[cid]

  const nextPinWms = { ...(state.pinRehydrateWatermarks || {}) }
  const curPinWm = nextPinWms[cid]
  const shouldRestorePinWm = Boolean(
    curPinWm &&
      ((typeof curPinWm.injectedAtStep === 'number' && curPinWm.injectedAtStep >= latestUserStep.stepIndex) ||
        (typeof curPinWm.updatedAt === 'number' && curPinWm.updatedAt >= anchorSnap.capturedAt)),
  )
  if (shouldRestorePinWm) {
    if (anchorSnap.pinWatermark) nextPinWms[cid] = deepClone(anchorSnap.pinWatermark)
    else delete nextPinWms[cid]
  }

  const nextCtxWms = { ...(state.contextGuardWatermarks || {}) }
  const curCtxWm = nextCtxWms[cid]
  const shouldRestoreCtxWm = Boolean(
    curCtxWm &&
      ((typeof curCtxWm.injectedAtStep === 'number' && curCtxWm.injectedAtStep >= latestUserStep.stepIndex) ||
        (typeof curCtxWm.updatedAt === 'number' && curCtxWm.updatedAt >= anchorSnap.capturedAt)),
  )
  if (shouldRestoreCtxWm) {
    if (anchorSnap.contextGuardWatermark) nextCtxWms[cid] = deepClone(anchorSnap.contextGuardWatermark)
    else delete nextCtxWms[cid]
  }

  nextState = {
    ...nextState,
    notes: filteredNotes,
    wishes: mergedWishes,
    lastTurnDigests: nextDigests,
    noteWatermarks: nextNoteWms,
    pinRehydrateWatermarks: nextPinWms,
    contextGuardWatermarks: nextCtxWms,
  }

  return {
    state: nextState,
    rewound: true,
    sameTurnKey: false,
    freshStep: true,
    rewoundFromCapturedAt: anchorSnap.capturedAt,
  }
}

export function recordPreTurnSnapshot(
  state,
  {
    conversationId = '',
    latestUserStep = null,
    now = Date.now(),
    rewindPath,
    statePath,
  } = {},
) {
  const cid = String(conversationId || '').trim()
  if (
    !cid ||
    !latestUserStep ||
    typeof latestUserStep.stepIndex !== 'number' ||
    !Number.isFinite(latestUserStep.stepIndex) ||
    !latestUserStep.turnKey
  ) {
    return null
  }

  const targetPath = resolveRewindPath(rewindPath, statePath)
  const store = loadStore(targetPath)
  const prevSnaps = Array.isArray(store.conversations[cid]?.snapshots)
    ? store.conversations[cid].snapshots
    : []

  const filtered = prevSnaps.filter((s) => s && typeof s.stepIndex === 'number' && s.stepIndex < latestUserStep.stepIndex)
  const snap = buildSnapshot(state, {
    conversationId: cid,
    stepIndex: latestUserStep.stepIndex,
    turnKey: latestUserStep.turnKey,
    capturedAt: now,
  })
  filtered.push(snap)
  const trimmed = filtered.slice(-MAX_SNAPSHOTS_PER_CONV)

  store.conversations[cid] = {
    updatedAt: now,
    snapshots: trimmed,
  }
  saveStore(store, targetPath)
  return snap
}
