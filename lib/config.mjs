import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const PLUGIN_ROOT = path.resolve(__dirname, '..')
export const DEFAULT_CONFIG_PATH = path.join(PLUGIN_ROOT, 'config.json')

export const DEFAULT_PART_MAX_HOURS = {
  slotA: 72,
  slotB: 72,
  slotC: 8,
  slotD: 48,
  slotE: 72,
  slotF: 24,
}

export const DEFAULT_PART_LABELS = {
  slotA: '部位 A',
  slotB: '部位 B',
  slotC: '部位 C',
  slotD: '部位 D',
  slotE: '部位 E',
  slotF: '部位 F',
}

export const VALID_BEHAVIOR_INTENSITIES = ['soft', 'realistic', 'strong']
export const VALID_BEHAVIOR_SCOPES = ['selected', 'all']
const MAX_BEHAVIOR_SESSIONS = 64
const MAX_SESSION_ALIASES = 64
const MAX_SESSION_ALIAS_LEN = 40

export const DEFAULT_CONFIG = {
  enabled: true,
  moodInjection: true,
  crossWindowNotes: true,
  timeFlavor: true,
  bodyEnabled: false,
  bodyNotice: false,
  urgeEnabled: false,
  showBodyPanel: false,
  compactReceipts: true,
  pinRehydration: true,
  wishReminder: true,
  contextGuard: true,
  contextWarnPct: 70,
  behaviorDrive: true,
  behaviorIntensity: 'realistic',
  behaviorScope: 'all',
  behaviorSessions: [],
  sessionAliases: {},
  continuousEnabled: true,
  continuousImmersive: false,
  continuousDefaultIntervalSec: 120,
  continuousMaxIdleRounds: 6,
  continuousMaxTotalRounds: 20,
  integritySentinel: false,
  vaultDir: '',
  selfName: '',
  userName: '对方',
  partMaxHours: { ...DEFAULT_PART_MAX_HOURS },
  partLabels: { ...DEFAULT_PART_LABELS },
}

export function resolveConfigPath(customPath) {
  return customPath || process.env.MOOD_PULSE_CONFIG_PATH || DEFAULT_CONFIG_PATH
}

function toBool(val, fallback) {
  return typeof val === 'boolean' ? val : fallback
}

function toHours(val, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  return Math.max(1, Math.min(240, Math.round(val * 10) / 10))
}

function toWarnPct(val, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  return Math.max(50, Math.min(95, Math.round(val)))
}

function toIntClamped(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  return Math.max(min, Math.min(max, Math.round(val)))
}

function normalizeBehaviorIntensity(val) {
  return typeof val === 'string' && VALID_BEHAVIOR_INTENSITIES.includes(val)
    ? val
    : DEFAULT_CONFIG.behaviorIntensity
}

function normalizeBehaviorScope(val) {
  return typeof val === 'string' && VALID_BEHAVIOR_SCOPES.includes(val)
    ? val
    : DEFAULT_CONFIG.behaviorScope
}

function normalizeBehaviorSessions(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= MAX_BEHAVIOR_SESSIONS) break
  }
  return out
}

function normalizeSessionAliases(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k !== 'string' || typeof v !== 'string') continue
    const key = k.trim()
    const val = v.trim().slice(0, MAX_SESSION_ALIAS_LEN)
    if (!key || !val) continue
    out[key] = val
    count += 1
    if (count >= MAX_SESSION_ALIASES) break
  }
  return out
}

export function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const rawMax = src.partMaxHours && typeof src.partMaxHours === 'object' ? src.partMaxHours : {}
  const rawLabels = src.partLabels && typeof src.partLabels === 'object' ? src.partLabels : {}
  const partMaxHours = {}
  const partLabels = {}
  for (const [k, def] of Object.entries(DEFAULT_PART_MAX_HOURS)) {
    partMaxHours[k] = toHours(rawMax[k], def)
    const lbl = rawLabels[k]
    partLabels[k] = typeof lbl === 'string' && lbl.trim()
      ? lbl.trim().slice(0, 16)
      : DEFAULT_PART_LABELS[k]
  }
  return {
    enabled: toBool(src.enabled, DEFAULT_CONFIG.enabled),
    moodInjection: toBool(src.moodInjection, DEFAULT_CONFIG.moodInjection),
    crossWindowNotes: toBool(src.crossWindowNotes, DEFAULT_CONFIG.crossWindowNotes),
    timeFlavor: toBool(src.timeFlavor, DEFAULT_CONFIG.timeFlavor),
    bodyEnabled: toBool(src.bodyEnabled, DEFAULT_CONFIG.bodyEnabled),
    bodyNotice: toBool(src.bodyNotice, DEFAULT_CONFIG.bodyNotice),
    urgeEnabled: toBool(src.urgeEnabled, DEFAULT_CONFIG.urgeEnabled),
    showBodyPanel: toBool(src.showBodyPanel, DEFAULT_CONFIG.showBodyPanel),
    compactReceipts: toBool(src.compactReceipts, DEFAULT_CONFIG.compactReceipts),
    pinRehydration: toBool(src.pinRehydration, DEFAULT_CONFIG.pinRehydration),
    wishReminder: toBool(src.wishReminder, DEFAULT_CONFIG.wishReminder),
    contextGuard: toBool(src.contextGuard, DEFAULT_CONFIG.contextGuard),
    contextWarnPct: toWarnPct(src.contextWarnPct, DEFAULT_CONFIG.contextWarnPct),
    behaviorDrive: toBool(src.behaviorDrive, DEFAULT_CONFIG.behaviorDrive),
    behaviorIntensity: normalizeBehaviorIntensity(src.behaviorIntensity),
    behaviorScope: normalizeBehaviorScope(src.behaviorScope),
    behaviorSessions: normalizeBehaviorSessions(src.behaviorSessions),
    sessionAliases: normalizeSessionAliases(src.sessionAliases),
    continuousEnabled: toBool(src.continuousEnabled, DEFAULT_CONFIG.continuousEnabled),
    continuousImmersive: toBool(src.continuousImmersive, DEFAULT_CONFIG.continuousImmersive),
    continuousDefaultIntervalSec: toIntClamped(src.continuousDefaultIntervalSec, 30, 1800, DEFAULT_CONFIG.continuousDefaultIntervalSec),
    continuousMaxIdleRounds: toIntClamped(src.continuousMaxIdleRounds, 2, 30, DEFAULT_CONFIG.continuousMaxIdleRounds),
    continuousMaxTotalRounds: toIntClamped(src.continuousMaxTotalRounds, 3, 100, DEFAULT_CONFIG.continuousMaxTotalRounds),
    integritySentinel: toBool(src.integritySentinel, DEFAULT_CONFIG.integritySentinel),
    vaultDir: typeof src.vaultDir === 'string' ? src.vaultDir.trim().slice(0, 260) : '',
    selfName: typeof src.selfName === 'string' ? src.selfName.trim().slice(0, 24) : '',
    userName: typeof src.userName === 'string' && src.userName.trim() ? src.userName.trim().slice(0, 24) : '对方',
    partMaxHours,
    partLabels,
  }
}

export function loadConfig(configPath = resolveConfigPath()) {
  try {
    if (!fs.existsSync(configPath)) {
      return normalizeConfig(DEFAULT_CONFIG)
    }
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    return normalizeConfig(raw)
  } catch {
    return normalizeConfig(DEFAULT_CONFIG)
  }
}

export function saveConfig(patch = {}, configPath = resolveConfigPath()) {
  const current = loadConfig(configPath)
  const merged = normalizeConfig({
    ...current,
    ...patch,
    partMaxHours: {
      ...current.partMaxHours,
      ...(patch && typeof patch.partMaxHours === 'object' ? patch.partMaxHours : {}),
    },
    partLabels: {
      ...current.partLabels,
      ...(patch && typeof patch.partLabels === 'object' ? patch.partLabels : {}),
    },
  })
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  const tmpPath = `${configPath}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 8)}`
  fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2) + '\n', 'utf8')
  fs.renameSync(tmpPath, configPath)
  return merged
}
