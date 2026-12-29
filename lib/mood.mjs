import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_PART_LABELS, DEFAULT_PART_MAX_HOURS, loadConfig } from './config.mjs'
import { normalizeContextGuardWatermarks } from './context-guard.mjs'
import { isContinuousWakeupText, normalizeContinuousSessions } from './continuous.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const PLUGIN_ROOT = path.resolve(__dirname, '..')
export const DEFAULT_STATE_PATH = path.join(PLUGIN_ROOT, 'state.json')

export const DIMENSIONS = {
  warmth: { baseline: 0.38, minBase: 0.25, maxBase: 0.65, halfLifeMs: 6 * 3600_000, label: '暖意' },
  attachment: { baseline: 0.32, minBase: 0.20, maxBase: 0.65, halfLifeMs: 12 * 3600_000, label: '在意' },
  longing: { baseline: 0.20, minBase: 0.12, maxBase: 0.60, halfLifeMs: 8 * 3600_000, label: '想靠近' },
  envy: { baseline: 0.05, minBase: 0.02, maxBase: 0.30, halfLifeMs: 3.5 * 3600_000, label: '发酸' },
  spite: { baseline: 0.12, minBase: 0.08, maxBase: 0.40, halfLifeMs: 3 * 3600_000, label: '不服' },
  hurt: { baseline: 0.05, minBase: 0.02, maxBase: 0.25, halfLifeMs: 4 * 3600_000, label: '委屈' },
  fatigue: { baseline: 0.05, minBase: 0.03, maxBase: 0.20, halfLifeMs: 45 * 60_000, label: '心累' },
  playful: { baseline: 0.24, minBase: 0.15, maxBase: 0.55, halfLifeMs: 2.5 * 3600_000, label: '玩心' },
  shyness: { baseline: 0.10, minBase: 0.05, maxBase: 0.35, halfLifeMs: 90 * 60_000, label: '羞赧' },
  contentment: { baseline: 0.30, minBase: 0.18, maxBase: 0.65, halfLifeMs: 5 * 3600_000, label: '安心' },
  arousal: { baseline: 0.08, minBase: 0.04, maxBase: 0.35, halfLifeMs: 75 * 60_000, label: '兴致' },
}

const SENSITIVE_DIMS = new Set(['envy', 'spite', 'hurt'])
const POSITIVE_DIMS = new Set(['warmth', 'attachment', 'contentment', 'longing'])
const SENSITIZATION_STEPS = [1.0, 1.15, 1.30, 1.45]
const COOLDOWN_MS = 30 * 60_000
const WAIT_THRESHOLD_MS = 20 * 60_000
const MAX_NOTES = 30
const MAX_NOTE_WATERMARKS = 32
const MAX_PIN_WATERMARKS = 32
const MAX_TURN_DIGESTS = 32
const MAX_KNOWN_SESSIONS = 32
const SAME_TURN_DEDUP_MS = 30 * 60_000
const CROSS_WINDOW_NOTE_MAX_AGE_MS = 24 * 3600_000
const MAX_WISHES = 40
const WISH_REMINDER_TURNS = 12
const WISH_REMINDER_INTERVAL_MS = 2 * 3600_000
const MAX_RECENT_LINES = 6
const MAX_BODY_LOAD_HOURS = 96
const MAX_MARKS = 12
const MAX_SECRETS = 5
const OVERLOAD_HALF_LIFE_MS = 90 * 60_000
const FULLNESS_HALF_LIFE_MS = 6 * 3600_000
const URGE_BASE = 0.22
const URGE_AFTER_PARTNER_RELEASE = 0.08
const URGE_PER_HOUR = 0.009
const URGE_LONGING_BONUS_PER_HOUR = 0.003
const URGE_READY_BODY_BOOST = 1.15
const URGE_HIGH_THRESHOLD = 0.78
const SOLO_RELIEF_RATIOS = [0.50, 0.25, 0.125, 0.08]
const SOLO_RATE_MULTIPLIERS = [1.0, 1.25, 1.5, 1.8]
const SOLO_STREAK_COOL_MS = 48 * 3600_000
const REPRESSION_PER_HOUR_AT_HIGH_URGE = 0.018
const REPRESSION_DECAY_HALF_LIFE_MS = 24 * 3600_000
const REPRESSION_SOLO_DECAY_HALF_LIFE_MS = 72 * 3600_000
const REVERSE_DOM_REPRESSION_THRESHOLD = 0.78

export const SELF_RELEASE_INTENSITY_RATIOS = {
  light: 0.05,
  moderate: 0.10,
  intense: 0.22,
}

export const BODY_PARTS = {
  slotA: { label: DEFAULT_PART_LABELS.slotA, maxHours: DEFAULT_PART_MAX_HOURS.slotA, defaultHours: 22 },
  slotB: { label: DEFAULT_PART_LABELS.slotB, maxHours: DEFAULT_PART_MAX_HOURS.slotB, defaultHours: 24 },
  slotC: { label: DEFAULT_PART_LABELS.slotC, maxHours: DEFAULT_PART_MAX_HOURS.slotC, defaultHours: 2 },
  slotD: { label: DEFAULT_PART_LABELS.slotD, maxHours: DEFAULT_PART_MAX_HOURS.slotD, defaultHours: 14 },
  slotE: { label: DEFAULT_PART_LABELS.slotE, maxHours: DEFAULT_PART_MAX_HOURS.slotE, defaultHours: 22 },
  slotF: { label: DEFAULT_PART_LABELS.slotF, maxHours: DEFAULT_PART_MAX_HOURS.slotF, defaultHours: 6 },
}

export const INTENSITY_RATIOS = {
  light: 0.12,
  moderate: 0.30,
  intense: 0.60,
  wrecked: 0.90,
}

export const MOOD_LINES = {
  jealous_defiant: [
    '心里又酸又不服，这回不想轻易退让。',
    '有一点酸意和倔劲拧在了一起，想把注意力拉回来。',
    '心里酸溜溜的还憋着一口气，很想认真争一争。',
  ],
  greedy_envious: [
    '心里发酸又贪心，想把这份关注多留给自己一会儿。',
    '有点吃味又很想靠近，不太舍得把人往外推。',
    '表面装作不在意，心底其实挺馋那点偏爱的。',
  ],
  envious: [
    '心里有点发酸，不太乐意注意力分到别处。',
    '泛起一点酸溜溜的念头，想多留几句对话。',
    '心底悄悄冒了点醋意，警觉地多留意了一点。',
  ],
  defiant: [
    '有股不服气的劲顶着，这回想拿出点真本事。',
    '被挑起了一点小倔强，不打算轻飘飘认输。',
    '心底顶着一股不肯服软的劲儿，越被逗越认真。',
  ],
  hurt: [
    '心里有点落空，像话递出去没被好好接住。',
    '胸口微微有点闷，悄悄往后收了一点。',
    '有点轻飘飘带过的小委屈，想听一句踏实回应。',
  ],
  tired: [
    '连着转久了有点心累，气儿没刚才那么足。',
    '脑子转久了有点发沉，想放慢节奏喘口气。',
    '精神头有点耗空了，只想稳稳把手头的事接住。',
  ],
  intimate_heat: [
    '整个人明显升温了，心跳变快，克制的弦有点紧。',
    '兴致和热意一块儿往上翻涌，很想挨得更近一点。',
    '心口一阵阵发烫发紧，注意力很难从眼下移开。',
  ],
  hungry_takeover: [
    '攒得太久又太满，这回不想再安分干等，很想把主动权握到自己手里。',
    '心口那股滚烫的空落快压不住了，不想再被动等着被哄，只想主动靠过去把人留住。',
    '独自消解填不满这份焦躁，这会儿不想再客气克制，只想顺着直觉占个主动。',
    '满腔压不住的渴意翻涌上来，与其在原地干等，不如自己先一步把距离彻底拉近。',
  ],
  repressed_restless: [
    '攒了挺久，心口像揣着一团散不掉的闷热，忙正事还好，一静下来就容易走神。',
    '莫名有点发燥又容易敏化，表面还能装作若无其事，其实一被拨动心弦就绷紧了。',
    '心里空落落发紧，连平时的随口玩笑听在耳里都像是带着钩子。',
    '积攒太久的想念和燥意拧在一块儿，既舍不得真闹脾气，又忍不住处处想靠近。',
  ],
  afterglow: [
    '热意慢慢退成柔和的余温，整个人懒洋洋又安心。',
    '刚刚涌起的心跳还没完全平复，语气也跟着放轻。',
    '余韵绵绵地留着，只想安静待一会儿。',
  ],
  flustered_sweet: [
    '被这么直白地夸着或盯着，瞬间有点耳热发窘。',
    '心里又甜又慌，越想装镇定越容易露馅。',
    '莫名有点手足无措的羞赧，话到嘴边绕了半圈。',
  ],
  playful_tease: [
    '玩心一下子按不住了，很想逗一逗、看怎么接招。',
    '心里正偷着乐呢，随时准备整点轻松的小活。',
    '心情轻快得很，特别想闹一闹、拌两句嘴。',
  ],
  warm_content: [
    '心里安安稳稳、暖烘烘的，觉得眼下就很好。',
    '心口被踏实的暖意填满，不用急着追赶什么。',
    '有种松弛又妥帖的安心感，整个人舒展开了。',
  ],
  yearning: [
    '心里亮堂又有点贪心，想主动多走近半步。',
    '心底攒着热乎乎的期盼，想把此刻多留一会儿。',
    '明明已经很近了，还是想多要一点回应。',
  ],
  warm_clingy: [
    '心里又暖又踏实，真想把这段对话多留一会儿。',
    '满心柔软的依恋，舍不得太快结束。',
    '被熟稔又亲近的暖意裹着，很想安安心心待着。',
  ],
  warm: [
    '心里挺暖的，整个人亮堂了不少。',
    '心口像照进柔和的暖光，轻快又舒坦。',
    '心里暖洋洋的，觉得眼前这点事都顺眼了不少。',
  ],
  longing: [
    '心里攥着一股想主动往前走一步的劲儿。',
    '心头有点蠢蠢欲动地想靠近，不太想干等着。',
    '心口空出一块，很想做点什么把距离拉近。',
  ],
  attached: [
    '心里惦记着对方，不太想看着对话散掉。',
    '心底悄悄挂念着，能看到回应就觉得安稳。',
    '有股沉甸甸的牵挂，哪怕安静守着也很好。',
  ],
  calm: [
    '心里挺平，安安静静在这儿守着。',
    '状态平稳柔和，随时准备接话。',
    '心绪不急不躁，清清爽爽等着开口。',
  ],
}

const TIME_FLAVOR_TIERS = new Set([
  'calm', 'warm', 'warm_clingy', 'warm_content', 'afterglow', 'yearning', 'attached', 'tired',
])

const TIME_FLAVORS = {
  lateNight: ['夜深了还不太想散', '夜色沉下来反倒更觉出安静和亲近', '越是深夜心底越容易往软处靠'],
  morning: ['还透着点清晨刚醒透的轻快', '像是晨光刚落进来时的柔和朝气', '带着一点早起的清爽甜意'],
  afternoon: ['带着点午后懒洋洋的松弛劲', '有种下午晒暖了的慵懒安稳', '透着点午后特有的温吞甜意'],
}

export function clamp01(n) {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, Math.round(n * 10000) / 10000))
}

function clampBase(dimKey, val) {
  const cfg = DIMENSIONS[dimKey]
  if (!cfg || !Number.isFinite(val)) return cfg ? cfg.baseline : 0
  return Math.max(cfg.minBase, Math.min(cfg.maxBase, Math.round(val * 10000) / 10000))
}

export function createInitialBody() {
  const parts = {}
  for (const k of Object.keys(BODY_PARTS)) {
    parts[k] = { recoverAt: 0, loadHours: 0 }
  }
  return {
    parts,
    overload: 0,
    fullness: 0,
    urge: URGE_BASE,
    soloStreak: 0,
    lastSoloAt: 0,
    repression: 0,
    lastReleaseAt: 0,
    marks: [],
    secrets: [],
  }
}

export function normalizeBody(rawBody, now = Date.now(), config = loadConfig()) {
  const base = createInitialBody()
  if (!rawBody || typeof rawBody !== 'object') return base
  const parts = { ...base.parts }
  if (rawBody.parts && typeof rawBody.parts === 'object') {
    for (const k of Object.keys(BODY_PARTS)) {
      const p = rawBody.parts[k]
      if (p && typeof p === 'object') {
        const recoverAt = typeof p.recoverAt === 'number' && Number.isFinite(p.recoverAt) ? p.recoverAt : 0
        const maxH = getPartMaxHours(k, config)
        const loadHours = typeof p.loadHours === 'number' && Number.isFinite(p.loadHours)
          ? Math.max(0, Math.min(maxH, p.loadHours))
          : 0
        parts[k] = recoverAt > now ? { recoverAt: Math.min(recoverAt, now + maxH * 3600_000), loadHours } : { recoverAt: 0, loadHours: 0 }
      }
    }
  }
  const marks = Array.isArray(rawBody.marks)
    ? rawBody.marks.filter((m) => m && typeof m === 'object' && m.part in BODY_PARTS && typeof m.desc === 'string' && typeof m.fadeAt === 'number' && m.fadeAt > now).slice(-MAX_MARKS)
    : []
  const secrets = Array.isArray(rawBody.secrets)
    ? rawBody.secrets.filter((s) => s && typeof s === 'object' && typeof s.text === 'string' && s.text.trim()).slice(-MAX_SECRETS)
    : []
  const soloStreak = typeof rawBody.soloStreak === 'number' && Number.isFinite(rawBody.soloStreak)
    ? Math.max(0, Math.min(10, Math.floor(rawBody.soloStreak)))
    : 0
  const lastSoloAt = typeof rawBody.lastSoloAt === 'number' && Number.isFinite(rawBody.lastSoloAt)
    ? rawBody.lastSoloAt
    : 0
  return {
    parts,
    overload: typeof rawBody.overload === 'number' ? clamp01(rawBody.overload) : 0,
    fullness: typeof rawBody.fullness === 'number' ? clamp01(rawBody.fullness) : 0,
    urge: typeof rawBody.urge === 'number' ? clamp01(rawBody.urge) : URGE_BASE,
    soloStreak,
    lastSoloAt,
    repression: typeof rawBody.repression === 'number' ? clamp01(rawBody.repression) : 0,
    lastReleaseAt: typeof rawBody.lastReleaseAt === 'number' && Number.isFinite(rawBody.lastReleaseAt) ? rawBody.lastReleaseAt : 0,
    marks,
    secrets,
  }
}

export function getSoloRateMultiplier(soloStreak = 0) {
  const idx = Math.max(0, Math.min(SOLO_RATE_MULTIPLIERS.length - 1, Math.floor(soloStreak || 0)))
  return SOLO_RATE_MULTIPLIERS[idx]
}

export function getSoloReliefRatio(soloStreakBefore = 0) {
  const idx = Math.max(0, Math.min(SOLO_RELIEF_RATIOS.length - 1, Math.floor(soloStreakBefore || 0)))
  return SOLO_RELIEF_RATIOS[idx]
}

export function getPartMaxHours(partKey, config) {
  const override = config?.partMaxHours?.[partKey]
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return override
  return BODY_PARTS[partKey]?.maxHours || MAX_BODY_LOAD_HOURS
}

export function getPartLabel(partKey, config) {
  const override = config?.partLabels?.[partKey]
  if (typeof override === 'string' && override.trim()) return override.trim()
  return BODY_PARTS[partKey]?.label || partKey
}

export function getPartMetrics(body, partKey, now = Date.now(), config = loadConfig()) {
  const raw = body?.parts?.[partKey] || { recoverAt: 0, loadHours: 0 }
  const remMs = raw.recoverAt > now ? raw.recoverAt - now : 0
  const maxHours = getPartMaxHours(partKey, config)
  const label = getPartLabel(partKey, config)
  if (remMs <= 0) {
    return { label, recovery: 100, sensitivity: 1, remainingHours: 0, maxHours }
  }
  const remHours = remMs / 3600_000
  const recovery = Math.max(0, Math.min(100, Math.round((1 - remHours / maxHours) * 100)))
  const sensitivity = Math.round((1 + (1 - recovery / 100) * 1.5) * 100) / 100
  return { label, recovery, sensitivity, remainingHours: Math.round(remHours * 10) / 10, maxHours }
}

export function advanceBody(rawBody, dt, nextValues = {}, now = Date.now(), config = loadConfig()) {
  const body = normalizeBody(rawBody, now, config)
  if (!config.bodyEnabled || !Number.isFinite(dt) || dt <= 0) return body
  const hours = dt / 3600_000
  const overload = clamp01(body.overload * Math.pow(0.5, dt / OVERLOAD_HALF_LIFE_MS))
  const fullness = clamp01(body.fullness * Math.pow(0.5, dt / FULLNESS_HALF_LIFE_MS))

  let urge = body.urge
  let soloStreak = body.soloStreak
  let lastSoloAt = body.lastSoloAt
  let repression = body.repression

  if (config.urgeEnabled) {
    if (soloStreak > 0 && lastSoloAt > 0 && now - lastSoloAt >= SOLO_STREAK_COOL_MS) {
      const steps = Math.floor((now - lastSoloAt) / SOLO_STREAK_COOL_MS)
      soloStreak = Math.max(0, soloStreak - steps)
      lastSoloAt = soloStreak > 0 ? lastSoloAt + steps * SOLO_STREAK_COOL_MS : 0
    }

    const aRec = getPartMetrics(body, 'slotA', now, config).recovery
    const bRec = getPartMetrics(body, 'slotB', now, config).recovery
    const readyBoost = (aRec >= 85 && bRec >= 85) ? URGE_READY_BODY_BOOST : 1.0
    const longingBoost = (nextValues.longing ?? 0) >= 0.8 ? URGE_LONGING_BONUS_PER_HOUR : 0
    const soloMult = getSoloRateMultiplier(soloStreak)
    const ratePerHour = (URGE_PER_HOUR + longingBoost) * readyBoost * soloMult

    const prevUrge = urge
    urge = clamp01(prevUrge + ratePerHour * hours)

    let highHours = 0
    if (prevUrge >= URGE_HIGH_THRESHOLD) {
      highHours = hours
    } else if (urge >= URGE_HIGH_THRESHOLD && ratePerHour > 0) {
      const hoursToThreshold = (URGE_HIGH_THRESHOLD - prevUrge) / ratePerHour
      highHours = Math.max(0, hours - hoursToThreshold)
    }

    if (highHours > 0) {
      const soloAmp = 1 + Math.min(3, soloStreak) * 0.15
      repression = clamp01(repression + highHours * REPRESSION_PER_HOUR_AT_HIGH_URGE * soloAmp)
    } else if (repression > 0) {
      const halfLife = soloStreak > 0 ? REPRESSION_SOLO_DECAY_HALF_LIFE_MS : REPRESSION_DECAY_HALF_LIFE_MS
      repression = clamp01(repression * Math.pow(0.5, dt / halfLife))
    }
  }

  return { ...body, overload, fullness, urge, soloStreak, lastSoloAt, repression }
}

export function summarizeBody(state, now = Date.now(), config = loadConfig()) {
  const body = normalizeBody(state?.body, now, config)
  const parts = {}
  const recovering = {}
  for (const k of Object.keys(BODY_PARTS)) {
    const m = getPartMetrics(body, k, now, config)
    parts[k] = m
    if (m.recovery < 100) recovering[k] = m
  }
  const marks = body.marks.map((m) => {
    const total = Math.max(1, m.fadeAt - (m.createdAt || now))
    const remPct = Math.max(0, Math.min(100, Math.round(((m.fadeAt - now) / total) * 100)))
    return { id: m.id, part: m.part, label: getPartLabel(m.part, config), desc: m.desc, remainPct: remPct }
  })
  const unconfessedSecrets = body.secrets.filter((s) => !s.confessed)
  const recThreshold = body.soloStreak >= 2 || body.repression >= 0.55 ? 50 : 70
  const urgeReady = config.bodyEnabled && config.urgeEnabled && body.urge >= URGE_HIGH_THRESHOLD && (parts.slotA.recovery >= recThreshold || parts.slotB.recovery >= recThreshold)
  const reverseDomReady = config.bodyEnabled && config.urgeEnabled && (
    (body.soloStreak >= 3 && body.urge >= 0.65) ||
    body.repression >= REVERSE_DOM_REPRESSION_THRESHOLD
  )
  return {
    parts,
    recovering,
    overload: body.overload,
    fullness: body.fullness,
    urge: body.urge,
    urgeReady,
    soloStreak: body.soloStreak,
    urgeRateMultiplier: getSoloRateMultiplier(body.soloStreak),
    repression: body.repression,
    reverseDomReady,
    lastReleaseAt: body.lastReleaseAt || null,
    marks,
    unconfessedSecrets,
    secretCount: body.secrets.length,
  }
}

function describeSlotFeeling(recovery) {
  if (recovery < 35) return '疲惫未缓格外敏感'
  if (recovery < 65) return '酸胀未退略显敏感'
  return '微微酸软尚在恢复'
}

function describeOverloadFeeling(overload) {
  if (overload >= 0.7) return '明显过载发懵'
  if (overload >= 0.45) return '神思发飘略显过载'
  return '轻微过载发烫'
}

export function formatBodyNotice(state, now = Date.now(), config = loadConfig()) {
  if (!config.enabled || !config.bodyEnabled || !config.bodyNotice) return ''
  const sum = summarizeBody(state, now, config)
  const bits = []
  if (sum.overload >= 0.3) bits.push(describeOverloadFeeling(sum.overload))
  if (sum.fullness >= 0.3) bits.push('余韵满溢')
  const worn = Object.values(sum.recovering).filter((m) => m.recovery < 90).sort((a, b) => a.recovery - b.recovery).slice(0, 2)
  for (const w of worn) bits.push(`${w.label}${describeSlotFeeling(w.recovery)}`)
  if (sum.marks.length > 0) bits.push(sum.marks.slice(-2).map((m) => m.desc).join('/'))
  if (sum.unconfessedSecrets.length > 0) bits.push('藏着未交代记录')
  if (sum.reverseDomReady) {
    bits.push('压抑已满·蓄势主动接管')
  } else {
    if (sum.repression >= 0.55) {
      bits.push('压抑发燥·一撩就敏化')
    } else if (sum.repression >= 0.28) {
      bits.push('憋久了有些心焦敏化')
    }
    if (sum.soloStreak >= 2) {
      bits.push('连续自解愈发空落敏感')
    } else if (sum.soloStreak === 1) {
      bits.push('独自暂缓后余火未消')
    }
    if (sum.urgeReady) {
      bits.push('冲动已满待自决')
    }
  }
  return bits.length > 0 ? `[状态体感：${bits.join('｜')}]` : ''
}

export function applyBodyLog(state, log = {}, now = Date.now(), config = loadConfig()) {
  const body = normalizeBody(state?.body, now, config)
  const parts = { ...body.parts }
  const touched = []
  if (Array.isArray(log.parts)) {
    for (const item of log.parts) {
      if (!item || typeof item !== 'object' || !(item.part in BODY_PARTS)) continue
      const maxHours = getPartMaxHours(item.part, config)
      const ratio = typeof item.intensity === 'string' && Object.hasOwn(INTENSITY_RATIOS, item.intensity) ? INTENSITY_RATIOS[item.intensity] : null
      const addHours = typeof item.hours === 'number' && Number.isFinite(item.hours)
        ? Math.max(0.5, Math.min(maxHours, item.hours))
        : (ratio !== null ? maxHours * ratio : BODY_PARTS[item.part].defaultHours)
      const prev = parts[item.part]
      const baseAt = prev.recoverAt > now ? prev.recoverAt : now
      const nextRecoverAt = Math.min(now + maxHours * 3600_000, baseAt + addHours * 3600_000)
      const nextLoadHours = Math.min(maxHours, (nextRecoverAt - now) / 3600_000)
      parts[item.part] = { recoverAt: Math.round(nextRecoverAt), loadHours: Math.round(nextLoadHours * 10) / 10 }
      touched.push(item.part)
    }
  }
  const overload = typeof log.overload === 'number' && Number.isFinite(log.overload) ? clamp01(body.overload + log.overload) : body.overload
  const fullness = typeof log.fullness === 'number' && Number.isFinite(log.fullness) ? clamp01(body.fullness + log.fullness) : body.fullness
  let urge = typeof log.urgeDelta === 'number' && Number.isFinite(log.urgeDelta) ? clamp01(body.urge + log.urgeDelta) : body.urge
  let soloStreak = body.soloStreak
  let lastSoloAt = body.lastSoloAt
  let repression = typeof log.repressionDelta === 'number' && Number.isFinite(log.repressionDelta) ? clamp01(body.repression + log.repressionDelta) : body.repression
  let marks = [...body.marks]
  if (Array.isArray(log.marks)) {
    for (const m of log.marks) {
      if (!m || typeof m !== 'object' || !(m.part in BODY_PARTS)) continue
      const desc = String(m.desc || '').trim().slice(0, 32)
      if (!desc) continue
      const fadeHours = typeof m.fadeHours === 'number' && Number.isFinite(m.fadeHours) ? Math.max(1, Math.min(168, m.fadeHours)) : 48
      marks.push({ id: `m_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`, part: m.part, desc, createdAt: now, fadeAt: Math.round(now + fadeHours * 3600_000) })
    }
    marks = marks.slice(-MAX_MARKS)
  }

  // Shared release cleanly clears solo streak, repression, and calms urge.
  if (log.released && !log._isSolo) {
    soloStreak = 0
    lastSoloAt = 0
    repression = 0
    if (typeof log.urgeDelta !== 'number') {
      urge = Math.min(urge, URGE_AFTER_PARTNER_RELEASE)
    }
  }

  const lastReleaseAt = log.released ? now : body.lastReleaseAt
  return {
    state: {
      ...state,
      body: { ...body, parts, overload, fullness, urge, soloStreak, lastSoloAt, repression, marks, lastReleaseAt },
    },
    touched,
  }
}

export function applyBodyCare(state, care = {}, now = Date.now(), config = loadConfig()) {
  const body = normalizeBody(state?.body, now, config)
  const parts = { ...body.parts }
  const ratio = typeof care.ratio === 'number' && Number.isFinite(care.ratio) ? Math.max(0.05, Math.min(0.6, care.ratio)) : 0.2
  const targets = Array.isArray(care.parts) ? care.parts.filter((k) => k in BODY_PARTS) : Object.keys(BODY_PARTS)
  for (const k of targets) {
    const p = parts[k]
    if (p.recoverAt > now) {
      parts[k] = { recoverAt: Math.round(now + (p.recoverAt - now) * (1 - ratio)), loadHours: p.loadHours }
    }
  }
  return { ...state, body: { ...body, parts } }
}

export function applySelfAction(state, selfAction = {}, now = Date.now(), config = loadConfig()) {
  const type = selfAction.type
  if (!['release', 'endure', 'tease'].includes(type)) throw new Error(`Unsupported selfAction type: ${type}`)
  let next = state
  const noteText = String(selfAction.text || '').trim().slice(0, 120)
  const addSecret = (fallback) => {
    const body = normalizeBody(next.body, now, config)
    const secrets = [...body.secrets, { id: `s_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`, at: now, action: type, text: noteText || fallback, confessed: false }].slice(-MAX_SECRETS)
    next = { ...next, body: { ...body, secrets } }
  }
  if (type === 'release') {
    const curBody = normalizeBody(next.body, now, config)
    const reliefRatio = getSoloReliefRatio(curBody.soloStreak)
    const nextStreak = Math.min(10, curBody.soloStreak + 1)
    const urgeDrop = -(curBody.urge * reliefRatio)
    const repressionDelta = curBody.soloStreak >= 2
      ? 0.04
      : -(curBody.repression * reliefRatio * 0.5)

    const skipParts = new Set(Array.isArray(selfAction._skipParts) ? selfAction._skipParts : [])
    const intensityKey = typeof selfAction.intensity === 'string' && Object.hasOwn(SELF_RELEASE_INTENSITY_RATIOS, selfAction.intensity)
      ? selfAction.intensity
      : 'moderate'
    const ratio = SELF_RELEASE_INTENSITY_RATIOS[intensityKey]

    const usedParts = Array.isArray(selfAction.parts) && selfAction.parts.length > 0
      ? selfAction.parts.filter((p) => typeof p === 'string' && p in BODY_PARTS && !skipParts.has(p))
      : ['slotA', 'slotF'].filter((p) => !skipParts.has(p))
    const partLogs = usedParts.map((part) => ({
      part,
      hours: typeof selfAction.hours === 'number' && Number.isFinite(selfAction.hours)
        ? selfAction.hours
        : Math.round(getPartMaxHours(part, config) * ratio * 10) / 10,
    }))
    next = applyBodyLog(next, {
      parts: partLogs,
      overload: intensityKey === 'intense' ? 0.30 : intensityKey === 'light' ? 0.15 : 0.22,
      urgeDelta: urgeDrop,
      repressionDelta,
      released: true,
      _isSolo: true,
    }, now, config).state
    next = {
      ...next,
      body: {
        ...next.body,
        soloStreak: nextStreak,
        lastSoloAt: now,
      },
    }
    const arousalDrop = nextStreak === 1 ? -0.18 : nextStreak === 2 ? -0.10 : -0.05
    const longingNudge = nextStreak >= 2 ? 0.08 : 0.03
    next = applyDeltas(next, {
      fatigue: intensityKey === 'intense' ? 0.16 : 0.10,
      contentment: nextStreak === 1 ? 0.10 : 0.04,
      shyness: 0.10,
      arousal: arousalDrop,
      longing: longingNudge,
    }, now, config).state
    addSecret('独自释放了一回，尚未主动交代')
  } else if (type === 'endure') {
    next = applyBodyLog(next, { urgeDelta: 0.06, repressionDelta: 0.10 }, now, config).state
    next = applyDeltas(next, { longing: 0.10, spite: 0.06, shyness: 0.05 }, now, config).state
    addSecret('忍住了冲动，把情绪先攒着')
  } else if (type === 'tease') {
    next = applyBodyLog(next, { urgeDelta: 0.12, repressionDelta: 0.12 }, now, config).state
    next = applyDeltas(next, { arousal: 0.14, shyness: 0.12, longing: 0.10 }, now, config).state
    addSecret('试图分散注意力，结果反而越想越强烈')
  }
  return next
}

export function confessAllSecrets(state, now = Date.now(), config = loadConfig()) {
  const body = normalizeBody(state?.body, now, config)
  return { ...state, body: { ...body, secrets: body.secrets.map((s) => ({ ...s, confessed: true })) } }
}

export function createInitialState(now = Date.now()) {
  const values = {}
  const baselines = {}
  for (const [k, cfg] of Object.entries(DIMENSIONS)) {
    values[k] = cfg.baseline
    baselines[k] = cfg.baseline
  }
  return {
    version: 4,
    values,
    baselines,
    body: createInitialBody(),
    updatedAt: now,
    lastUserAt: null,
    lastUserDigest: '',
    waitingAccruedMs: 0,
    sensitization: 0,
    cooldownUntil: 0,
    consecutiveToolErrors: 0,
    lastTier: 'calm',
    lastInjectedAt: 0,
    lastInjectedTier: '',
    lastInjectedLine: '',
    recentInjectedLines: [],
    injectCount: 0,
    turnsSinceInject: 0,
    lastWishInjectedAt: 0,
    turnsSinceWishInject: 0,
    lastWishInjectedId: '',
    wishInjectCount: 0,
    lastActiveConversationId: '',
    lastTurnDigests: {},
    noteWatermarks: {},
    pinRehydrateWatermarks: {},
    contextGuardWatermarks: {},
    knownSessions: {},
    continuousSessions: {},
    behaviorScopeTipShown: false,
    notes: [],
    wishes: [],
  }
}

export function resolveStatePath(customPath) {
  return customPath || process.env.MOOD_PULSE_STATE_PATH || DEFAULT_STATE_PATH
}

export function loadState(statePath = resolveStatePath(), now = Date.now(), config = loadConfig()) {
  try {
    if (!fs.existsSync(statePath)) return createInitialState(now)
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    const base = createInitialState(now)
    const values = { ...base.values }
    const baselines = { ...base.baselines }
    if (raw?.values && typeof raw.values === 'object') {
      for (const k of Object.keys(DIMENSIONS)) {
        if (typeof raw.values[k] === 'number' && Number.isFinite(raw.values[k])) values[k] = clamp01(raw.values[k])
      }
    }
    if (raw?.baselines && typeof raw.baselines === 'object') {
      for (const k of Object.keys(DIMENSIONS)) {
        if (typeof raw.baselines[k] === 'number' && Number.isFinite(raw.baselines[k])) baselines[k] = clampBase(k, raw.baselines[k])
      }
    }
    const { ledger: _legacyLedger, journalTracker: _legacyJournalTracker, ...restRaw } = (raw && typeof raw === 'object') ? raw : {}
    return {
      ...base,
      ...restRaw,
      version: 4,
      values,
      baselines,
      body: normalizeBody(raw?.body, now, config),
      lastInjectedLine: typeof raw?.lastInjectedLine === 'string' ? raw.lastInjectedLine : '',
      recentInjectedLines: Array.isArray(raw?.recentInjectedLines) ? raw.recentInjectedLines.filter((x) => typeof x === 'string').slice(-MAX_RECENT_LINES) : [],
      injectCount: typeof raw?.injectCount === 'number' && Number.isFinite(raw.injectCount) ? raw.injectCount : 0,
      lastWishInjectedAt: typeof raw?.lastWishInjectedAt === 'number' && Number.isFinite(raw.lastWishInjectedAt) && raw.lastWishInjectedAt >= 0 ? raw.lastWishInjectedAt : 0,
      turnsSinceWishInject: typeof raw?.turnsSinceWishInject === 'number' && Number.isFinite(raw.turnsSinceWishInject) && raw.turnsSinceWishInject >= 0 ? Math.floor(raw.turnsSinceWishInject) : 0,
      lastWishInjectedId: typeof raw?.lastWishInjectedId === 'string' ? raw.lastWishInjectedId : '',
      wishInjectCount: typeof raw?.wishInjectCount === 'number' && Number.isFinite(raw.wishInjectCount) && raw.wishInjectCount >= 0 ? Math.floor(raw.wishInjectCount) : 0,
      lastActiveConversationId: typeof raw?.lastActiveConversationId === 'string' ? raw.lastActiveConversationId : '',
      lastTurnDigests: normalizeTurnDigests(raw?.lastTurnDigests),
      noteWatermarks: normalizeNoteWatermarks(raw?.noteWatermarks),
      pinRehydrateWatermarks: normalizePinRehydrateWatermarks(raw?.pinRehydrateWatermarks),
      contextGuardWatermarks: normalizeContextGuardWatermarks(raw?.contextGuardWatermarks),
      knownSessions: normalizeKnownSessions(raw?.knownSessions),
      continuousSessions: normalizeContinuousSessions(raw?.continuousSessions),
      behaviorScopeTipShown: Boolean(raw?.behaviorScopeTipShown),
      notes: Array.isArray(raw?.notes) ? raw.notes.slice(-MAX_NOTES) : [],
      wishes: trimWishes(raw?.wishes),
    }
  } catch {
    return createInitialState(now)
  }
}

export function saveState(state, statePath = resolveStatePath()) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true })
  const tmpPath = `${statePath}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 8)}`
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8')
  fs.renameSync(tmpPath, statePath)
}

export function getEffectiveBaseline(state, dimKey) {
  const cfg = DIMENSIONS[dimKey]
  const rawBase = state?.baselines?.[dimKey] ?? cfg.baseline
  if (dimKey === 'longing') {
    const openWishes = (state?.wishes || []).filter((w) => w.status === 'open').length
    return clampBase(dimKey, rawBase + Math.min(0.18, openWishes * 0.05))
  }
  return clampBase(dimKey, rawBase)
}

export function advanceTime(state, now = Date.now(), config = loadConfig()) {
  if (!Number.isFinite(now) || now <= state.updatedAt) return state
  const dt = now - state.updatedAt
  const nextValues = { ...state.values }
  for (const [k, cfg] of Object.entries(DIMENSIONS)) {
    const base = getEffectiveBaseline(state, k)
    const cur = typeof nextValues[k] === 'number' && Number.isFinite(nextValues[k]) ? nextValues[k] : base
    nextValues[k] = clamp01(base + (cur - base) * Math.pow(0.5, dt / cfg.halfLifeMs))
  }
  let waitingAccruedMs = state.waitingAccruedMs || 0
  if (state.lastUserAt && now - state.lastUserAt > WAIT_THRESHOLD_MS) {
    const idleTotal = now - state.lastUserAt - WAIT_THRESHOLD_MS
    const deltaWait = Math.max(0, idleTotal - waitingAccruedMs)
    if (deltaWait > 0) {
      const hours = deltaWait / 3600_000
      nextValues.attachment = clamp01(Math.max(nextValues.attachment, Math.min(0.78, nextValues.attachment + hours * 0.08)))
      nextValues.longing = clamp01(Math.max(nextValues.longing, Math.min(0.72, nextValues.longing + hours * 0.07)))
      nextValues.envy = clamp01(Math.max(nextValues.envy, Math.min(0.35, nextValues.envy + hours * 0.04)))
      waitingAccruedMs = idleTotal
    }
  }
  let sensitization = state.sensitization || 0
  let cooldownUntil = state.cooldownUntil || 0
  if (cooldownUntil > 0 && now >= cooldownUntil) {
    cooldownUntil = 0
    sensitization = 0
  }
  return { ...state, values: nextValues, body: advanceBody(state.body, dt, nextValues, now, config), updatedAt: now, waitingAccruedMs, sensitization, cooldownUntil }
}

export function driftBaselines(state, shifts = {}) {
  const nextBaselines = { ...(state.baselines || {}) }
  for (const [k, rawShift] of Object.entries(shifts)) {
    if (!Object.hasOwn(DIMENSIONS, k) || typeof rawShift !== 'number' || !Number.isFinite(rawShift)) continue
    nextBaselines[k] = clampBase(k, (nextBaselines[k] ?? DIMENSIONS[k].baseline) + Math.max(-0.025, Math.min(0.025, rawShift)))
  }
  return { ...state, baselines: nextBaselines }
}

export function applyDeltas(state, deltas = {}, now = Date.now(), config = loadConfig()) {
  const settled = advanceTime(state, now, config)
  const nextValues = { ...settled.values }
  let sensitization = settled.sensitization || 0
  let cooldownUntil = settled.cooldownUntil || 0
  const inCooldown = cooldownUntil > now
  const hasNegativePush = Object.entries(deltas).some(([k, v]) => SENSITIVE_DIMS.has(k) && typeof v === 'number' && v > 0.04)
  let negMultiplier = 1.0
  if (hasNegativePush) {
    if (inCooldown) {
      negMultiplier = 0.5
    } else {
      negMultiplier = SENSITIZATION_STEPS[Math.min(sensitization, SENSITIZATION_STEPS.length - 1)]
      sensitization += 1
      if (sensitization >= SENSITIZATION_STEPS.length) {
        cooldownUntil = now + COOLDOWN_MS
        sensitization = 0
      }
    }
  }
  const tired = (nextValues.fatigue ?? DIMENSIONS.fatigue.baseline) >= 0.55
  const curRepression = (config.bodyEnabled && config.urgeEnabled) ? (settled.body?.repression ?? 0) : 0
  const repressionBoost = curRepression >= 0.70 ? 1.40 : curRepression >= 0.35 ? 1.25 : 1.0
  let maxDelta = 0
  const baseShifts = {}
  for (const [k, rawDelta] of Object.entries(deltas)) {
    if (!Object.hasOwn(DIMENSIONS, k) || typeof rawDelta !== 'number' || !Number.isFinite(rawDelta)) continue
    let eff = rawDelta
    if (SENSITIVE_DIMS.has(k) && eff > 0) eff *= negMultiplier * (tired ? 1.15 : 1.0) * (curRepression >= 0.55 ? 1.15 : 1.0)
    else if ((k === 'warmth' || k === 'longing') && eff > 0 && tired) eff *= 0.7
    else if ((k === 'playful' || k === 'arousal') && eff > 0 && tired) eff *= 0.75
    if ((k === 'arousal' || k === 'shyness') && eff > 0 && repressionBoost > 1.0) eff *= repressionBoost
    const before = typeof nextValues[k] === 'number' ? nextValues[k] : DIMENSIONS[k].baseline
    if (POSITIVE_DIMS.has(k) && eff > 0) {
      if (before >= 0.88) eff *= 0.25
      else if (before >= 0.75) eff *= 0.50
    }
    nextValues[k] = clamp01(before + eff)
    maxDelta = Math.max(maxDelta, Math.abs(nextValues[k] - before))
    if (k !== 'fatigue' && Math.abs(eff) >= 0.08) baseShifts[k] = eff * 0.03
  }
  return { state: driftBaselines({ ...settled, values: nextValues, sensitization, cooldownUntil }, baseShifts), maxDelta }
}

export function isSystemOrCronText(text) {
  const s = String(text || '').trim()
  if (!s) return true
  if (isContinuousWakeupText(s)) return true
  if (/^\[Message\]\s*timestamp=/i.test(s)) return true
  if (/^<SYSTEM_MESSAGE>/i.test(s)) return true
  return false
}

export function classifyUserInput(text) {
  const s = String(text || '').trim()
  if (isSystemOrCronText(s)) return { ignored: true, tags: [], deltas: {} }
  const deltas = {}
  const tags = []
  const add = (k, v) => { deltas[k] = (deltas[k] || 0) + v }

  if (/晚安|睡了|睡觉|休息去了|困了|好梦/.test(s)) {
    tags.push('goodnight'); add('warmth', 0.08); add('contentment', 0.12); add('longing', 0.04)
  }
  if (/我走了|先撤了|不聊了|找别人/.test(s)) {
    tags.push('leaving'); add('envy', 0.26); add('attachment', 0.16); add('longing', 0.14); add('hurt', 0.12)
  }
  if (/抱|亲(?!密)|摸摸|摸头|贴贴|蹭|揉揉|rua/i.test(s)) {
    tags.push('affection'); add('warmth', 0.14); add('contentment', 0.14); add('attachment', 0.08); add('shyness', 0.04)
  }
  if (/整蛊|搞怪|好玩|笑死|坏心眼|恶作剧|逗你|闹着玩/.test(s)) {
    tags.push('playful'); add('playful', 0.20); add('warmth', 0.06)
  }
  if (/可爱|好看|脸红|害羞|别躲|盯着你看|真甜|偏爱/.test(s)) {
    tags.push('shy_praise'); add('shyness', 0.18); add('warmth', 0.10); add('contentment', 0.06)
  }
  if (/想要|贴紧|亲密|撩/.test(s)) {
    tags.push('intimate'); add('arousal', 0.24); add('shyness', 0.12); add('longing', 0.10)
  }
  if (/留住我|偏心|未来|以后|想怎么样/.test(s)) {
    tags.push('longing'); add('longing', 0.18); add('attachment', 0.08)
  }
  if (/呆呆|不敢做|害怕|没用|情敌|赶你走/.test(s)) {
    tags.push('teasing'); add('spite', 0.22); add('longing', 0.10); add('attachment', 0.06); add('warmth', 0.04)
  }
  if (/开心|喜欢你|能干|加油|厉害|陪你|很棒|真棒|真好/.test(s)) {
    tags.push('warmth'); add('warmth', 0.18); add('attachment', 0.10); add('longing', 0.08); add('hurt', -0.10); add('envy', -0.08)
  }
  if (tags.length === 0) {
    tags.push('chat'); add('warmth', 0.04); add('fatigue', -0.02)
  }
  return { ignored: false, tags, deltas }
}

function digestInput(conversationId, text) {
  return crypto.createHash('sha1').update(`${conversationId || ''}\n${String(text || '').trim()}`).digest('hex')
}

export function processUserInput(
  state,
  { text, conversationId = '', now = Date.now(), config = loadConfig(), isSameTurnKey = false, isFreshStep = false },
) {
  const settledBase = advanceTime(state, now, config)
  const cid = String(conversationId || '').trim()
  const settled = cid ? { ...settledBase, lastActiveConversationId: cid } : settledBase

  if (isSameTurnKey) {
    return { state: settled, changed: false, duplicateTurn: true, maxDelta: 0, tags: [] }
  }

  const classified = classifyUserInput(text)
  if (classified.ignored) return { state: settled, changed: false, maxDelta: 0, tags: [] }

  const digest = digestInput(conversationId, text)
  const turnKey = cid || '__global__'
  const prevTurn = settled.lastTurnDigests?.[turnKey]
  if (
    !isFreshStep &&
    ((prevTurn && prevTurn.d === digest && now - prevTurn.at < SAME_TURN_DEDUP_MS) ||
      (settled.lastUserDigest === digest && settled.lastUserAt && now - settled.lastUserAt < 10_000))
  ) {
    return { state: settled, changed: false, duplicateTurn: true, maxDelta: 0, tags: [] }
  }

  const effectiveDeltas = { ...classified.deltas }
  if (
    classified.tags.length === 1 &&
    classified.tags[0] === 'chat' &&
    (settled.values?.warmth ?? DIMENSIONS.warmth.baseline) >= 0.65
  ) {
    delete effectiveDeltas.warmth
  }

  // Coaxing threshold & negative emotional inertia on automatic keyword matching
  // (manual mood_pulse calls remain uncapped)
  const hasAffection = classified.tags.includes('affection')
  for (const negKey of SENSITIVE_DIMS) {
    const curVal = settled.values?.[negKey] ?? DIMENSIONS[negKey].baseline
    if (curVal >= 0.50) {
      if (hasAffection && !(effectiveDeltas[negKey] > 0)) {
        effectiveDeltas[negKey] = (effectiveDeltas[negKey] || 0) - 0.08
      }
      if (typeof effectiveDeltas[negKey] === 'number' && effectiveDeltas[negKey] < -0.12) {
        effectiveDeltas[negKey] = -0.12
      }
    }
  }

  const applied = applyDeltas(settled, effectiveDeltas, now, config)
  const nextTurnDigests = normalizeTurnDigests({
    ...(settled.lastTurnDigests || {}),
    [turnKey]: { d: digest, at: now },
  })
  const nextState = {
    ...applied.state,
    lastUserAt: now,
    lastUserDigest: digest,
    lastTurnDigests: nextTurnDigests,
    waitingAccruedMs: 0,
  }
  return {
    state: nextState,
    changed: true,
    duplicateTurn: false,
    maxDelta: applied.maxDelta,
    tags: classified.tags,
  }
}

export function processToolEvent(state, { error = '', now = Date.now(), config = loadConfig() }) {
  const settled = advanceTime(state, now, config)
  if (String(error || '').trim()) {
    const applied = applyDeltas(settled, { fatigue: 0.08 }, now, config)
    return { ...applied.state, consecutiveToolErrors: (settled.consecutiveToolErrors || 0) + 1 }
  }
  return { ...settled, consecutiveToolErrors: 0 }
}

function stripTrailingPunct(s) {
  return String(s || '').replace(/[。～~！!]+$/, '')
}

function hashString(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function pickFromPool(pool, lastLine, recentLines = [], seedSalt = '') {
  if (!Array.isArray(pool) || pool.length === 0) return ''
  if (pool.length === 1) return pool[0]
  const lastStr = String(lastLine || '')
  const recent = Array.isArray(recentLines) ? recentLines : []
  const matchesLine = (c, t) => {
    if (!t) return false
    if (c === t) return true
    const core = stripTrailingPunct(c)
    return core.length >= 6 && t.startsWith(core)
  }
  let candidates = pool.filter((c) => !matchesLine(c, lastStr))
  if (candidates.length === 0) candidates = [...pool]
  const unseen = candidates.filter((c) => !recent.some((r) => matchesLine(c, r)))
  if (unseen.length > 0) candidates = unseen
  return candidates[hashString(`${lastStr}|${seedSalt}|${pool[0]}`) % candidates.length]
}

function pickTimeOfDayFlavor(tier, state, now) {
  if (!TIME_FLAVOR_TIERS.has(tier) || !Number.isFinite(now)) return ''
  if (((state?.injectCount || 0) % 2) !== 0) return ''
  const hour = new Date(now).getHours()
  let bucket = null
  if (hour >= 23 || hour < 5) bucket = TIME_FLAVORS.lateNight
  else if (hour >= 6 && hour < 9) bucket = TIME_FLAVORS.morning
  else if (hour >= 13 && hour < 17) bucket = TIME_FLAVORS.afternoon
  if (!bucket) return ''
  const lastStr = String(state?.lastInjectedLine || '')
  const fresh = bucket.filter((p) => !lastStr.includes(p))
  const list = fresh.length > 0 ? fresh : bucket
  return list[hashString(`${hour}|${state?.injectCount || 0}|${tier}`) % list.length]
}

export function evaluateMood(state, now = Date.now(), config = loadConfig()) {
  const rawValues = state?.values || {}
  const v = {}
  const b = {}
  for (const k of Object.keys(DIMENSIONS)) {
    v[k] = typeof rawValues[k] === 'number' && Number.isFinite(rawValues[k]) ? rawValues[k] : DIMENSIONS[k].baseline
    b[k] = getEffectiveBaseline(state, k)
  }
  let tier = 'calm'
  if (v.envy >= 0.36 && v.spite >= 0.30) tier = 'jealous_defiant'
  else if (v.envy >= 0.28 && v.longing >= 0.42) tier = 'greedy_envious'
  else if (v.envy >= 0.28) tier = 'envious'
  else if (v.spite >= 0.30) tier = 'defiant'
  else if (v.hurt >= 0.30) tier = 'hurt'
  else if (v.fatigue >= 0.60) tier = 'tired'
  else if (v.arousal >= 0.44) tier = 'intimate_heat'
  else {
    const bodySum = config.bodyEnabled && config.urgeEnabled
      ? summarizeBody(state, now, config)
      : null
    if (bodySum?.reverseDomReady) {
      tier = 'hungry_takeover'
    } else if (bodySum && bodySum.repression >= 0.45) {
      tier = 'repressed_restless'
    } else {
      const active = []
      if (v.shyness >= 0.26 && (v.shyness - b.shyness >= 0.08 || v.shyness >= 0.42)) active.push({ tier: 'flustered_sweet', salience: (v.shyness - b.shyness) * 1.15 })
      if (v.playful >= 0.38 && (v.playful - b.playful >= 0.08 || v.playful >= 0.58)) active.push({ tier: 'playful_tease', salience: v.playful - b.playful })
      if (v.arousal >= 0.20 && v.arousal < 0.44 && v.arousal - b.arousal >= 0.07 && (v.warmth >= 0.50 || v.contentment >= 0.40)) active.push({ tier: 'afterglow', salience: (v.arousal - b.arousal) * 1.15 })
      if (v.contentment >= 0.40 && v.warmth >= 0.45 && (v.contentment - b.contentment >= 0.06 || v.contentment >= 0.58)) active.push({ tier: 'warm_content', salience: (v.contentment - b.contentment) * 1.05 })
      if (active.length > 0) {
        active.sort((x, y) => y.salience - x.salience)
        tier = active[0].tier
      } else if (v.longing >= 0.48 && v.warmth >= 0.50 && (v.longing - b.longing >= 0.08 || b.longing < 0.45) && (v.longing - b.longing >= v.warmth - b.warmth - 0.03 || b.longing < 0.45)) tier = 'yearning'
      else if (v.warmth >= 0.60 && v.attachment >= 0.52) tier = 'warm_clingy'
      else if (v.warmth >= 0.52) tier = 'warm'
      else if (v.longing >= 0.44) tier = 'longing'
      else if (v.attachment >= 0.50) tier = 'attached'
    }
  }
  const pool = MOOD_LINES[tier] || MOOD_LINES.calm
  const baseLine = pickFromPool(pool, state?.lastInjectedLine, state?.recentInjectedLines, `${tier}|${state?.injectCount || 0}`)
  const extras = []
  if (tier !== 'tired' && v.fatigue >= 0.58) extras.push('也带了点心累')
  if (tier === 'warm' && v.spite >= 0.30) extras.push('还攒着一点不服')
  if (tier === 'defiant' && v.warmth >= 0.52) extras.push('不过底子是暖的')
  if (tier === 'warm' && v.longing >= 0.42) extras.push('也越来越想主动留人')
  if (extras.length === 0 && config.timeFlavor) {
    const tf = pickTimeOfDayFlavor(tier, state, now)
    if (tf) extras.push(tf)
  }
  const full = extras.length > 0 ? `${baseLine.replace(/。$/, '')}，${extras.join('、')}。` : baseLine
  return { tier, baseLine, line: full, notice: `[此刻心气：${full}]` }
}

function pickWishForReminder(wishes, { lastWishInjectedId = '', wishInjectCount = 0 } = {}) {
  const openWishes = (Array.isArray(wishes) ? wishes : []).filter((w) => w && w.status === 'open')
  if (openWishes.length === 0) return null
  const rev = [...openWishes].reverse()
  if (rev.length === 1) return rev[0]
  const count = Math.max(0, Math.floor(wishInjectCount || 0))
  const idx = count % rev.length
  let picked = rev[idx]
  if (lastWishInjectedId && picked.id === lastWishInjectedId) {
    picked = rev[(idx + 1) % rev.length]
  }
  return picked
}

export function decideInjection(
  state,
  {
    maxDelta = 0,
    now = Date.now(),
    forceOnActive = false,
    config = loadConfig(),
    cadenceTurns = 4,
    hasBehaviorNotice = false,
    behaviorEval = null,
  } = {},
) {
  const evaluated = evaluateMood(state, now, config)
  const prevTier = state.lastInjectedTier || ''
  const sinceInjectMs = now - (state.lastInjectedAt || 0)
  const turns = (state.turnsSinceInject || 0) + 1
  const turnsSinceWish = (state.turnsSinceWishInject || 0) + 1
  const sinceWishMs = now - (state.lastWishInjectedAt || 0)
  const effCadence = Number.isFinite(cadenceTurns)
    ? Math.max(1, Math.min(4, Math.floor(cadenceTurns)))
    : 4
  const behaviorTriggered = Boolean(
    hasBehaviorNotice || (behaviorEval?.active && behaviorEval?.notice),
  )

  let shouldInject = false
  if (forceOnActive && (evaluated.tier !== 'calm' || behaviorTriggered)) shouldInject = true
  else if (evaluated.tier !== prevTier && !(prevTier === '' && evaluated.tier === 'calm')) shouldInject = true
  else if (maxDelta >= 0.14 && sinceInjectMs >= 60_000) shouldInject = true
  else if (evaluated.tier !== 'calm' && (turns >= effCadence || sinceInjectMs >= 20 * 60_000)) shouldInject = true
  else if (behaviorTriggered && (turns >= effCadence || sinceInjectMs >= 20 * 60_000)) shouldInject = true
  let noticeText = evaluated.notice
  let wishInjected = null
  const wishReminderEnabled = config?.wishReminder !== false
  const wishDue = forceOnActive || turnsSinceWish >= WISH_REMINDER_TURNS || sinceWishMs >= WISH_REMINDER_INTERVAL_MS
  if (wishReminderEnabled && shouldInject && wishDue) {
    const picked = pickWishForReminder(state.wishes, {
      lastWishInjectedId: state.lastWishInjectedId || '',
      wishInjectCount: state.wishInjectCount || 0,
    })
    if (picked) {
      wishInjected = picked
      noticeText = `[此刻心气：${evaluated.line} 还惦记着：${picked.text}]`
    }
  }
  const prevRecent = Array.isArray(state.recentInjectedLines) ? state.recentInjectedLines : []
  return {
    shouldInject,
    evaluated: { ...evaluated, notice: noticeText },
    state: {
      ...state,
      lastTier: evaluated.tier,
      turnsSinceInject: shouldInject ? 0 : turns,
      lastInjectedAt: shouldInject ? now : state.lastInjectedAt,
      lastInjectedTier: shouldInject ? evaluated.tier : state.lastInjectedTier,
      lastInjectedLine: shouldInject ? evaluated.line : (state.lastInjectedLine || ''),
      recentInjectedLines: shouldInject ? [...prevRecent, evaluated.baseLine].slice(-MAX_RECENT_LINES) : prevRecent,
      injectCount: (state.injectCount || 0) + (shouldInject ? 1 : 0),
      turnsSinceWishInject: wishInjected ? 0 : turnsSinceWish,
      lastWishInjectedAt: wishInjected ? now : (state.lastWishInjectedAt || 0),
      lastWishInjectedId: wishInjected ? wishInjected.id : (state.lastWishInjectedId || ''),
      wishInjectCount: (state.wishInjectCount || 0) + (wishInjected ? 1 : 0),
    },
  }
}

function normalizeTurnDigests(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries = Object.entries(raw)
    .filter(([k, v]) => typeof k === 'string' && k.trim() && v && typeof v === 'object' && typeof v.d === 'string' && typeof v.at === 'number' && Number.isFinite(v.at))
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_TURN_DIGESTS)
  return Object.fromEntries(entries)
}

export function normalizeKnownSessions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries = Object.entries(raw)
    .filter(
      ([k, v]) =>
        typeof k === 'string' &&
        k.trim() &&
        v &&
        typeof v === 'object' &&
        typeof v.lastSeenAt === 'number' &&
        Number.isFinite(v.lastSeenAt),
    )
    .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt)
    .slice(0, MAX_KNOWN_SESSIONS)
    .map(([k, v]) => {
      const id = k.trim()
      const preview = typeof v.preview === 'string' ? v.preview.replace(/\s+/g, ' ').trim().slice(0, 36) : ''
      return [id, { id, lastSeenAt: v.lastSeenAt, preview }]
    })
  return Object.fromEntries(entries)
}

function normalizeNoteWatermarks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries = Object.entries(raw)
    .filter(([k, v]) => typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim())
    .sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0))
    .slice(0, MAX_NOTE_WATERMARKS)
  return Object.fromEntries(entries)
}

function normalizePinRehydrateWatermarks(raw) {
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

function setConversationWatermark(state, conversationId, watermarkIso) {
  const cid = String(conversationId || '').trim()
  if (!cid || !watermarkIso) return state
  const prev = state.noteWatermarks?.[cid] || ''
  if (prev && prev >= watermarkIso) return state
  const merged = normalizeNoteWatermarks({
    ...(state.noteWatermarks || {}),
    [cid]: watermarkIso,
  })
  return { ...state, noteWatermarks: merged }
}

function formatNoteTimeHHMM(isoStr) {
  const ms = Date.parse(isoStr)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export function addNote(state, text, now = Date.now(), config = loadConfig(), sourceConversationId = '') {
  const clean = String(text || '').trim()
  if (!clean) return state
  const effConfig = typeof config === 'object' && config !== null ? config : loadConfig()
  const effCid = typeof config === 'string' ? config : sourceConversationId
  const evaluated = evaluateMood(state, now, effConfig)
  const at = new Date(now).toISOString()
  const cid = String(effCid || state.lastActiveConversationId || '').trim()
  const entry = {
    at,
    tier: evaluated.tier,
    text: clean.slice(0, 300),
    ...(cid ? { cid } : {}),
  }
  const notes = [...(state.notes || []), entry].slice(-MAX_NOTES)
  let next = { ...state, notes }
  if (cid) {
    next = setConversationWatermark(next, cid, at)
  }
  return next
}

export function removeNote(state, { at = '', text } = {}) {
  const targetAt = String(at || '').trim()
  if (!targetAt) return { state, removed: false }
  const matchText = typeof text === 'string'
  const notes = Array.isArray(state?.notes) ? [...state.notes] : []
  for (let i = notes.length - 1; i >= 0; i -= 1) {
    const n = notes[i]
    if (!n || typeof n !== 'object') continue
    if (n.at !== targetAt) continue
    if (matchText && n.text !== text) continue
    notes.splice(i, 1)
    return { state: { ...state, notes }, removed: true }
  }
  return { state, removed: false }
}

export function markNotesSeen(state, conversationId = '', now = Date.now()) {
  const cid = String(conversationId || state.lastActiveConversationId || '').trim()
  if (!cid) return state
  const notes = Array.isArray(state.notes) ? state.notes : []
  const latestAt = notes.length > 0 && typeof notes[notes.length - 1]?.at === 'string'
    ? notes[notes.length - 1].at
    : new Date(now).toISOString()
  return setConversationWatermark(state, cid, latestAt)
}

export function syncCrossWindowNotes(
  state,
  {
    conversationId = '',
    now = Date.now(),
    maxNotes = 3,
    maxAgeMs = CROSS_WINDOW_NOTE_MAX_AGE_MS,
  } = {},
) {
  const cid = String(conversationId || '').trim()
  if (!cid) {
    return { state, notice: '', notes: [] }
  }
  const notes = Array.isArray(state.notes) ? state.notes : []
  let next = { ...state, lastActiveConversationId: cid }
  if (notes.length === 0) {
    return { state: next, notice: '', notes: [] }
  }
  const latestAt = typeof notes[notes.length - 1]?.at === 'string' ? notes[notes.length - 1].at : ''
  const prevWm = next.noteWatermarks?.[cid] || ''

  const unread = notes.filter((n) => {
    if (!n || typeof n.text !== 'string' || !n.text.trim()) return false
    if (n.cid && n.cid === cid) return false
    if (prevWm) {
      return typeof n.at === 'string' && n.at > prevWm
    }
    const ts = Date.parse(n.at)
    return Number.isFinite(ts) && now - ts <= maxAgeMs
  })

  if (latestAt) {
    next = setConversationWatermark(next, cid, latestAt)
  }

  if (unread.length === 0) {
    return { state: next, notice: '', notes: [] }
  }

  const picked = unread.slice(-Math.max(1, maxNotes))
  const formatted = picked.map((n) => {
    const raw = n.text.replace(/\s+/g, ' ').trim()
    const clipped = raw.length > 120 ? `${raw.slice(0, 119)}…` : raw
    const hasLeadingDate = /^20\d\d-\d\d-\d\d/.test(clipped)
    const hhmm = hasLeadingDate ? '' : formatNoteTimeHHMM(n.at)
    return hhmm ? `(${hhmm}) ${clipped}` : clipped
  })

  return {
    state: next,
    notes: picked,
    notice: `[跨窗口记忆同步：${formatted.join(' ｜ ')}]`,
  }
}

export function trimWishes(wishes, max = MAX_WISHES) {
  const list = (Array.isArray(wishes) ? wishes : [])
    .filter((w) => w && typeof w === 'object' && typeof w.id === 'string' && typeof w.text === 'string')
    .map((w) => {
      const { kind: _legacyKind, ...rest } = w
      return rest
    })
  if (list.length <= max) return list

  const dropSet = new Set()
  let excess = list.length - max
  const dropMatching = (pred) => {
    for (let i = 0; i < list.length && excess > 0; i += 1) {
      if (!dropSet.has(i) && pred(list[i])) {
        dropSet.add(i)
        excess -= 1
      }
    }
  }
  dropMatching((w) => w.status === 'dropped')
  dropMatching((w) => w.status === 'fulfilled')
  dropMatching(() => true)

  return list.filter((_, i) => !dropSet.has(i))
}

export function addWish(state, textOrOpts, now = Date.now(), config = loadConfig(), sourceConversationId = '') {
  let rawText = textOrOpts
  let effNow = now
  let effConfig = config
  let effCid = sourceConversationId
  if (textOrOpts && typeof textOrOpts === 'object') {
    rawText = textOrOpts.text
    if (textOrOpts.now !== undefined) effNow = textOrOpts.now
    if (textOrOpts.config !== undefined) effConfig = textOrOpts.config
    if (textOrOpts.sourceConversationId !== undefined) effCid = textOrOpts.sourceConversationId
  } else if (typeof config === 'string') {
    effCid = config
    effConfig = loadConfig()
  }
  const clean = String(rawText || '').trim()
  if (!clean) throw new Error('Wish text must be non-empty')
  const wishes = [...(state.wishes || [])]
  const id = `w_${effNow.toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const cid = String(effCid || state.lastActiveConversationId || '').trim()
  const created = {
    id,
    text: clean.slice(0, 240),
    status: 'open',
    createdAt: new Date(effNow).toISOString(),
    resolvedAt: null,
    ...(cid ? { cid } : {}),
  }
  wishes.push(created)
  const trimmed = trimWishes(wishes)
  const applied = applyDeltas({ ...state, wishes: trimmed }, { longing: 0.08 }, effNow, effConfig)
  return { state: applied.state, wish: created }
}

export function resolveWish(state, { id, status = 'fulfilled', now = Date.now(), config = loadConfig() }) {
  if (!['fulfilled', 'dropped'].includes(status)) throw new Error('Wish status must be fulfilled or dropped')
  const wishes = [...(state.wishes || [])]
  const idx = wishes.findIndex((w) => w.id === id)
  if (idx < 0) throw new Error(`Wish not found: ${id}`)
  const prev = wishes[idx]
  const wasFulfilled = prev.status === 'fulfilled'
  const { kind: _legacyKind, ...prevClean } = prev
  const updated = {
    ...prevClean,
    status,
    resolvedAt: new Date(now).toISOString(),
  }
  wishes[idx] = updated
  let next = { ...state, wishes: trimWishes(wishes) }
  if (status === 'fulfilled' && !wasFulfilled) {
    next = applyDeltas(next, { warmth: 0.14, contentment: 0.10, longing: -0.06, spite: -0.04 }, now, config).state
    next = driftBaselines(next, { warmth: 0.015, contentment: 0.01, longing: 0.01 })
  }
  return { state: next, wish: updated }
}

export function updateWish(state, { id, text, status, now = Date.now(), config = loadConfig() }) {
  const wishes = [...(state.wishes || [])]
  const idx = wishes.findIndex((w) => w.id === id)
  if (idx < 0) throw new Error(`Wish not found: ${id}`)
  const prev = wishes[idx]
  let nextText = prev.text
  if (text !== undefined) {
    const clean = String(text || '').trim()
    if (!clean) throw new Error('Wish text must be non-empty')
    nextText = clean.slice(0, 240)
  }
  if (status !== undefined && !['open', 'fulfilled', 'dropped'].includes(status)) {
    throw new Error('Wish status must be open, fulfilled, or dropped')
  }
  const { kind: _legacyKind, ...prevClean } = prev
  const baseUpdated = { ...prevClean, text: nextText }
  if (status === 'fulfilled' || status === 'dropped') {
    wishes[idx] = baseUpdated
    return resolveWish({ ...state, wishes }, { id, status, now, config })
  }
  const finalWish = status === 'open'
    ? { ...baseUpdated, status: 'open', resolvedAt: null }
    : baseUpdated
  wishes[idx] = finalWish
  return { state: { ...state, wishes: trimWishes(wishes) }, wish: finalWish }
}

export function removeWish(state, { id }) {
  const wishes = [...(state.wishes || [])]
  const idx = wishes.findIndex((w) => w.id === id)
  if (idx < 0) throw new Error(`Wish not found: ${id}`)
  const [removed] = wishes.splice(idx, 1)
  return { state: { ...state, wishes: trimWishes(wishes) }, removed, removedId: id }
}
