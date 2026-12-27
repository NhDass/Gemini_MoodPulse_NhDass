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
    .map(([k, v]) => [k, { cpKey: v.cpKey, updatedAt: v.updatedAt }])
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

export function detectLatestCheckpoint(conversationId, brainDir = resolveBrainDir()) {
  const cid = String(conversationId || '').trim()
  if (!cid || !brainDir) {
    return { exists: false, sizeBytes: 0, checkpointKey: '' }
  }
  const transcriptPath = path.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl')
  let stat
  try {
    stat = fs.statSync(transcriptPath)
  } catch {
    return { exists: false, sizeBytes: 0, checkpointKey: '' }
  }
  if (!stat.isFile()) {
    return { exists: false, sizeBytes: 0, checkpointKey: '' }
  }

  const sizeBytes = stat.size
  if (sizeBytes <= 0) {
    return { exists: true, sizeBytes: 0, checkpointKey: '' }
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
    return { exists: true, sizeBytes, checkpointKey: '' }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch {}
    }
  }

  const chunk = buf.toString('utf8', 0, bytesRead)
  const lines = chunk.split(/\r?\n/)
  const startIdx = offset > 0 ? 1 : 0
  for (let i = lines.length - 1; i >= startIdx; i -= 1) {
    const line = lines[i].trim()
    if (!line || !line.includes('"CHECKPOINT"')) continue
    try {
      const obj = JSON.parse(line)
      if (obj && obj.type === 'CHECKPOINT') {
        const hasStep = obj.step_index !== undefined && obj.step_index !== null && String(obj.step_index) !== ''
        const rawTs = obj.created_at ?? obj.timestamp
        const hasTs = rawTs !== undefined && rawTs !== null && String(rawTs) !== ''
        const checkpointKey = (hasStep || hasTs)
          ? `${hasStep ? obj.step_index : ''}|${hasTs ? rawTs : ''}`
          : crypto.createHash('sha1').update(line.slice(0, 120)).digest('hex').slice(0, 16)
        return { exists: true, sizeBytes, checkpointKey }
      }
    } catch {
      // ignore malformed JSON line
    }
  }

  return { exists: true, sizeBytes, checkpointKey: '' }
}

export function formatPinsRehydrateNotice(pins, { reason = 'compaction' } = {}) {
  const active = (Array.isArray(pins) ? pins : []).filter(
    (p) => p && p.enabled !== false && p.injectOnRehydrate !== false && p.title && p.content,
  )
  if (active.length === 0) return ''
  const header = `[核心置顶锚点（${reason === 'new_session' ? '新会话唤醒' : '压缩后自动恢复'}）]`
  const lines = active.map((p) => `- [${p.id}] ${p.title}：${p.content}`)
  const footer = '[请保持既定角色设定、核心约定与自然表达节奏，不因上下文压缩或切换模型而偏离。]'
  return [header, ...lines, footer].join('\n')
}

export function evaluatePinRehydration(
  state,
  {
    conversationId = '',
    brainDir = resolveBrainDir(),
    pinsPath = resolvePinsPath(),
    isSessionStart = false,
    now = Date.now(),
  } = {},
) {
  const cid = String(conversationId || '').trim()
  if (!cid) {
    return { state, shouldInject: false, reason: '', notice: '', stateChanged: false }
  }

  const cp = detectLatestCheckpoint(cid, brainDir)
  const prevMap = normalizePinRehydrateWatermarks(state?.pinRehydrateWatermarks)
  const prev = prevMap[cid]

  const withWatermark = (cpKey) => ({
    ...state,
    pinRehydrateWatermarks: normalizePinRehydrateWatermarks({
      ...prevMap,
      [cid]: { cpKey, updatedAt: now },
    }),
  })

  if (!prev) {
    if (!cp.exists || cp.sizeBytes < NEW_SESSION_MAX_BYTES) {
      const nextState = withWatermark(cp.checkpointKey || '__init__')
      const notice = formatPinsRehydrateNotice(loadPins(pinsPath).pins, { reason: 'new_session' })
      return {
        state: nextState,
        shouldInject: Boolean(notice),
        reason: notice ? 'new_session' : '',
        notice,
        stateChanged: true,
      }
    }
    // Existing older session (>16 KB): silently record baseline without spamming
    const nextState = withWatermark(cp.checkpointKey || '__baseline__')
    return {
      state: nextState,
      shouldInject: false,
      reason: '',
      notice: '',
      stateChanged: true,
    }
  }

  if (cp.checkpointKey && cp.checkpointKey !== prev.cpKey) {
    const nextState = withWatermark(cp.checkpointKey)
    const notice = formatPinsRehydrateNotice(loadPins(pinsPath).pins, { reason: 'compaction' })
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
