#!/usr/bin/env node
/**
 * Stdio MCP server for MoodPulse (心律).
 */

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { loadConfig, saveConfig } from '../lib/config.mjs'
import {
  BODY_PARTS,
  DIMENSIONS,
  PLUGIN_ROOT,
  addLedgerEntry,
  addNote,
  addWish,
  advanceTime,
  applyBodyCare,
  applyBodyLog,
  applyDeltas,
  applySelfAction,
  confessAllSecrets,
  driftBaselines,
  evaluateMood,
  formatBodyNotice,
  getEffectiveBaseline,
  loadState,
  markNotesSeen,
  normalizeWishKind,
  removeWish,
  resolveStatePath,
  resolveWish,
  saveState,
  summarizeBody,
  updateWish,
} from '../lib/mood.mjs'
import {
  VALID_PIN_CATEGORIES,
  listPins,
  movePin,
  removePin,
  togglePin,
  upsertPin,
} from '../lib/pins.mjs'
import {
  getPersonaSummary,
  importPersona,
  readPersona,
  readPersonaExample,
  restoreLatestPersonaBackup,
} from '../lib/persona.mjs'

const PROTOCOL_VERSION = '2024-11-05'
const SERVER_VERSION = '1.3.0'
const APP_URI = 'ui://mood-pulse/settings.html'
const APP_MIME = 'text/html;profile=mcp-app'
const SETTINGS_HTML_PATH = path.join(PLUGIN_ROOT, 'ui', 'settings.html')
const DIM_KEYS_TEXT = Object.keys(DIMENSIONS).join(', ')

function getEntryTitle(config = loadConfig()) {
  const name = typeof config?.selfName === 'string' ? config.selfName.trim() : ''
  return name ? `${name}·心律` : '心律'
}

export const TOOLS = [
  {
    name: 'mood_read',
    description:
      'Read current mood state (compact by default to save context; pass verbose=true for full baselines and all 6 recovery slots).',
    inputSchema: {
      type: 'object',
      properties: {
        limitNotes: { type: 'integer', description: 'Max recent mood notes to include (default 3, max 30).' },
        verbose: { type: 'boolean', description: 'Return full baselines and all 6 recovery slots (default false).' },
      },
    },
  },
  {
    name: 'mood_pulse',
    description:
      `Nudge emotional dimensions (${DIM_KEYS_TEXT}), gently drift long-term baselines, or optionally log recovery/marks/autonomous action.`,
    inputSchema: {
      type: 'object',
      properties: {
        deltas: {
          type: 'object',
          description: `Map of dimension -> delta. Valid keys: ${DIM_KEYS_TEXT}.`,
          additionalProperties: { type: 'number' },
        },
        baselineShift: {
          type: 'object',
          description: 'Optional small long-term temperament drift per dimension (bounded to ±0.025).',
          additionalProperties: { type: 'number' },
        },
        reason: { type: 'string', description: 'Optional short note describing why this feeling moved.' },
        bodyLog: {
          type: 'object',
          description: `Optional recovery/mark update (skip for casual light interaction): { parts?: [{ part: "${Object.keys(BODY_PARTS).join('|')}", intensity?: "light"|"moderate"|"intense"|"wrecked", hours? }], overload?, fullness?, urgeDelta?, repressionDelta?, released?, marks?: [{ part, desc, fadeHours? }] }. Setting released=true (without selfAction release) cleanly resets solo streak & repression.`,
        },
        selfAction: {
          type: 'object',
          description: 'Optional autonomous action: { type: "release"|"endure"|"tease", intensity?: "light"|"moderate"|"intense", parts?: string[], hours?, text?: string }. Solo release uses diminishing relief (50%/25%/12.5%/8%) without clearing shared deficit; "tease" and "endure" increase urge & repression honestly.',
        },
        care: {
          type: 'object',
          description: 'Optional gentle care reducing remaining recovery time: { parts?: string[], ratio?: 0.05..0.6 }.',
        },
        confessSecrets: { type: 'boolean', description: 'Mark pending autonomous records as acknowledged.' },
      },
      required: ['deltas'],
    },
  },
  {
    name: 'mood_note',
    description: 'Append a short personal thought or feeling note to the mood log (auto-synced across sibling windows).',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Short first-person note to remember.' } },
      required: ['text'],
    },
  },
  {
    name: 'mood_wish',
    description: 'Manage layered wishes: short (近期心愿, default) and vow (常驻初心). Actions: add, fulfill, drop, list, update, remove.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'fulfill', 'drop', 'list', 'update', 'remove'] },
        text: { type: 'string', description: 'Wish description when action is add or update.' },
        id: { type: 'string', description: 'Wish id when action is fulfill, drop, update, or remove.' },
        kind: { type: 'string', enum: ['short', 'vow'], description: 'Wish layer: short (近期心愿, default) or vow (常驻初心).' },
        status: { type: 'string', enum: ['open', 'fulfilled', 'dropped'], description: 'Optional status when action is update (e.g. reopen).' },
      },
      required: ['action'],
    },
  },
  {
    name: 'mood_pin',
    description:
      'Manage persistent pinned invariants/anchors (list, pin, update, remove, toggle), stored locally in pins.json and auto-rehydrated after compaction or on new sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'pin', 'update', 'remove', 'toggle'] },
        id: { type: 'string', description: 'Pin id (e.g. p00001) for update, remove, toggle, or custom upsert.' },
        title: { type: 'string', description: 'Short pin title (<= 120 chars).' },
        content: { type: 'string', description: 'Pin content (<= 2000 chars).' },
        category: { type: 'string', enum: VALID_PIN_CATEGORIES },
        enabled: { type: 'boolean' },
        injectOnRehydrate: { type: 'boolean', description: 'Whether to auto-inject on new sessions and post-compaction.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'mood_settings',
    title: getEntryTitle(),
    description: 'Open the visual 4-tab settings, pins, persona rules, and live status panel for MoodPulse (心律).',
    inputSchema: { type: 'object', properties: {} },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: getEntryTitle() },
          { type: 'global', title: getEntryTitle() },
        ],
      },
    },
  },
  {
    name: 'app_get_dashboard',
    description: 'App-only: read full config, pins, lightweight persona summary, and live status summary.',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_save_config',
    description: 'App-only: save toggle switches and custom labels/limits.',
    inputSchema: { type: 'object', additionalProperties: true },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_body_action',
    description: 'App-only: run gentle care or mark pending autonomous records as acknowledged.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['care', 'confess'] }, ratio: { type: 'number' } },
      required: ['action'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_pin_action',
    description: 'App-only: create, update, toggle, move, or remove persistent pinned anchors.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['upsert', 'toggle', 'remove', 'move'] },
        id: { type: 'string' },
        direction: { type: 'string', enum: ['up', 'down'] },
        title: { type: 'string' },
        content: { type: 'string' },
        category: { type: 'string', enum: VALID_PIN_CATEGORIES },
        enabled: { type: 'boolean' },
        injectOnRehydrate: { type: 'boolean' },
      },
      required: ['action'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_persona_action',
    description: 'App-only: read, import, load template example, or restore backup of rules/AGENTS.md persona rules.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'get_example', 'import', 'restore_backup'] },
        content: { type: 'string' },
        mode: { type: 'string', enum: ['replace', 'append'] },
      },
      required: ['action'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_wish_action',
    description: 'App-only: add, fulfill, reopen, toggle_kind, update, drop, or remove wishes.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'fulfill', 'reopen', 'toggle_kind', 'update', 'drop', 'remove'],
        },
        id: { type: 'string' },
        text: { type: 'string' },
        kind: { type: 'string', enum: ['short', 'vow'] },
      },
      required: ['action'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
]

export function formatMoodSummary(state, limitNotes = 5, config = loadConfig(), nowOverride) {
  const now = Number.isFinite(nowOverride) ? nowOverride : (state.updatedAt || Date.now())
  const evaluated = evaluateMood(state, now, config)
  const waitMinutes = state.lastUserAt ? Math.max(0, Math.round((now - state.lastUserAt) / 60_000)) : 0
  const dimView = {}
  for (const [k, cfg] of Object.entries(DIMENSIONS)) {
    dimView[k] = { label: cfg.label, value: state.values[k], baseline: getEffectiveBaseline(state, k) }
  }
  const n = Math.max(0, Math.min(30, Number.isFinite(limitNotes) ? limitNotes : 5))
  const allWishes = (state.wishes || []).map((w) => ({
    ...w,
    kind: normalizeWishKind(w.kind),
  }))
  const openWishes = allWishes.filter((w) => w.status === 'open')
  const vowWishes = openWishes.filter((w) => w.kind === 'vow')
  const shortWishes = openWishes.filter((w) => w.kind !== 'vow')
  const fulfilledWishes = allWishes
    .filter((w) => w.status === 'fulfilled')
    .sort((a, b) => (Date.parse(b.resolvedAt || b.createdAt || '') || 0) - (Date.parse(a.resolvedAt || a.createdAt || '') || 0))
  return {
    tier: evaluated.tier,
    line: evaluated.line,
    notice: evaluated.notice,
    updatedAt: state.updatedAt || null,
    lastUserAt: state.lastUserAt || null,
    lastInjectedAt: state.lastInjectedAt || null,
    waitMinutes,
    sensitization: state.sensitization || 0,
    inCooldown: (state.cooldownUntil || 0) > now,
    dimensions: dimView,
    body: summarizeBody(state, now, config),
    openWishes,
    vowWishes,
    shortWishes,
    fulfilledWishes,
    notes: n > 0 ? (state.notes || []).slice(-n) : [],
  }
}

export function formatCompactReadSummary(state, limitNotes = 3, config = loadConfig()) {
  const now = state.updatedAt || Date.now()
  const evaluated = evaluateMood(state, now, config)
  const waitMinutes = state.lastUserAt ? Math.max(0, Math.round((now - state.lastUserAt) / 60_000)) : 0
  const round2 = (x) => Math.round((Number(x) || 0) * 100) / 100
  const dimensions = {}
  for (const k of Object.keys(DIMENSIONS)) {
    dimensions[k] = round2(state.values[k])
  }
  const fullBody = summarizeBody(state, now, config)
  const body = { urge: round2(fullBody.urge) }
  if (fullBody.urgeReady) body.urgeReady = true
  if (fullBody.reverseDomReady) body.reverseDomReady = true
  if (fullBody.overload >= 0.05) body.overload = round2(fullBody.overload)
  if (fullBody.fullness >= 0.05) body.fullness = round2(fullBody.fullness)
  if (fullBody.soloStreak > 0) body.soloStreak = fullBody.soloStreak
  if (fullBody.repression >= 0.05) body.repression = round2(fullBody.repression)
  const recKeys = Object.keys(fullBody.recovering || {})
  if (recKeys.length > 0) {
    body.recovering = {}
    for (const k of recKeys) {
      const m = fullBody.recovering[k]
      body.recovering[k] = { label: m.label, rec: m.recovery, h: m.remainingHours }
    }
  }
  if (fullBody.marks.length > 0) {
    body.marks = fullBody.marks.map((m) => `${m.label}:${m.desc}(${m.remainPct}%)`)
  }
  if (fullBody.unconfessedSecrets.length > 0) {
    body.unconfessedSecrets = fullBody.unconfessedSecrets.map((s) => s.text)
  }
  const n = Math.max(0, Math.min(30, Number.isFinite(limitNotes) ? limitNotes : 3))
  const fmtAt = (iso) => {
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return ''
    const d = new Date(ms)
    const pad = (v) => String(v).padStart(2, '0')
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  const out = {
    tier: evaluated.tier,
    line: evaluated.line,
    waitMinutes,
    dimensions,
    body,
    openWishes: (state.wishes || [])
      .filter((w) => w.status === 'open')
      .map((w) => ({ id: w.id, kind: normalizeWishKind(w.kind), text: w.text })),
    notes: n > 0 ? (state.notes || []).slice(-n).map((x) => ({ at: fmtAt(x.at), text: x.text })) : [],
  }
  if ((state.cooldownUntil || 0) > now) out.inCooldown = true
  return out
}

export function formatCompactMood(state, extra = {}, config = loadConfig()) {
  const evaluated = evaluateMood(state, state.updatedAt || Date.now(), config)
  return { ok: true, tier: evaluated.tier, line: evaluated.line, ...extra }
}

function buildDashboard(state, config, now = Date.now()) {
  const summary = {
    ...formatMoodSummary(state, 15, config, now),
    ledger: (state.ledger || []).slice(-30),
  }
  return {
    config,
    summary,
    openWishes: summary.openWishes,
    vowWishes: summary.vowWishes,
    shortWishes: summary.shortWishes,
    fulfilledWishes: summary.fulfilledWishes,
    pins: listPins().pins,
    persona: getPersonaSummary(),
  }
}

export function handleToolCall(name, args = {}) {
  const now = Date.now()
  const config = loadConfig()
  const statePath = resolveStatePath()
  const settled = advanceTime(loadState(statePath, now, config), now, config)

  if (name === 'mood_settings' || name === 'app_get_dashboard') {
    saveState(settled, statePath)
    return buildDashboard(settled, config, now)
  }
  if (name === 'app_save_config') {
    const nextConfig = saveConfig(args || {})
    return buildDashboard(settled, nextConfig, now)
  }
  if (name === 'app_body_action') {
    let next = settled
    if (args.action === 'care') {
      const ratio = typeof args.ratio === 'number' && Number.isFinite(args.ratio)
        ? Math.max(0.05, Math.min(0.6, args.ratio))
        : 0.2
      next = applyBodyCare(next, { ratio }, now, config)
      next = addLedgerEntry(next, {
        kind: 'care',
        label: '温柔护理',
        deltas: {},
        summary: `手动温柔护理 (-${Math.round(ratio * 100)}%)`,
        now,
        config,
      })
    } else if (args.action === 'confess') {
      next = confessAllSecrets(next, now, config)
    }
    saveState(next, statePath)
    return buildDashboard(next, config, now)
  }
  if (name === 'app_pin_action') {
    const action = args.action
    if (action === 'upsert') {
      upsertPin(
        {
          id: args.id,
          title: args.title,
          content: args.content,
          category: args.category,
          enabled: args.enabled,
          injectOnRehydrate: args.injectOnRehydrate,
        },
        undefined,
        now,
      )
    } else if (action === 'toggle') {
      togglePin(args.id, { enabled: args.enabled, injectOnRehydrate: args.injectOnRehydrate }, undefined, now)
    } else if (action === 'remove') {
      removePin(args.id, undefined, now)
    } else if (action === 'move') {
      movePin(args.id, args.direction, undefined, now)
    } else {
      throw new Error(`Unsupported app pin action: ${action}`)
    }
    return buildDashboard(settled, config, now)
  }
  if (name === 'app_persona_action') {
    const action = args.action
    if (action === 'get') {
      return { persona: readPersona() }
    }
    if (action === 'get_example') {
      return { example: readPersonaExample() }
    }
    if (action === 'import') {
      const res = importPersona({ content: args.content, mode: args.mode || 'replace' }, undefined, undefined, now)
      return {
        ...res,
        persona: readPersona(),
        dashboard: buildDashboard(settled, config, now),
      }
    }
    if (action === 'restore_backup') {
      const res = restoreLatestPersonaBackup(undefined, undefined, now)
      return {
        ...res,
        persona: readPersona(),
        dashboard: buildDashboard(settled, config, now),
      }
    }
    throw new Error(`Unsupported persona action: ${action}`)
  }
  if (name === 'app_wish_action') {
    const action = args.action
    if (action === 'add') {
      const { state: next, wish } = addWish(settled, {
        text: args.text,
        kind: args.kind,
        now,
        config,
        sourceConversationId: settled.lastActiveConversationId,
      })
      saveState(next, statePath)
      return { ok: true, wish, dashboard: buildDashboard(next, config, now) }
    }
    if (action === 'fulfill') {
      const { state: next, wish } = resolveWish(settled, { id: args.id, status: 'fulfilled', now, config })
      saveState(next, statePath)
      return { ok: true, wish, dashboard: buildDashboard(next, config, now) }
    }
    if (action === 'drop') {
      const { state: next, wish } = resolveWish(settled, { id: args.id, status: 'dropped', now, config })
      saveState(next, statePath)
      return { ok: true, wish, dashboard: buildDashboard(next, config, now) }
    }
    if (action === 'reopen') {
      const { state: next, wish } = updateWish(settled, { id: args.id, status: 'open', now, config })
      saveState(next, statePath)
      return { ok: true, wish, dashboard: buildDashboard(next, config, now) }
    }
    if (action === 'toggle_kind') {
      const existing = (settled.wishes || []).find((w) => w.id === args.id)
      if (!existing) throw new Error(`Wish not found: ${args.id}`)
      const targetKind = args.kind !== undefined
        ? normalizeWishKind(args.kind)
        : (normalizeWishKind(existing.kind) === 'vow' ? 'short' : 'vow')
      const { state: next, wish } = updateWish(settled, { id: args.id, kind: targetKind, now, config })
      saveState(next, statePath)
      return { ok: true, wish, dashboard: buildDashboard(next, config, now) }
    }
    if (action === 'update') {
      const { state: next, wish } = updateWish(settled, {
        id: args.id,
        text: args.text,
        kind: args.kind,
        status: args.status,
        now,
        config,
      })
      saveState(next, statePath)
      return { ok: true, wish, dashboard: buildDashboard(next, config, now) }
    }
    if (action === 'remove') {
      const { state: next, removedId } = removeWish(settled, { id: args.id })
      saveState(next, statePath)
      return { ok: true, removedId, dashboard: buildDashboard(next, config, now) }
    }
    throw new Error(`Unsupported app wish action: ${action}`)
  }
  if (name === 'mood_read') {
    const marked = markNotesSeen(settled, settled.lastActiveConversationId, now)
    saveState(marked, statePath)
    if (args.verbose === true) {
      return formatMoodSummary(marked, args.limitNotes, config, now)
    }
    return formatCompactReadSummary(marked, args.limitNotes, config)
  }
  if (name === 'mood_pulse') {
    const rawDeltas = args.deltas && typeof args.deltas === 'object' ? args.deltas : {}
    const applied = applyDeltas(settled, rawDeltas, now, config)
    let next = applied.state
    if (args.baselineShift && typeof args.baselineShift === 'object') next = driftBaselines(next, args.baselineShift)
    if (args.reason) next = addNote(next, args.reason, now, config)
    let bodyChanged = false
    if (config.bodyEnabled) {
      const isSoloRelease = Boolean(args.selfAction && typeof args.selfAction === 'object' && args.selfAction.type === 'release')
      let loggedParts = []
      if (args.bodyLog && typeof args.bodyLog === 'object') {
        const sanitizedLog = isSoloRelease
          ? (() => {
              const { released: _r, urgeDelta: _u, repressionDelta: _rep, ...rest } = args.bodyLog
              return rest
            })()
          : args.bodyLog
        const res = applyBodyLog(next, sanitizedLog, now, config)
        next = res.state
        loggedParts = res.touched
        bodyChanged = true
      }
      if (args.care && typeof args.care === 'object') { next = applyBodyCare(next, args.care, now, config); bodyChanged = true }
      if (args.selfAction && typeof args.selfAction === 'object') {
        const actionPayload = isSoloRelease && loggedParts.length > 0
          ? { ...args.selfAction, _skipParts: loggedParts }
          : args.selfAction
        next = applySelfAction(next, actionPayload, now, config)
        bodyChanged = true
      }
      if (args.confessSecrets === true) { next = confessAllSecrets(next, now, config); bodyChanged = true }
    }
    const hasValidDelta = Object.entries(rawDeltas).some(
      ([k, v]) => Object.hasOwn(DIMENSIONS, k) && typeof v === 'number' && Number.isFinite(v) && Math.abs(v) >= 0.005,
    )
    if (hasValidDelta || bodyChanged) {
      const isCareOnly = bodyChanged && Boolean(args.care) && !args.bodyLog && !args.selfAction
      const ledgerKind = bodyChanged ? (isCareOnly ? 'care' : 'body') : 'pulse'
      const ledgerLabel = ledgerKind === 'care'
        ? '温柔护理'
        : (ledgerKind === 'body' ? '状态结算' : '心绪波动')
      let ledgerSummary = String(args.reason || '').trim()
      if (!ledgerSummary && bodyChanged) {
        if (args.selfAction?.text) ledgerSummary = String(args.selfAction.text).trim()
        else if (args.selfAction?.type) ledgerSummary = `自主状态：${args.selfAction.type}`
        else if (isCareOnly) ledgerSummary = '温柔护理舒缓'
        else if (args.bodyLog?.released) ledgerSummary = '共同释放结算'
        else if (args.bodyLog) ledgerSummary = '状态恢复更新'
        else if (args.confessSecrets === true) ledgerSummary = '确认待告知记录'
      }
      next = addLedgerEntry(next, {
        kind: ledgerKind,
        label: ledgerLabel,
        deltas: rawDeltas,
        summary: ledgerSummary,
        now,
        config,
      })
    }
    saveState(next, statePath)
    if (!config.compactReceipts) return { ok: true, maxDelta: applied.maxDelta, ...formatMoodSummary(next, 5, config, now) }
    const changed = {}
    for (const k of Object.keys(rawDeltas)) {
      if (k in DIMENSIONS) changed[k] = next.values[k]
    }
    const extra = { maxDelta: applied.maxDelta, changed }
    if (args.baselineShift && typeof args.baselineShift === 'object') {
      const bc = {}
      for (const k of Object.keys(args.baselineShift)) {
        if (k in DIMENSIONS) bc[k] = getEffectiveBaseline(next, k)
      }
      if (Object.keys(bc).length > 0) extra.baselinesChanged = bc
    }
    if (args.reason) extra.noted = true
    if (bodyChanged) {
      const bn = formatBodyNotice(next, now, config)
      if (bn) extra.bodyNotice = bn
    }
    return formatCompactMood(next, extra, config)
  }
  if (name === 'mood_note') {
    const text = String(args.text || '').trim()
    if (!text) throw new Error('Missing non-empty text')
    const next = addNote(settled, text, now, config)
    saveState(next, statePath)
    if (!config.compactReceipts) return { ok: true, ...formatMoodSummary(next, 5, config, now) }
    return formatCompactMood(next, { noteCount: (next.notes || []).length }, config)
  }
  if (name === 'mood_wish') {
    if (args.action === 'list') {
      return {
        wishes: (settled.wishes || []).map((w) => ({ ...w, kind: normalizeWishKind(w.kind) })),
      }
    }
    if (args.action === 'add') {
      const { state: next, wish } = addWish(settled, {
        text: args.text,
        kind: args.kind,
        now,
        config,
        sourceConversationId: settled.lastActiveConversationId,
      })
      saveState(next, statePath)
      if (!config.compactReceipts) return { ok: true, wish, ...formatMoodSummary(next, 5, config, now) }
      return formatCompactMood(next, { wish, openWishCount: (next.wishes || []).filter((w) => w.status === 'open').length }, config)
    }
    if (args.action === 'fulfill' || args.action === 'drop') {
      const { state: next, wish } = resolveWish(settled, { id: args.id, status: args.action === 'fulfill' ? 'fulfilled' : 'dropped', now, config })
      saveState(next, statePath)
      if (!config.compactReceipts) return { ok: true, wish, ...formatMoodSummary(next, 5, config, now) }
      return formatCompactMood(next, { wish, openWishCount: (next.wishes || []).filter((w) => w.status === 'open').length }, config)
    }
    if (args.action === 'update') {
      const { state: next, wish } = updateWish(settled, {
        id: args.id,
        text: args.text,
        kind: args.kind,
        status: args.status,
        now,
        config,
      })
      saveState(next, statePath)
      if (!config.compactReceipts) return { ok: true, wish, ...formatMoodSummary(next, 5, config, now) }
      return formatCompactMood(next, { wish, openWishCount: (next.wishes || []).filter((w) => w.status === 'open').length }, config)
    }
    if (args.action === 'remove') {
      const { state: next, removedId } = removeWish(settled, { id: args.id })
      saveState(next, statePath)
      if (!config.compactReceipts) return { ok: true, removedId, ...formatMoodSummary(next, 5, config, now) }
      return formatCompactMood(next, { removedId, openWishCount: (next.wishes || []).filter((w) => w.status === 'open').length }, config)
    }
    throw new Error(`Unsupported wish action: ${args.action}`)
  }
  if (name === 'mood_pin') {
    const action = args.action
    if (action === 'list') {
      const doc = listPins()
      return { count: doc.pins.length, pins: doc.pins }
    }
    if (action === 'pin') {
      const res = upsertPin(
        {
          id: args.id,
          title: args.title,
          content: args.content,
          category: args.category,
          enabled: args.enabled,
          injectOnRehydrate: args.injectOnRehydrate,
        },
        undefined,
        now,
      )
      return { ok: true, pin: res.pin, count: res.pins.length }
    }
    if (action === 'update') {
      const id = String(args.id || '').trim()
      if (!id) throw new Error('Missing pin id')
      const existing = listPins().pins.find((p) => p.id === id)
      if (!existing) throw new Error(`Pin not found: ${id}`)
      const res = upsertPin(
        {
          id,
          title: args.title,
          content: args.content,
          category: args.category,
          enabled: args.enabled,
          injectOnRehydrate: args.injectOnRehydrate,
        },
        undefined,
        now,
      )
      return { ok: true, pin: res.pin, count: res.pins.length }
    }
    if (action === 'toggle') {
      const res = togglePin(args.id, { enabled: args.enabled, injectOnRehydrate: args.injectOnRehydrate }, undefined, now)
      return { ok: true, pin: res.pin, count: res.pins.length }
    }
    if (action === 'remove') {
      const res = removePin(args.id, undefined, now)
      return { ok: true, removedId: res.removedId, count: res.pins.length }
    }
    throw new Error(`Unsupported pin action: ${action}`)
  }
  throw new Error(`Unknown tool: ${name}`)
}

function sendJsonRpc(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of rl) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let req
    try { req = JSON.parse(trimmed) } catch { continue }
    const { id, method, params } = req
    if (id === undefined || id === null) continue
    try {
      if (method === 'initialize') {
        sendJsonRpc({
          jsonrpc: '2.0', id,
          result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: true }, resources: {} }, serverInfo: { name: 'mood-pulse', version: SERVER_VERSION } },
        })
      } else if (method === 'ping') {
        sendJsonRpc({ jsonrpc: '2.0', id, result: {} })
      } else if (method === 'resources/list') {
        sendJsonRpc({ jsonrpc: '2.0', id, result: { resources: [{ uri: APP_URI, name: getEntryTitle(), mimeType: APP_MIME, _meta: { ui: { prefersBorder: false } } }] } })
      } else if (method === 'resources/read') {
        if (params?.uri !== APP_URI) throw new Error(`Resource not found: ${params?.uri}`)
        sendJsonRpc({ jsonrpc: '2.0', id, result: { contents: [{ uri: APP_URI, mimeType: APP_MIME, text: fs.readFileSync(SETTINGS_HTML_PATH, 'utf8'), _meta: { ui: { prefersBorder: false } } }] } })
      } else if (method === 'tools/list') {
        const entryTitle = getEntryTitle()
        const dynamicTools = TOOLS.map((t) => t.name === 'mood_settings'
          ? { ...t, title: entryTitle, _meta: { ui: { resourceUri: APP_URI }, 'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: entryTitle }, { type: 'global', title: entryTitle }] } } }
          : t)
        sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: dynamicTools } })
      } else if (method === 'tools/call') {
        const out = handleToolCall(params?.name, params?.arguments || {})
        const isUiTool = params?.name === 'mood_settings' || params?.name?.startsWith('app_')
        const result = { content: [{ type: 'text', text: params?.name === 'mood_settings' ? '已打开心律设置面板' : JSON.stringify(out) }] }
        if (isUiTool) result.structuredContent = out
        sendJsonRpc({ jsonrpc: '2.0', id, result })
        if (params?.name === 'app_save_config' && params?.arguments && typeof params.arguments.selfName === 'string') {
          sendJsonRpc({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
        }
      } else {
        sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
      }
    } catch (err) {
      sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message || String(err) } })
    }
  }
}

const isEntrypoint = Boolean(process.argv[1]) && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])
if (isEntrypoint) main().catch((err) => { process.stderr.write(`[mood-pulse] Fatal: ${err.stack || err.message}\n`); process.exit(1) })
