import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const PLUGIN_ROOT = path.resolve(__dirname, '..')
export const DEFAULT_PINS_PATH = path.join(PLUGIN_ROOT, 'pins.json')

export const VALID_PIN_CATEGORIES = ['invariant', 'architecture', 'preference', 'note']
const VALID_CATEGORY_SET = new Set(VALID_PIN_CATEGORIES)
const MAX_TITLE_LEN = 120
const MAX_CONTENT_LEN = 2000
const TAIL_READ_BYTES = 131072 // 128 KB tail-only scan
const NEW_SESSION_MAX_BYTES = 16384 // 16 KB threshold for brand-new session detection
const MAX_PIN_WATERMARKS = 32

export function resolvePinsPath(customPath) {
  return customPath || process.env.MOOD_PULSE_PINS_PATH || DEFAULT_PINS_PATH
}

export function resolveBrainDir(customDir) {
  return customDir || process.env.MOOD_PULSE_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'brain')
}

function normalizeCategory(cat) {
  return typeof cat === 'string' && VALID_CATEGORY_SET.has(cat) ? cat : 'invariant'
}

function normalizePin(raw, fallbackIso) {
  if (!raw || typeof raw !== 'object') return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, MAX_TITLE_LEN) : ''
  const content = typeof raw.content === 'string' ? raw.content.trim().slice(0, MAX_CONTENT_LEN) : ''
  if (!id || !title || !content) return null
  const createdAt = typeof raw.createdAt === 'string' && raw.createdAt.trim() ? raw.createdAt : fallbackIso
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? raw.updatedAt : createdAt
  return {
    id,
    category: normalizeCategory(raw.category),
    title,
    content,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    injectOnRehydrate: typeof raw.injectOnRehydrate === 'boolean' ? raw.injectOnRehydrate : true,
    createdAt,
    updatedAt,
  }
}

export function normalizePinRehydrateWatermarks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries = Object.entries(raw)
    .filter(
      ([k, v]) =>
        typeof k === 'string' &&
        k.trim() &&
        v &&
        typeof v === 'object' &&
        typeof v.cpKey === 'string' &&
        typeof v.updatedAt === 'number' &&
        Number.isFinite(v.updatedAt),
    )
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_PIN_WATERMARKS)
    .map(([k, v]) => {
      const entry = { cpKey: v.cpKey, updatedAt: v.updatedAt }
      if (typeof v.injectedAtStep === 'number' && Number.isInteger(v.injectedAtStep) && v.injectedAtStep >= 0) {
        entry.injectedAtStep = v.injectedAtStep
      }
      return [k, entry]
    })
  return Object.fromEntries(entries)
}

export function loadPins(pinsPath = resolvePinsPath()) {
  const fallbackIso = new Date().toISOString()
  try {
    if (!fs.existsSync(pinsPath)) {
      return { version: 1, updatedAt: null, pins: [] }
    }
    const raw = JSON.parse(fs.readFileSync(pinsPath, 'utf8'))
    const seen = new Set()
    const pins = []
    if (Array.isArray(raw?.pins)) {
      for (const item of raw.pins) {
        const norm = normalizePin(item, fallbackIso)
        if (norm && !seen.has(norm.id)) {
          seen.add(norm.id)
          pins.push(norm)
        }
      }
    }
    return {
      version: 1,
      updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
      pins,
    }
  } catch {
    return { version: 1, updatedAt: null, pins: [] }
  }
}

export function savePins(doc, pinsPath = resolvePinsPath()) {
  const nowIso = new Date().toISOString()
  const out = {
    version: 1,
    updatedAt: typeof doc?.updatedAt === 'string' && doc.updatedAt ? doc.updatedAt : nowIso,
    pins: Array.isArray(doc?.pins) ? doc.pins : [],
  }
  fs.mkdirSync(path.dirname(pinsPath), { recursive: true })
  const tmpPath = `${pinsPath}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 8)}`
  fs.writeFileSync(tmpPath, JSON.stringify(out, null, 2) + '\n', 'utf8')
  fs.renameSync(tmpPath, pinsPath)
  return out
}

export function listPins(pinsPath = resolvePinsPath(), { includeDisabled = true } = {}) {
  const doc = loadPins(pinsPath)
  const pins = includeDisabled ? doc.pins : doc.pins.filter((p) => p.enabled !== false)
  return {
    version: doc.version,
    updatedAt: doc.updatedAt,
    pins,
  }
}

function allocateNextPinId(pins) {
  let maxNum = 0
  for (const p of pins) {
    const m = /^p(\d+)$/i.exec(String(p?.id || ''))
    if (m) {
      const n = Number.parseInt(m[1], 10)
      if (Number.isFinite(n) && n > maxNum) maxNum = n
    }
  }
  return `p${String(maxNum + 1).padStart(5, '0')}`
}

export function upsertPin(
  { id, title, content, category, enabled, injectOnRehydrate } = {},
  pinsPath = resolvePinsPath(),
  now = Date.now(),
) {
  const iso = new Date(now).toISOString()
  const doc = loadPins(pinsPath)
  const pins = [...doc.pins]
  const cleanId = typeof id === 'string' ? id.trim() : ''
  const existingIdx = cleanId ? pins.findIndex((p) => p.id === cleanId) : -1

  if (existingIdx >= 0) {
    const prev = pins[existingIdx]
    const nextTitle = title !== undefined ? String(title).trim().slice(0, MAX_TITLE_LEN) : prev.title
    const nextContent = content !== undefined ? String(content).trim().slice(0, MAX_CONTENT_LEN) : prev.content
    if (!nextTitle) throw new Error('Pin title must be non-empty')
    if (!nextContent) throw new Error('Pin content must be non-empty')
    const updated = {
      ...prev,
      category: category !== undefined ? normalizeCategory(category) : prev.category,
      title: nextTitle,
      content: nextContent,
      enabled: typeof enabled === 'boolean' ? enabled : prev.enabled,
      injectOnRehydrate: typeof injectOnRehydrate === 'boolean' ? injectOnRehydrate : prev.injectOnRehydrate,
      updatedAt: iso,
    }
    pins[existingIdx] = updated
    savePins({ version: 1, updatedAt: iso, pins }, pinsPath)
    return { pin: updated, pins, created: false }
  }

  const nextTitle = String(title || '').trim().slice(0, MAX_TITLE_LEN)
  const nextContent = String(content || '').trim().slice(0, MAX_CONTENT_LEN)
  if (!nextTitle) throw new Error('Pin title must be non-empty')
  if (!nextContent) throw new Error('Pin content must be non-empty')

  const nextId = cleanId || allocateNextPinId(pins)
  const created = {
    id: nextId,
    category: normalizeCategory(category),
    title: nextTitle,
    content: nextContent,
    enabled: typeof enabled === 'boolean' ? enabled : true,
    injectOnRehydrate: typeof injectOnRehydrate === 'boolean' ? injectOnRehydrate : true,
    createdAt: iso,
    updatedAt: iso,
  }
  pins.push(created)
  savePins({ version: 1, updatedAt: iso, pins }, pinsPath)
  return { pin: created, pins, created: true }
}

export function removePin(id, pinsPath = resolvePinsPath(), now = Date.now()) {
  const cleanId = String(id || '').trim()
  if (!cleanId) throw new Error('Missing pin id')
  const doc = loadPins(pinsPath)
  const pins = [...doc.pins]
  const idx = pins.findIndex((p) => p.id === cleanId)
  if (idx < 0) throw new Error(`Pin not found: ${cleanId}`)
  const [removed] = pins.splice(idx, 1)
  const iso = new Date(now).toISOString()
  savePins({ version: 1, updatedAt: iso, pins }, pinsPath)
  return { removed, removedId: cleanId, pins }
}

export function togglePin(id, { enabled, injectOnRehydrate } = {}, pinsPath = resolvePinsPath(), now = Date.now()) {
  const cleanId = String(id || '').trim()
  if (!cleanId) throw new Error('Missing pin id')
  const doc = loadPins(pinsPath)
  const pins = [...doc.pins]
  const idx = pins.findIndex((p) => p.id === cleanId)
  if (idx < 0) throw new Error(`Pin not found: ${cleanId}`)
  const prev = pins[idx]
  const hasEnabled = typeof enabled === 'boolean'
  const hasInject = typeof injectOnRehydrate === 'boolean'
  const iso = new Date(now).toISOString()
  const updated = {
    ...prev,
    enabled: hasEnabled ? enabled : (!hasInject ? !prev.enabled : prev.enabled),
    injectOnRehydrate: hasInject ? injectOnRehydrate : prev.injectOnRehydrate,
    updatedAt: iso,
  }
  pins[idx] = updated
  savePins({ version: 1, updatedAt: iso, pins }, pinsPath)
  return { pin: updated, pins }
}

export function movePin(id, direction, pinsPath = resolvePinsPath(), now = Date.now()) {
  const cleanId = String(id || '').trim()
  if (!cleanId) throw new Error('Missing pin id')
  if (direction !== 'up' && direction !== 'down') {
    throw new Error(`Invalid move direction: ${direction}`)
  }
  const doc = loadPins(pinsPath)
  const pins = [...doc.pins]
  const idx = pins.findIndex((p) => p.id === cleanId)
  if (idx < 0) throw new Error(`Pin not found: ${cleanId}`)
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1
  if (targetIdx < 0 || targetIdx >= pins.length) {
    return { moved: false, pin: pins[idx], pins }
  }
  const tmp = pins[targetIdx]
  pins[targetIdx] = pins[idx]
  pins[idx] = tmp
  const iso = new Date(now).toISOString()
  savePins({ version: 1, updatedAt: iso, pins }, pinsPath)
  return { moved: true, pin: pins[targetIdx], pins }
}

function buildCheckpointKey(obj, rawLine) {
  const hasStep = obj.step_index !== undefined && obj.step_index !== null && String(obj.step_index) !== ''
  const rawTs = obj.created_at ?? obj.timestamp
  const hasTs = rawTs !== undefined && rawTs !== null && String(rawTs) !== ''
  return (hasStep || hasTs)
    ? `${hasStep ? obj.step_index : ''}|${hasTs ? rawTs : ''}`
    : crypto.createHash('sha1').update(rawLine.slice(0, 120)).digest('hex').slice(0, 16)
}

export function inspectTranscriptTail(conversationId, brainDir = resolveBrainDir()) {
  const empty = {
    exists: false,
    sizeBytes: 0,
    latestStep: null,
    latestUserStep: null,
    checkpointKey: '',
    checkpointStep: null,
    latestUsage: null,
  }
  const cid = String(conversationId || '').trim()
  if (!cid || !brainDir) {
    return empty
  }
  const transcriptPath = path.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl')
  let stat
  try {
    stat = fs.statSync(transcriptPath)
  } catch {
    return empty
  }
  if (!stat.isFile()) {
    return empty
  }

  const sizeBytes = stat.size
  if (sizeBytes <= 0) {
    return { ...empty, exists: true, sizeBytes: 0 }
  }

  const offset = Math.max(0, sizeBytes - TAIL_READ_BYTES)
  const readLen = sizeBytes - offset
  const buf = Buffer.allocUnsafe(readLen)
  let bytesRead = 0
  let fd
  try {
    fd = fs.openSync(transcriptPath, 'r')
    while (bytesRead < readLen) {
      const n = fs.readSync(fd, buf, bytesRead, readLen - bytesRead, offset + bytesRead)
      if (n <= 0) break
      bytesRead += n
    }
  } catch {
    return { ...empty, exists: true, sizeBytes }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch {}
    }
  }

  const chunk = buf.toString('utf8', 0, bytesRead)
  const lines = chunk.split(/\r?\n/)
  const startIdx = offset > 0 ? 1 : 0

  const steps = new Map()
  let headStep = -1
  let headlessCheckpoint = null

  const pruneFrom = (si) => {
    for (const k of steps.keys()) {
      if (k >= si) steps.delete(k)
    }
    if (headlessCheckpoint && si <= headlessCheckpoint.afterStep) {
      headlessCheckpoint = null
    }
  }

  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line || line[0] !== '{') continue
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      continue
    }
    if (!obj || typeof obj !== 'object') continue

    const hasNumericStep = typeof obj.step_index === 'number' && Number.isFinite(obj.step_index)
    if (!hasNumericStep) {
      if (obj.type === 'CHECKPOINT') {
        headlessCheckpoint = {
          afterStep: headStep,
          key: buildCheckpointKey(obj, line),
        }
      }
      continue
    }

    const si = obj.step_index
    if (steps.has(si)) {
      const old = steps.get(si).obj
      if (old.type === obj.type && old.status === 'RUNNING') {
        steps.set(si, { obj, rawLine: line })
      } else {
        pruneFrom(si)
        steps.set(si, { obj, rawLine: line })
        headStep = si
      }
    } else if (si < headStep) {
      if (obj.type === 'GENERIC' && obj.status === 'RUNNING') {
        continue
      }
      pruneFrom(si)
      steps.set(si, { obj, rawLine: line })
      headStep = si
    } else {
      steps.set(si, { obj, rawLine: line })
      headStep = si
    }
  }

  const sortedSteps = Array.from(steps.entries()).sort((a, b) => a[0] - b[0])
  const latestStep = sortedSteps.length > 0 ? sortedSteps[sortedSteps.length - 1][0] : null
  let latestUserStep = null
  let checkpointKey = ''
  let checkpointStep = null
  let latestUsage = null

  for (const [si, { obj, rawLine }] of sortedSteps) {
    if (obj.type === 'USER_INPUT') {
      const createdAt = String(obj.created_at ?? obj.timestamp ?? '').trim()
      const keySuffix = createdAt || crypto.createHash('sha1').update(rawLine.slice(0, 120)).digest('hex').slice(0, 16)
      latestUserStep = {
        stepIndex: si,
        createdAt,
        turnKey: `${si}|${keySuffix}`,
      }
    } else if (obj.type === 'CHECKPOINT') {
      checkpointKey = buildCheckpointKey(obj, rawLine)
      checkpointStep = si
      latestUsage = null
    } else if (obj.type === 'PLANNER_RESPONSE') {
      const rawInput = Number(obj.input_tokens || 0)
      const rawCache = Number(obj.cache_read_tokens || 0)
      const inputTokens = Number.isFinite(rawInput) && rawInput > 0 ? rawInput : 0
      const cacheReadTokens = Number.isFinite(rawCache) && rawCache > 0 ? rawCache : 0
      const totalInputTokens = inputTokens + cacheReadTokens
      if (totalInputTokens > 0) {
        latestUsage = {
          model: typeof obj.model === 'string' ? obj.model.trim() : '',
          inputTokens,
          cacheReadTokens,
          totalInputTokens,
          stepIndex: si,
        }
      }
    }
  }

  if (headlessCheckpoint && (checkpointStep === null || headlessCheckpoint.afterStep >= checkpointStep)) {
    checkpointKey = headlessCheckpoint.key
    checkpointStep = headlessCheckpoint.afterStep >= 0 ? headlessCheckpoint.afterStep : null
    if (latestUsage && latestUsage.stepIndex <= headlessCheckpoint.afterStep) {
      latestUsage = null
    }
  }

  return {
    exists: true,
    sizeBytes,
    latestStep,
    latestUserStep,
    checkpointKey,
    checkpointStep,
    latestUsage,
  }
}

export function detectLatestCheckpoint(conversationId, brainDir = resolveBrainDir()) {
  const tail = inspectTranscriptTail(conversationId, brainDir)
  return {
    exists: tail.exists,
    sizeBytes: tail.sizeBytes,
    checkpointKey: tail.checkpointKey,
  }
}

function formatCompactNoteDateTime(isoStr) {
  const ms = Date.parse(isoStr)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function formatPinsRehydrateNotice(pins, { reason = 'compaction', state = null } = {}) {
  const active = (Array.isArray(pins) ? pins : []).filter(
    (p) => p && p.enabled !== false && p.injectOnRehydrate !== false && p.title && p.content,
  )
  const contextLines = []
  if (reason === 'compaction' && state && typeof state === 'object') {
    const openWishes = (Array.isArray(state.wishes) ? state.wishes : [])
      .filter((w) => w && w.status === 'open' && typeof w.text === 'string' && w.text.trim())
      .slice(-3)
      .map((w) => {
        const clean = w.text.replace(/\s+/g, ' ').trim()
        return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean
      })
    if (openWishes.length > 0) {
      contextLines.push(`- [压缩前近况·活跃心愿] ${openWishes.join(' ｜ ')}`)
    }

    const recentNotes = (Array.isArray(state.notes) ? state.notes : [])
      .filter((n) => n && typeof n.text === 'string' && n.text.trim())
      .slice(-2)
      .map((n) => {
        const clean = n.text.replace(/\s+/g, ' ').trim()
        const clipped = clean.length > 80 ? `${clean.slice(0, 79)}…` : clean
        const hasLeadingDate = /^20\d\d-\d\d-\d\d/.test(clipped)
        const dt = hasLeadingDate ? '' : formatCompactNoteDateTime(n.at)
        return dt ? `(${dt}) ${clipped}` : clipped
      })
    if (recentNotes.length > 0) {
      contextLines.push(`- [压缩前近况·心绪纸条] ${recentNotes.join(' ｜ ')}`)
    }
  }

  if (active.length === 0 && contextLines.length === 0) return ''
  const header = `[核心置顶锚点（${reason === 'new_session' ? '新会话唤醒' : '压缩后自动恢复'}）]`
  const lines = active.map((p) => `- [${p.id}] ${p.title}：${p.content}`)
  const footer = '[请保持既定角色设定、核心约定与自然表达节奏，不因上下文压缩或切换模型而偏离。]'
  return [header, ...lines, ...contextLines, footer].join('\n')
}

export function evaluatePinRehydration(
  state,
  {
    conversationId = '',
    brainDir = resolveBrainDir(),
    pinsPath = resolvePinsPath(),
    isSessionStart = false,
    now = Date.now(),
    tailInfo = null,
  } = {},
) {
  const cid = String(conversationId || '').trim()
  if (!cid) {
    return { state, shouldInject: false, reason: '', notice: '', stateChanged: false }
  }

  const tail = tailInfo || inspectTranscriptTail(cid, brainDir)
  const prevMap = normalizePinRehydrateWatermarks(state?.pinRehydrateWatermarks)
  const prev = prevMap[cid]
  const currentStep = tail.latestUserStep?.stepIndex ?? tail.latestStep ?? null

  const withWatermark = (cpKey, includeStep = false) => {
    const entry = { cpKey, updatedAt: now }
    if (includeStep && typeof currentStep === 'number' && Number.isInteger(currentStep) && currentStep >= 0) {
      entry.injectedAtStep = currentStep
    }
    return {
      ...state,
      pinRehydrateWatermarks: normalizePinRehydrateWatermarks({
        ...prevMap,
        [cid]: entry,
      }),
    }
  }

  if (!prev) {
    if (!tail.exists || tail.sizeBytes < NEW_SESSION_MAX_BYTES) {
      const notice = formatPinsRehydrateNotice(loadPins(pinsPath).pins, { reason: 'new_session' })
      const nextState = withWatermark(tail.checkpointKey || '__init__', Boolean(notice))
      return {
        state: nextState,
        shouldInject: Boolean(notice),
        reason: notice ? 'new_session' : '',
        notice,
        stateChanged: true,
      }
    }
    // Existing older session (>16 KB): silently record baseline without spamming
    const nextState = withWatermark(tail.checkpointKey || '__baseline__', false)
    return {
      state: nextState,
      shouldInject: false,
      reason: '',
      notice: '',
      stateChanged: true,
    }
  }

  if (tail.checkpointKey && tail.checkpointKey !== prev.cpKey) {
    const notice = formatPinsRehydrateNotice(loadPins(pinsPath).pins, { reason: 'compaction', state })
    const nextState = withWatermark(tail.checkpointKey, Boolean(notice))
    return {
      state: nextState,
      shouldInject: Boolean(notice),
      reason: notice ? 'compaction' : '',
      notice,
      stateChanged: true,
    }
  }

  void isSessionStart
  return { state, shouldInject: false, reason: '', notice: '', stateChanged: false }
}
