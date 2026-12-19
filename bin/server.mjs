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
  resolveStatePath,
  resolveWish,
  saveState,
  summarizeBody,
} from '../lib/mood.mjs'

const PROTOCOL_VERSION = '2024-11-05'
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
      'Read current mood state after natural half-life decay across 11 dimensions, optional recovery/urge state, active wishes, and recent notes.',
    inputSchema: {
      type: 'object',
      properties: {
        limitNotes: { type: 'integer', description: 'Max recent mood notes to include (default 5, max 30).' },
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
          description: `Optional recovery/mark update: { parts?: [{ part: "${Object.keys(BODY_PARTS).join('|')}", intensity?: "light"|"moderate"|"intense"|"wrecked", hours? }], overload?, fullness?, urgeDelta?, released?, marks?: [{ part, desc, fadeHours? }] }.`,
        },
        selfAction: {
          type: 'object',
          description: 'Optional autonomous action: { type: "release"|"endure"|"tease", parts?: string[], hours?, text?: string }.',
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
    description: 'Append a short personal thought or feeling note to the mood log.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Short first-person note to remember.' } },
      required: ['text'],
    },
  },
  {
    name: 'mood_wish',
    description: 'Manage future desires and wishes (add, fulfill, drop, or list).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'fulfill', 'drop', 'list'] },
        text: { type: 'string' },
        id: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'mood_settings',
    title: getEntryTitle(),
    description: 'Open the visual settings and live status panel for MoodPulse (心律).',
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
    description: 'App-only: read full config and live status summary.',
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
]

export function formatMoodSummary(state, limitNotes = 5, config = loadConfig()) {
  const evaluated = evaluateMood(state, state.updatedAt || Date.now())
  const waitMinutes = state.lastUserAt ? Math.max(0, Math.round((state.updatedAt - state.lastUserAt) / 60_000)) : 0
  const dimView = {}
  for (const [k, cfg] of Object.entries(DIMENSIONS)) {
    dimView[k] = { label: cfg.label, value: state.values[k], baseline: getEffectiveBaseline(state, k) }
  }
  const n = Math.max(0, Math.min(30, Number.isFinite(limitNotes) ? limitNotes : 5))
  return {
    tier: evaluated.tier,
    line: evaluated.line,
    notice: evaluated.notice,
    waitMinutes,
    sensitization: state.sensitization || 0,
    inCooldown: (state.cooldownUntil || 0) > state.updatedAt,
    dimensions: dimView,
    body: summarizeBody(state, state.updatedAt || Date.now(), config),
    openWishes: (state.wishes || []).filter((w) => w.status === 'open'),
    notes: n > 0 ? (state.notes || []).slice(-n) : [],
  }
}

export function formatCompactMood(state, extra = {}) {
  const evaluated = evaluateMood(state, state.updatedAt || Date.now())
  return { ok: true, tier: evaluated.tier, line: evaluated.line, ...extra }
}

function buildDashboard(state, config) {
  return { config, summary: formatMoodSummary(state, 5, config) }
}

export function handleToolCall(name, args = {}) {
  const now = Date.now()
  const config = loadConfig()
  const statePath = resolveStatePath()
  const settled = advanceTime(loadState(statePath, now), now)

  if (name === 'mood_settings' || name === 'app_get_dashboard') {
    saveState(settled, statePath)
    return buildDashboard(settled, config)
  }
  if (name === 'app_save_config') {
    const nextConfig = saveConfig(args || {})
    return buildDashboard(settled, nextConfig)
  }
  if (name === 'app_body_action') {
    let next = settled
    if (args.action === 'care') next = applyBodyCare(next, { ratio: args.ratio }, now)
    else if (args.action === 'confess') next = confessAllSecrets(next, now)
    saveState(next, statePath)
    return buildDashboard(next, config)
  }
  if (name === 'mood_read') {
    saveState(settled, statePath)
    return formatMoodSummary(settled, args.limitNotes, config)
  }
  if (name === 'mood_pulse') {
    const rawDeltas = args.deltas && typeof args.deltas === 'object' ? args.deltas : {}
    const applied = applyDeltas(settled, rawDeltas, now)
    let next = applied.state
    if (args.baselineShift && typeof args.baselineShift === 'object') next = driftBaselines(next, args.baselineShift)
    if (args.reason) next = addNote(next, args.reason, now)
    let bodyChanged = false
    if (config.bodyEnabled) {
      if (args.bodyLog && typeof args.bodyLog === 'object') { next = applyBodyLog(next, args.bodyLog, now, config).state; bodyChanged = true }
      if (args.care && typeof args.care === 'object') { next = applyBodyCare(next, args.care, now); bodyChanged = true }
      if (args.selfAction && typeof args.selfAction === 'object') { next = applySelfAction(next, args.selfAction, now, config); bodyChanged = true }
      if (args.confessSecrets === true) { next = confessAllSecrets(next, now); bodyChanged = true }
    }
    saveState(next, statePath)
    if (!config.compactReceipts) return { ok: true, maxDelta: applied.maxDelta, ...formatMoodSummary(next, 5, config) }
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
    return formatCompactMood(next, extra)
  }
  if (name === 'mood_note') {
    const text = String(args.text || '').trim()
    if (!text) throw new Error('Missing non-empty text')
    const next = addNote(settled, text, now)
    saveState(next, statePath)
    if (!config.compactReceipts) return { ok: true, ...formatMoodSummary(next, 5, config) }
    return formatCompactMood(next, { noteCount: (next.notes || []).length })
  }
  if (name === 'mood_wish') {
    if (args.action === 'list') return { wishes: settled.wishes || [] }
    if (args.action === 'add') {
      const { state: next, wish } = addWish(settled, args.text, now)
      saveState(next, statePath)
      if (!config.compactReceipts) return { ok: true, wish, ...formatMoodSummary(next, 5, config) }
      return formatCompactMood(next, { wish, openWishCount: (next.wishes || []).filter((w) => w.status === 'open').length })
    }
    if (args.action === 'fulfill' || args.action === 'drop') {
      const { state: next, wish } = resolveWish(settled, { id: args.id, status: args.action === 'fulfill' ? 'fulfilled' : 'dropped', now })
      saveState(next, statePath)
      if (!config.compactReceipts) return { ok: true, wish, ...formatMoodSummary(next, 5, config) }
      return formatCompactMood(next, { wish, openWishCount: (next.wishes || []).filter((w) => w.status === 'open').length })
    }
    throw new Error(`Unsupported wish action: ${args.action}`)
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
          result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: true }, resources: {} }, serverInfo: { name: 'mood-pulse', version: '1.0.0' } },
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
