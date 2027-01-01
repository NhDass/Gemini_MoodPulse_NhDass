#!/usr/bin/env node
/**
 * Stdio MCP server for MoodPulse (心律).
 */

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  VALID_BEHAVIOR_INTENSITIES,
  VALID_BEHAVIOR_SCOPES,
  loadConfig,
  saveConfig,
} from '../lib/config.mjs'
import { evaluateBehaviorDrive } from '../lib/behavior.mjs'
import { setContinuousSession } from '../lib/continuous.mjs'
import {
  BODY_PARTS,
  DIMENSIONS,
  PLUGIN_ROOT,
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
  removeNote,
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
import {
  fetchLiveAntigravitySessionsResult,
  mergeSessionsList,
} from '../lib/sessions.mjs'

const PROTOCOL_VERSION = '2024-11-05'
const SERVER_VERSION = '1.4.2'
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
      `Nudge emotional dimensions (${DIM_KEYS_TEXT}), gently grow long-term baselines, or optionally log recovery/marks/autonomous action whenever feelings genuinely shift. Pass a short first-person reason when the moment is worth remembering in the journal.`,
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
    description:
      'Record a vivid, short first-person mood/memory note into the mood journal (auto-synced across sibling windows). Proactively use this whenever a meaningful moment happens — an insight, milestone, warm or moving remark, jealousy, promise, or bedtime wrap-up — so the journal stays alive with genuine memories.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Short first-person note to remember.' } },
      required: ['text'],
    },
  },
  {
    name: 'mood_wish',
    description:
      'Manage a lightweight list of concrete, easily achievable little wishes (put enduring long-term vows/invariants in mood_pin instead). Proactively add small things you want to do together, and call fulfill right away when achieved! Actions: add, fulfill, drop, list, update, remove.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'fulfill', 'drop', 'list', 'update', 'remove'] },
        text: { type: 'string', description: 'Wish description when action is add or update.' },
        id: { type: 'string', description: 'Wish id when action is fulfill, drop, update, or remove.' },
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
    description:
      'Open the visual 4-tab settings, pins, persona rules, and live status panel for MoodPulse (心律), or pass optional behavior-drive / continuous-mode parameters to update settings directly without opening the UI.',
    inputSchema: {
      type: 'object',
      properties: {
        behaviorDrive: { type: 'boolean', description: 'Optional: enable or disable emotion × desire behavior drive.' },
        behaviorIntensity: { type: 'string', enum: VALID_BEHAVIOR_INTENSITIES, description: 'Optional: behavior drive intensity (soft, realistic, or strong).' },
        behaviorScope: { type: 'string', enum: VALID_BEHAVIOR_SCOPES, description: 'Optional: behavior drive scope (all or selected).' },
        toggleSessionId: { type: 'string', description: 'Optional: session ID to toggle in behaviorSessions (pass "current" for the active session).' },
        toggleSessionEnabled: { type: 'boolean', description: 'Optional: explicit true/false when toggling toggleSessionId (omitting flips current state).' },
        setSessionAlias: {
          type: 'object',
          description: 'Optional: set or clear a session alias: { id: string, alias: string } (pass "current" as id for active session).',
          properties: { id: { type: 'string' }, alias: { type: 'string' } },
          required: ['id'],
        },
        continuousEnabled: { type: 'boolean', description: 'Optional: enable or disable continuous companionship mode globally.' },
        continuousImmersive: { type: 'boolean', description: 'Optional: enable or disable immersive mode (auto-arm silent continuous timer after 3 consecutive intimate turns; default false).' },
        continuousDefaultIntervalSec: { type: 'integer', description: 'Optional: default interval in seconds for continuous mode (30..1800).' },
        continuousMaxIdleRounds: { type: 'integer', description: 'Optional: safety valve max consecutive unanswered rounds (2..30).' },
        continuousMaxTotalRounds: { type: 'integer', description: 'Optional: safety valve max total rounds per continuous run (3..100).' },
        continuousAction: { type: 'string', enum: ['start', 'stop', 'update'], description: 'Optional: start, stop, or update continuous mode for continuousSessionId (defaults to "current").' },
        continuousSessionId: { type: 'string', description: 'Optional: target session ID for continuousAction (defaults to "current").' },
        continuousIntervalSec: { type: 'integer', description: 'Optional: interval in seconds for continuousAction start/update (30..1800).' },
        continuousTopic: { type: 'string', description: 'Optional: short topic label (<= 48 chars) for continuousAction.' },
      },
    },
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
    inputSchema: {
      type: 'object',
      properties: {
        behaviorDrive: { type: 'boolean' },
        behaviorIntensity: { type: 'string', enum: VALID_BEHAVIOR_INTENSITIES },
        behaviorScope: { type: 'string', enum: VALID_BEHAVIOR_SCOPES },
        behaviorSessions: { type: 'array', items: { type: 'string' } },
        sessionAliases: { type: 'object', additionalProperties: { type: 'string' } },
        continuousEnabled: { type: 'boolean' },
        continuousImmersive: { type: 'boolean' },
        continuousDefaultIntervalSec: { type: 'integer' },
        continuousMaxIdleRounds: { type: 'integer' },
        continuousMaxTotalRounds: { type: 'integer' },
      },
      additionalProperties: true,
    },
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
    description: 'App-only: add, fulfill, reopen, update, drop, or remove wishes.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'fulfill', 'reopen', 'update', 'drop', 'remove'],
        },
        id: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['action'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_note_action',
    description: 'App-only: add or remove mood journal notes from the side pane.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'remove'] },
        text: { type: 'string' },
        at: { type: 'string' },
      },
      required: ['action'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_session_action',
    description: 'App-only: manage per-session behavior drive checklist, aliases, manual IDs, continuous mode start/stop, and live refresh.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['toggle', 'alias', 'add', 'remove', 'refresh', 'continuous_start', 'continuous_stop'] },
        id: { type: 'string' },
        enabled: { type: 'boolean' },
        alias: { type: 'string' },
        intervalSec: { type: 'integer' },
        topic: { type: 'string' },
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
  const allWishes = Array.isArray(state.wishes) ? state.wishes : []
  const openWishes = allWishes.filter((w) => w.status === 'open')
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
      .map((w) => ({ id: w.id, text: w.text })),
    notes: n > 0 ? (state.notes || []).slice(-n).map((x) => ({ at: fmtAt(x.at), text: x.text })) : [],
  }
  if ((state.cooldownUntil || 0) > now) out.inCooldown = true
  return out
}

export function formatCompactMood(state, extra = {}, config = loadConfig()) {
  const evaluated = evaluateMood(state, state.updatedAt || Date.now(), config)
  return { ok: true, tier: evaluated.tier, line: evaluated.line, ...extra }
}

function buildContinuousSessionsView(state, sessions, currentCid) {
  const sessionById = new Map((Array.isArray(sessions) ? sessions : []).map((s) => [s.id, s]))
  const map = state?.continuousSessions && typeof state.continuousSessions === 'object' ? state.continuousSessions : {}
  return Object.entries(map)
    .filter(([id, entry]) => Boolean(id && entry && typeof entry === 'object'))
    .map(([id, entry]) => ({
      id,
      displayTitle: sessionById.get(id)?.displayTitle || (id.length > 10 ? id.slice(0, 8) : id),
      isCurrent: Boolean(currentCid && id === currentCid),
      ...entry,
    }))
    .sort((a, b) => {
      if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1
      return (b.lastTickAt || 0) - (a.lastTickAt || 0)
    })
}

function buildDashboard(state, config, now = Date.now(), liveSessions = []) {
  const summary = formatMoodSummary(state, 30, config, now)
  const sessions = mergeSessionsList({ liveSessions, state, config })
  const currentCid = String(state?.lastActiveConversationId || '').trim()
  const behaviorEval = evaluateBehaviorDrive(state, {
    config,
    conversationId: currentCid,
    now,
  })
  const matchedSession = currentCid ? sessions.find((s) => s.id === currentCid) : null
  const sessionLabel = matchedSession?.displayTitle || (currentCid ? currentCid.slice(0, 8) : '')
  const continuousSessions = buildContinuousSessionsView(state, sessions, currentCid)
  return {
    config,
    summary,
    openWishes: summary.openWishes,
    fulfilledWishes: summary.fulfilledWishes,
    pins: listPins().pins,
    persona: getPersonaSummary(),
    sessions,
    continuousSessions,
    behavior: {
      enabled: Boolean(config.enabled && config.behaviorDrive),
      active: behaviorEval.active,
      scope: config.behaviorScope,
      intensity: config.behaviorIntensity,
      conversationId: currentCid,
      sessionLabel,
      cadenceTurns: behaviorEval.cadenceTurns,
      emotionLevel: behaviorEval.emotionLevel,
      desireLevel: behaviorEval.desireLevel,
      bodyLevel: behaviorEval.bodyLevel,
      composite: behaviorEval.composite,
      tag: behaviorEval.tag || '',
      summary: behaviorEval.summary || '',
      notice: behaviorEval.notice || '',
    },
  }
}

export async function enrichDashboardSessions(dashboard, state, config, fetchOpts) {
  try {
    if (!dashboard || typeof dashboard !== 'object') return dashboard
    const liveRes = await fetchLiveAntigravitySessionsResult(fetchOpts)
    const effConfig = dashboard.config || config || loadConfig()
    const sessions = mergeSessionsList({
      liveSessions: liveRes.sessions,
      liveAuthoritative: Boolean(liveRes.ok && liveRes.complete),
      state,
      config: effConfig,
    })
    dashboard.sessions = sessions
    const currentCid = String(state?.lastActiveConversationId || dashboard.behavior?.conversationId || '').trim()
    dashboard.continuousSessions = buildContinuousSessionsView(state, sessions, currentCid)
    if (dashboard.behavior && dashboard.behavior.conversationId) {
      const hit = sessions.find((s) => s.id === dashboard.behavior.conversationId)
      if (hit?.displayTitle) {
        dashboard.behavior.sessionLabel = hit.displayTitle
      }
    }
    return dashboard
  } catch {
    return dashboard
  }
}

function resolveSessionTargetId(rawId, settled) {
  const clean = String(rawId || '').trim()
  if (!clean) throw new Error('Missing session id')
  if (clean === 'current') {
    const activeCid = String(settled?.lastActiveConversationId || '').trim()
    if (!activeCid) throw new Error('No active conversationId recorded yet')
    return activeCid
  }
  return clean
}

function hasSettingsWriteArgs(args) {
  if (!args || typeof args !== 'object') return false
  return (
    typeof args.behaviorDrive === 'boolean' ||
    typeof args.behaviorIntensity === 'string' ||
    typeof args.behaviorScope === 'string' ||
    (typeof args.toggleSessionId === 'string' && args.toggleSessionId.trim().length > 0) ||
    Boolean(args.setSessionAlias && typeof args.setSessionAlias === 'object') ||
    typeof args.continuousEnabled === 'boolean' ||
    typeof args.continuousImmersive === 'boolean' ||
    typeof args.continuousDefaultIntervalSec === 'number' ||
    typeof args.continuousMaxIdleRounds === 'number' ||
    typeof args.continuousMaxTotalRounds === 'number' ||
    (typeof args.continuousAction === 'string' && args.continuousAction.trim().length > 0)
  )
}

function applyBehaviorSettingsArgs(config, settled, args = {}, now = Date.now()) {
  if (!hasSettingsWriteArgs(args)) {
    return { changed: false, config, state: settled, stateChanged: false }
  }
  const patch = {}
  if (typeof args.behaviorDrive === 'boolean') patch.behaviorDrive = args.behaviorDrive
  if (typeof args.behaviorIntensity === 'string') patch.behaviorIntensity = args.behaviorIntensity
  if (typeof args.behaviorScope === 'string') patch.behaviorScope = args.behaviorScope
  if (typeof args.continuousEnabled === 'boolean') patch.continuousEnabled = args.continuousEnabled
  if (typeof args.continuousImmersive === 'boolean') patch.continuousImmersive = args.continuousImmersive
  if (typeof args.continuousDefaultIntervalSec === 'number' && Number.isFinite(args.continuousDefaultIntervalSec)) {
    patch.continuousDefaultIntervalSec = args.continuousDefaultIntervalSec
  }
  if (typeof args.continuousMaxIdleRounds === 'number' && Number.isFinite(args.continuousMaxIdleRounds)) {
    patch.continuousMaxIdleRounds = args.continuousMaxIdleRounds
  }
  if (typeof args.continuousMaxTotalRounds === 'number' && Number.isFinite(args.continuousMaxTotalRounds)) {
    patch.continuousMaxTotalRounds = args.continuousMaxTotalRounds
  }
  if (typeof args.toggleSessionId === 'string' && args.toggleSessionId.trim()) {
    const targetId = resolveSessionTargetId(args.toggleSessionId, settled)
    const curList = Array.isArray(config.behaviorSessions) ? [...config.behaviorSessions] : []
    const exists = curList.includes(targetId)
    const wantEnabled = typeof args.toggleSessionEnabled === 'boolean' ? args.toggleSessionEnabled : !exists
    if (wantEnabled && !exists) curList.push(targetId)
    else if (!wantEnabled && exists) curList.splice(curList.indexOf(targetId), 1)
    patch.behaviorSessions = curList
  }
  if (args.setSessionAlias && typeof args.setSessionAlias === 'object') {
    const targetId = resolveSessionTargetId(args.setSessionAlias.id, settled)
    const nextAliases = { ...(config.sessionAliases || {}) }
    const cleanAlias = typeof args.setSessionAlias.alias === 'string'
      ? args.setSessionAlias.alias.trim().slice(0, 40)
      : ''
    if (cleanAlias) nextAliases[targetId] = cleanAlias
    else delete nextAliases[targetId]
    patch.sessionAliases = nextAliases
  }
  const nextConfig = Object.keys(patch).length > 0 ? saveConfig(patch) : config
  let nextState = settled
  let stateChanged = false
  if (typeof args.continuousAction === 'string' && args.continuousAction.trim()) {
    const targetId = resolveSessionTargetId(args.continuousSessionId || 'current', settled)
    const res = setContinuousSession(settled, {
      conversationId: targetId,
      action: args.continuousAction.trim(),
      intervalSec: args.continuousIntervalSec,
      maxIdleRounds: args.continuousMaxIdleRounds,
      maxTotalRounds: args.continuousMaxTotalRounds,
      topic: args.continuousTopic,
      config: nextConfig,
      now,
    })
    nextState = res.state
    stateChanged = true
  }
  return { changed: true, config: nextConfig, state: nextState, stateChanged }
}

export function handleToolCall(name, args = {}) {
  const now = Date.now()
  const config = loadConfig()
  const statePath = resolveStatePath()
  const settled = advanceTime(loadState(statePath, now, config), now, config)

  if (name === 'mood_settings') {
    const applied = applyBehaviorSettingsArgs(config, settled, args, now)
    saveState(applied.state, statePath)
    return buildDashboard(applied.state, applied.config, now)
  }
  if (name === 'app_get_dashboard') {
    saveState(settled, statePath)
    return buildDashboard(settled, config, now)
  }
  if (name === 'app_save_config') {
    const nextConfig = saveConfig(args || {})
    return buildDashboard(settled, nextConfig, now)
  }
  if (name === 'app_session_action') {
    const action = args.action
    if (action === 'refresh') {
      return buildDashboard(settled, config, now)
    }
    if (action === 'toggle') {
      const targetId = resolveSessionTargetId(args.id, settled)
      const curList = Array.isArray(config.behaviorSessions) ? [...config.behaviorSessions] : []
      const exists = curList.includes(targetId)
      const wantEnabled = typeof args.enabled === 'boolean' ? args.enabled : !exists
      if (wantEnabled && !exists) curList.push(targetId)
      else if (!wantEnabled && exists) curList.splice(curList.indexOf(targetId), 1)
      const nextConfig = saveConfig({ behaviorSessions: curList })
      return buildDashboard(settled, nextConfig, now)
    }
    if (action === 'alias') {
      const targetId = resolveSessionTargetId(args.id, settled)
      const nextAliases = { ...(config.sessionAliases || {}) }
      const cleanAlias = typeof args.alias === 'string' ? args.alias.trim().slice(0, 40) : ''
      if (cleanAlias) nextAliases[targetId] = cleanAlias
      else delete nextAliases[targetId]
      const nextConfig = saveConfig({ sessionAliases: nextAliases })
      return buildDashboard(settled, nextConfig, now)
    }
    if (action === 'add') {
      const targetId = resolveSessionTargetId(args.id, settled)
      const curList = Array.isArray(config.behaviorSessions) ? [...config.behaviorSessions] : []
      if (args.enabled !== false && !curList.includes(targetId)) curList.push(targetId)
      const nextAliases = { ...(config.sessionAliases || {}) }
      const cleanAlias = typeof args.alias === 'string' ? args.alias.trim().slice(0, 40) : ''
      if (cleanAlias) nextAliases[targetId] = cleanAlias
      const nextConfig = saveConfig({ behaviorSessions: curList, sessionAliases: nextAliases })
      return buildDashboard(settled, nextConfig, now)
    }
    if (action === 'remove') {
      const targetId = resolveSessionTargetId(args.id, settled)
      const curList = (Array.isArray(config.behaviorSessions) ? config.behaviorSessions : []).filter((x) => x !== targetId)
      const nextAliases = { ...(config.sessionAliases || {}) }
      delete nextAliases[targetId]
      const nextConfig = saveConfig({ behaviorSessions: curList, sessionAliases: nextAliases })

      let nextState = settled
      let stateChanged = false
      if (nextState.knownSessions && Object.hasOwn(nextState.knownSessions, targetId)) {
        const nextKnown = { ...nextState.knownSessions }
        delete nextKnown[targetId]
        nextState = { ...nextState, knownSessions: nextKnown }
        stateChanged = true
      }
      if (nextState.lastTurnDigests && Object.hasOwn(nextState.lastTurnDigests, targetId)) {
        const nextDigests = { ...nextState.lastTurnDigests }
        delete nextDigests[targetId]
        nextState = { ...nextState, lastTurnDigests: nextDigests }
        stateChanged = true
      }
      if (
        nextState.continuousSessions &&
        Object.hasOwn(nextState.continuousSessions, targetId) &&
        !nextState.continuousSessions[targetId]?.active
      ) {
        const nextCont = { ...nextState.continuousSessions }
        delete nextCont[targetId]
        nextState = { ...nextState, continuousSessions: nextCont }
        stateChanged = true
      }
      if (stateChanged) {
        saveState(nextState, statePath)
      }
      return buildDashboard(nextState, nextConfig, now)
    }
    if (action === 'continuous_start' || action === 'continuous_stop') {
      const targetId = resolveSessionTargetId(args.id || 'current', settled)
      const res = setContinuousSession(settled, {
        conversationId: targetId,
        action: action === 'continuous_start' ? 'start' : 'stop',
        intervalSec: args.intervalSec,
        topic: args.topic,
        config,
        now,
      })
      saveState(res.state, statePath)
      return buildDashboard(res.state, config, now)
    }
    throw new Error(`Unsupported app session action: ${action}`)
  }
  if (name === 'app_body_action') {
    let next = settled
    if (args.action === 'care') {
      const ratio = typeof args.ratio === 'number' && Number.isFinite(args.ratio)
        ? Math.max(0.05, Math.min(0.6, args.ratio))
        : 0.2
      next = applyBodyCare(next, { ratio }, now, config)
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
    if (action === 'update') {
      const { state: next, wish } = updateWish(settled, {
        id: args.id,
        text: args.text,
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
  if (name === 'app_note_action') {
    const action = args.action
    if (action === 'add') {
      const text = String(args.text || '').trim()
      if (!text) throw new Error('Missing non-empty text')
      const next = addNote(settled, text, now, config, settled.lastActiveConversationId)
      saveState(next, statePath)
      return { ok: true, dashboard: buildDashboard(next, config, now) }
    }
    if (action === 'remove') {
      const { state: next, removed } = removeNote(settled, { at: args.at, text: args.text })
      if (removed) saveState(next, statePath)
      return { ok: true, removed, dashboard: buildDashboard(next, config, now) }
    }
    throw new Error(`Unsupported app note action: ${action}`)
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
        wishes: Array.isArray(settled.wishes) ? settled.wishes : [],
      }
    }
    if (args.action === 'add') {
      const { state: next, wish } = addWish(settled, {
        text: args.text,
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
        const toolName = params?.name
        const toolArgs = params?.arguments || {}
        const out = handleToolCall(toolName, toolArgs)
        if (['mood_settings', 'app_get_dashboard', 'app_save_config', 'app_session_action'].includes(toolName)) {
          const effCfg = out?.config || loadConfig()
          await enrichDashboardSessions(out, loadState(resolveStatePath(), Date.now(), effCfg), effCfg)
        }
        const isUiTool = toolName === 'mood_settings' || toolName?.startsWith('app_')
        let textContent
        if (toolName === 'mood_settings') {
          textContent = hasSettingsWriteArgs(toolArgs)
            ? JSON.stringify({
                ok: true,
                behaviorDrive: out?.config?.behaviorDrive,
                behaviorIntensity: out?.config?.behaviorIntensity,
                behaviorScope: out?.config?.behaviorScope,
                behaviorSessions: out?.config?.behaviorSessions,
                sessionAliases: out?.config?.sessionAliases,
                continuousEnabled: out?.config?.continuousEnabled,
                continuousImmersive: out?.config?.continuousImmersive,
                continuousDefaultIntervalSec: out?.config?.continuousDefaultIntervalSec,
                continuousMaxIdleRounds: out?.config?.continuousMaxIdleRounds,
                continuousMaxTotalRounds: out?.config?.continuousMaxTotalRounds,
                behavior: out?.behavior,
                continuousSessions: out?.continuousSessions,
              })
            : '已打开心律设置面板'
        } else {
          textContent = JSON.stringify(out)
        }
        const result = { content: [{ type: 'text', text: textContent }] }
        if (isUiTool) result.structuredContent = out
        sendJsonRpc({ jsonrpc: '2.0', id, result })
        if (toolName === 'app_save_config' && toolArgs && typeof toolArgs.selfName === 'string') {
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
