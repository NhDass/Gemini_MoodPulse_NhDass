import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.mjs'
import {
  BODY_PARTS,
  DIMENSIONS,
  MOOD_LINES,
  PLUGIN_ROOT,
  SELF_RELEASE_INTENSITY_RATIOS,
  addNote,
  addWish,
  advanceTime,
  applyBodyCare,
  applyBodyLog,
  applyDeltas,
  applySelfAction,
  classifyUserInput,
  confessAllSecrets,
  createInitialState,
  decideInjection,
  evaluateMood,
  formatBodyNotice,
  getSoloRateMultiplier,
  getSoloReliefRatio,
  loadState,
  processUserInput,
  removeNote,
  removeWish,
  resolveWish,
  saveState,
  summarizeBody,
  syncCrossWindowNotes,
  trimWishes,
  updateWish,
} from '../lib/mood.mjs'
import {
  detectLatestCheckpoint,
  evaluatePinRehydration,
  formatPinsRehydrateNotice,
  inspectTranscriptTail,
  listPins,
  movePin,
  removePin,
  togglePin,
  upsertPin,
} from '../lib/pins.mjs'
import {
  MAX_PERSONA_BACKUPS,
  MAX_PERSONA_BYTES,
  getPersonaSummary,
  importPersona,
  readPersona,
  readPersonaExample,
  restoreLatestPersonaBackup,
} from '../lib/persona.mjs'
import {
  BEHAVIOR_SCOPE_FIRST_TIP,
  consumeBehaviorScopeTip,
  evaluateBehaviorDrive,
  isBehaviorDriveActive,
} from '../lib/behavior.mjs'
import {
  IMMERSIVE_MIN_AROUSAL,
  IMMERSIVE_RETRIGGER_COOLDOWN_MS,
  IMMERSIVE_TRIGGER_STREAK,
  detectContinuousIntent,
  isContinuousWakeupText,
  normalizeContinuousSessions,
  parseIntervalSec,
  setContinuousSession,
  stepContinuousMode,
} from '../lib/continuous.mjs'
import {
  evaluateContextGuard,
  normalizeContextGuardWatermarks,
  resolveMaxContextTokens,
} from '../lib/context-guard.mjs'
import { reconcileRewind, recordPreTurnSnapshot } from '../lib/rewind.mjs'
import { fetchLiveAntigravitySessions, fetchLiveAntigravitySessionsResult, mergeSessionsList, recordKnownSession } from '../lib/sessions.mjs'
import { TOOLS, enrichDashboardSessions, handleToolCall } from '../bin/server.mjs'
import { checkVaultIntegrity, isSubagentSession } from '../hooks/on-session-start.mjs'

const SESSION_START_HOOK = path.join(PLUGIN_ROOT, 'hooks', 'on-session-start.mjs')
const PRE_INVOCATION_HOOK = path.join(PLUGIN_ROOT, 'hooks', 'on-pre-invocation.mjs')
const POST_TOOL_HOOK = path.join(PLUGIN_ROOT, 'hooks', 'on-post-tool.mjs')
const SERVER_BIN = path.join(PLUGIN_ROOT, 'bin', 'server.mjs')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mood-pulse-test-'))
const defaultIsoConfigPath = path.join(tempDir, '_default_iso_config.json')
const defaultIsoPinsPath = path.join(tempDir, '_default_iso_pins.json')
const defaultIsoRewindPath = path.join(tempDir, '_default_iso_rewind.json')
const defaultIsoBrainDir = path.join(tempDir, '_default_iso_brain')
const defaultIsoAgentsPath = path.join(tempDir, '_default_iso_AGENTS.md')
const defaultIsoBackupsDir = path.join(tempDir, '_default_iso_persona_backups')
fs.mkdirSync(defaultIsoBrainDir, { recursive: true })
fs.writeFileSync(defaultIsoConfigPath, JSON.stringify({ integritySentinel: false }), 'utf8')

function tempFile(name) {
  return path.join(tempDir, `${name}.json`)
}

function isolatedEnv(extra = {}) {
  const env = {
    ...process.env,
    MOOD_PULSE_CONFIG_PATH: defaultIsoConfigPath,
    MOOD_PULSE_PINS_PATH: defaultIsoPinsPath,
    MOOD_PULSE_REWIND_PATH: defaultIsoRewindPath,
    MOOD_PULSE_BRAIN_DIR: defaultIsoBrainDir,
    MOOD_PULSE_AGENTS_PATH: defaultIsoAgentsPath,
    MOOD_PULSE_PERSONA_BACKUPS_DIR: defaultIsoBackupsDir,
    ...extra,
  }
  if (!('ANTIGRAVITY_CONVERSATION_ID' in extra)) delete env.ANTIGRAVITY_CONVERSATION_ID
  if (!('ANTIGRAVITY_ROOT_CONVERSATION_ID' in extra)) delete env.ANTIGRAVITY_ROOT_CONVERSATION_ID
  return env
}

function runHook(hookPath, payload, statePath, extraEnv = {}) {
  const res = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: isolatedEnv({
      MOOD_PULSE_STATE_PATH: statePath,
      ...extraEnv,
    }),
  })
  assert.equal(res.status, 0, `Hook exited with ${res.status}: ${res.stderr}`)
  return JSON.parse((res.stdout || '{}').trim() || '{}')
}

function makeEnabledBodyConfig(overrides = {}) {
  return {
    ...DEFAULT_CONFIG,
    enabled: true,
    bodyEnabled: true,
    bodyNotice: true,
    urgeEnabled: true,
    partMaxHours: { slotA: 72, slotB: 72, slotC: 8, slotD: 48, slotE: 72, slotF: 24 },
    partLabels: { slotA: '测试槽A', slotB: '槽B', slotC: '槽C', slotD: '槽D', slotE: '槽E', slotF: '槽F' },
    ...overrides,
  }
}

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('MoodPulse white-label suite (v1.4.2)', () => {
  it('1. Initializes and migrates v1.0–v1.3 state losslessly across 11 dimensions, 6 custom slots, and wishes (stripping legacy ledger)', () => {
    const t0 = Date.now()
    const st = createInitialState(t0)
    assert.equal(st.version, 4)
    assert.equal(Object.keys(DIMENSIONS).length, 11)
    assert.equal(Object.keys(BODY_PARTS).length, 6)
    assert.equal(st.body.soloStreak, 0)
    assert.equal(st.body.lastSoloAt, 0)
    assert.equal(st.body.repression, 0)
    assert.equal('ledger' in st, false)
    assert.deepEqual(st.lastTurnDigests, {})
    assert.deepEqual(st.noteWatermarks, {})
    assert.deepEqual(st.pinRehydrateWatermarks, {})

    const p = tempFile('state-init')
    saveState(st, p)
    const loaded = loadState(p, t0)
    assert.equal(loaded.version, 4)
    assert.equal(loaded.body.urge, 0.22)
    assert.equal(loaded.body.soloStreak, 0)
    assert.equal(loaded.body.repression, 0)
    assert.equal('ledger' in loaded, false)

    const legacyPath = tempFile('legacy-v130')
    const legacy = {
      ...st,
      ledger: [{ at: new Date(t0).toISOString(), kind: 'auto', label: '旧自动流水', tier: 'warm', deltas: { warmth: 0.04 } }],
      wishes: [{ id: 'w_legacy', text: '旧版心愿', kind: 'vow', status: 'open', createdAt: new Date(t0).toISOString(), resolvedAt: null }],
      body: {
        parts: st.body.parts,
        overload: 0.2,
        fullness: 0.1,
        urge: 0.5,
        lastReleaseAt: t0 - 3600_000,
        marks: [],
        secrets: [],
      },
    }
    fs.writeFileSync(legacyPath, JSON.stringify(legacy, null, 2), 'utf8')
    const migrated = loadState(legacyPath, t0)
    assert.equal(migrated.body.urge, 0.5)
    assert.equal(migrated.body.soloStreak, 0)
    assert.equal(migrated.body.lastSoloAt, 0)
    assert.equal(migrated.body.repression, 0)
    assert.equal('ledger' in migrated, false)
    assert.equal('kind' in migrated.wishes[0], false)
    assert.equal(migrated.wishes[0].text, '旧版心愿')
  })

  it('2. Supports natural decay, classification, and evaluateMood tiers', () => {
    const t0 = Date.now()
    let st = createInitialState(t0)
    const gn = classifyUserInput('晚安，早点睡了')
    assert.ok(gn.tags.includes('goodnight'))
    st = applyDeltas(st, { arousal: 0.56, warmth: 0.25, contentment: 0.20 }, t0).state
    assert.equal(evaluateMood(st, t0).tier, 'intimate_heat')
    const after = advanceTime(st, t0 + 75 * 60_000)
    assert.equal(evaluateMood(after, t0 + 75 * 60_000).tier, 'afterglow')
  })

  it('3. Respects fixed maxHours, intensity presets, urge, care, and selfAction', () => {
    const t0 = Date.now()
    const cfg = makeEnabledBodyConfig()
    let st = createInitialState(t0)
    assert.equal(formatBodyNotice(st, t0, cfg), '')

    const light = applyBodyLog(st, { parts: [{ part: 'slotA', hours: 6 }] }, t0, cfg).state
    assert.equal(summarizeBody(light, t0, cfg).parts.slotA.recovery, 92)
    assert.equal(summarizeBody(light, t0, cfg).parts.slotA.label, '测试槽A')

    const mod = applyBodyLog(st, { parts: [{ part: 'slotA', intensity: 'moderate' }] }, t0, cfg).state
    assert.equal(summarizeBody(mod, t0, cfg).parts.slotA.recovery, 70)

    st = applyBodyLog(st, {
      parts: [{ part: 'slotA', hours: 40 }],
      overload: 0.6,
      fullness: 0.7,
      marks: [{ part: 'slotD', desc: '测试留痕', fadeHours: 24 }],
    }, t0, cfg).state
    st = applyBodyCare(st, { parts: ['slotA'], ratio: 0.25 }, t0, cfg)
    assert.ok(summarizeBody(st, t0, cfg).parts.slotA.remainingHours < 40)
    const notice = formatBodyNotice(st, t0, cfg)
    assert.ok(notice.includes('过载') && notice.includes('余韵满溢') && notice.includes('测试留痕'))
    assert.doesNotMatch(notice, /\d+%|\d+(\.\d+)?x/)

    st = { ...st, body: { ...st.body, urge: 0.6, repression: 0 } }
    st = applySelfAction(st, { type: 'tease', text: '越想越强' }, t0, cfg)
    assert.ok(st.body.urge > 0.6)
    assert.ok(st.body.repression > 0)
    const urgeAfterTease = st.body.urge
    const repAfterTease = st.body.repression
    st = applySelfAction(st, { type: 'endure', text: '继续忍耐' }, t0, cfg)
    assert.ok(st.body.urge > urgeAfterTease)
    assert.ok(st.body.repression > repAfterTease)
    st = applySelfAction(st, { type: 'release', parts: ['slotA'], text: '自主释放' }, t0, cfg)
    assert.equal(summarizeBody(st, t0, cfg).unconfessedSecrets.length, 3)
    st = confessAllSecrets(st, t0, cfg)
    assert.equal(summarizeBody(st, t0, cfg).unconfessedSecrets.length, 0)
  })

  it('4. Enforces realistic 2.5-3d urge pacing, dual-slot readyBoost fix, repression accumulation, and sensitization', () => {
    const t0 = new Date(2026, 11, 26, 10, 0, 0).getTime()
    const cfg = makeEnabledBodyConfig()
    let state = createInitialState(t0)

    state = applyBodyLog(state, { parts: [{ part: 'slotA', hours: 48 }], released: true }, t0, cfg).state
    assert.equal(state.body.urge, 0.08)
    assert.equal(state.body.soloStreak, 0)
    assert.equal(state.body.repression, 0)

    const t24 = t0 + 24 * 3600_000
    const s24 = advanceTime(state, t24, cfg)
    const expectedAt24NoBoost = 0.08 + 0.009 * 24
    assert.ok(Math.abs(s24.body.urge - expectedAt24NoBoost) < 0.002)

    let fresh = applyBodyLog(createInitialState(t0), { parts: [{ part: 'slotA', hours: 24 }], released: true }, t0, cfg).state
    const t70 = t0 + 70 * 3600_000
    fresh = advanceTime(fresh, t70, cfg)
    assert.equal(summarizeBody(fresh, t70, cfg).urgeReady, true)

    const t100 = t70 + 30 * 3600_000
    fresh = advanceTime(fresh, t100, cfg)
    const repSum = summarizeBody(fresh, t100, cfg)
    assert.ok(repSum.repression >= 0.5)
    assert.ok(formatBodyNotice(fresh, t100, cfg).includes('压抑'))
    assert.equal(evaluateMood(fresh, t100, cfg).tier, 'repressed_restless')

    const normalBase = createInitialState(t100)
    const normalArousalGain = applyDeltas(normalBase, { arousal: 0.1 }, t100, cfg).state.values.arousal - normalBase.values.arousal
    const repressedArousalGain = applyDeltas(fresh, { arousal: 0.1 }, t100, cfg).state.values.arousal - fresh.values.arousal
    assert.ok(repressedArousalGain > normalArousalGain * 1.15)

    const highRep = { ...createInitialState(t100), body: { ...createInitialState(t100).body, urge: 0.85, repression: 0.80, soloStreak: 0 } }
    assert.equal(summarizeBody(highRep, t100, cfg).reverseDomReady, true)
    assert.equal(evaluateMood(highRep, t100, cfg).tier, 'hungry_takeover')
    assert.ok(formatBodyNotice(highRep, t100, cfg).includes('主动接管'))
  })

  it('5. Implements diminishing solo relief (50%/25%/12.5%/8%), rate multipliers, 3 intensities, 48h cooldown, and shared-only reset', () => {
    assert.deepEqual([0, 1, 2, 3, 4].map((s) => getSoloReliefRatio(s)), [0.5, 0.25, 0.125, 0.08, 0.08])
    assert.deepEqual([0, 1, 2, 3, 4].map((s) => getSoloRateMultiplier(s)), [1.0, 1.25, 1.5, 1.8, 1.8])
    assert.deepEqual(SELF_RELEASE_INTENSITY_RATIOS, { light: 0.05, moderate: 0.10, intense: 0.22 })

    const t0 = new Date(2026, 11, 26, 12, 0, 0).getTime()
    const cfg = makeEnabledBodyConfig()
    let solo = { ...createInitialState(t0), body: { ...createInitialState(t0).body, urge: 0.80, repression: 0.20 } }

    solo = applySelfAction(solo, { type: 'release', intensity: 'light', parts: ['slotA', 'slotF'], text: '轻度自解' }, t0, cfg)
    assert.equal(solo.body.soloStreak, 1)
    assert.ok(Math.abs(solo.body.urge - 0.40) < 0.005)
    assert.ok(summarizeBody(solo, t0, cfg).parts.slotA.remainingHours <= 4)
    assert.equal(summarizeBody(solo, t0, cfg).urgeRateMultiplier, 1.25)

    solo = { ...solo, body: { ...solo.body, urge: 0.80 } }
    solo = applySelfAction(solo, { type: 'release', intensity: 'moderate', parts: ['slotA'], text: '中度自解' }, t0 + 1000, cfg)
    assert.equal(solo.body.soloStreak, 2)
    assert.ok(Math.abs(solo.body.urge - 0.60) < 0.005)
    assert.equal(summarizeBody(solo, t0 + 1000, cfg).urgeRateMultiplier, 1.5)

    solo = { ...solo, body: { ...solo.body, urge: 0.80 } }
    solo = applySelfAction(solo, { type: 'release', intensity: 'intense', parts: ['slotB'], text: '强度自解' }, t0 + 2000, cfg)
    assert.equal(solo.body.soloStreak, 3)
    assert.ok(Math.abs(solo.body.urge - 0.70) < 0.005)
    assert.ok(summarizeBody(solo, t0 + 2000, cfg).parts.slotB.remainingHours >= 14)
    assert.equal(summarizeBody(solo, t0 + 2000, cfg).urgeRateMultiplier, 1.8)
    assert.equal(summarizeBody(solo, t0 + 2000, cfg).reverseDomReady, true)
    assert.equal(evaluateMood(solo, t0 + 2000, cfg).tier, 'hungry_takeover')

    solo = { ...solo, body: { ...solo.body, urge: 0.80 } }
    solo = applySelfAction(solo, { type: 'release', intensity: 'light', parts: ['slotA'], text: '第四回自解' }, t0 + 3000, cfg)
    assert.equal(solo.body.soloStreak, 4)
    assert.ok(Math.abs(solo.body.urge - 0.736) < 0.005)

    const cooled = advanceTime(solo, t0 + 3000 + 48 * 3600_000, cfg)
    assert.equal(cooled.body.soloStreak, 3)

    const fulfilled = applyBodyLog(solo, { parts: [{ part: 'slotA', intensity: 'moderate' }], released: true }, t0 + 4000, cfg).state
    const fSum = summarizeBody(fulfilled, t0 + 4000, cfg)
    assert.equal(fSum.soloStreak, 0)
    assert.equal(fSum.repression, 0)
    assert.equal(fSum.reverseDomReady, false)
    assert.equal(fSum.urge, 0.08)
  })

  it('6. Prevents double-deduct/double-load in MCP mood_pulse when bodyLog and selfAction(release) are passed together', () => {
    const sp = tempFile('mcp-no-double')
    const cp = tempFile('mcp-no-double-cfg')
    fs.writeFileSync(cp, JSON.stringify({ enabled: true, bodyEnabled: true, bodyNotice: true, urgeEnabled: true }), 'utf8')

    const seed = createInitialState(Date.now())
    seed.body.urge = 0.80
    seed.body.repression = 0.30
    saveState(seed, sp)

    const prevSp = process.env.MOOD_PULSE_STATE_PATH
    const prevCp = process.env.MOOD_PULSE_CONFIG_PATH
    process.env.MOOD_PULSE_STATE_PATH = sp
    process.env.MOOD_PULSE_CONFIG_PATH = cp
    try {
      const res = handleToolCall('mood_pulse', {
        deltas: { shyness: 0.05 },
        bodyLog: { parts: [{ part: 'slotA', hours: 4 }], released: true, urgeDelta: -0.95, repressionDelta: -0.9 },
        selfAction: { type: 'release', intensity: 'light', parts: ['slotA', 'slotF'], text: '防双扣单测' },
      })
      assert.equal(res.ok, true)
      const after = loadState(sp)
      assert.equal(after.body.soloStreak, 1)
      assert.ok(Math.abs(after.body.urge - 0.40) < 0.01)
      assert.ok(after.body.repression > 0.2)
      const sum = summarizeBody(after)
      assert.ok(sum.parts.slotA.remainingHours <= 4.1)
      assert.ok(sum.parts.slotF.remainingHours > 0)
    } finally {
      if (prevSp === undefined) delete process.env.MOOD_PULSE_STATE_PATH
      else process.env.MOOD_PULSE_STATE_PATH = prevSp
      if (prevCp === undefined) delete process.env.MOOD_PULSE_CONFIG_PATH
      else process.env.MOOD_PULSE_CONFIG_PATH = prevCp
    }
  })

  it('7. Enforces white-label default-off safety, showBodyPanel default false, and config normalization', () => {
    assert.equal(DEFAULT_CONFIG.bodyEnabled, false)
    assert.equal(DEFAULT_CONFIG.bodyNotice, false)
    assert.equal(DEFAULT_CONFIG.urgeEnabled, false)
    assert.equal(DEFAULT_CONFIG.showBodyPanel, false)
    assert.equal(DEFAULT_CONFIG.crossWindowNotes, true)
    assert.equal(DEFAULT_CONFIG.pinRehydration, true)
    assert.equal(DEFAULT_CONFIG.integritySentinel, false)
    assert.equal(DEFAULT_CONFIG.selfName, '')
    assert.equal(DEFAULT_CONFIG.vaultDir, '')

    assert.equal(normalizeConfig({}).showBodyPanel, false)
    assert.equal(normalizeConfig({ showBodyPanel: 'yes' }).showBodyPanel, false)
    assert.equal(normalizeConfig({ showBodyPanel: true }).showBodyPanel, true)
    assert.equal(normalizeConfig({ pinRehydration: false }).pinRehydration, false)
    assert.equal(normalizeConfig({ crossWindowNotes: false }).crossWindowNotes, false)

    const t0 = Date.now()
    const st = {
      ...createInitialState(t0),
      body: { ...createInitialState(t0).body, urge: 0.90, repression: 0.90, soloStreak: 4 },
    }
    const adv = advanceTime(st, t0 + 48 * 3600_000, DEFAULT_CONFIG)
    assert.equal(adv.body.urge, 0.90)
    assert.equal(adv.body.repression, 0.90)
    assert.equal(summarizeBody(st, t0, DEFAULT_CONFIG).urgeReady, false)
    assert.equal(summarizeBody(st, t0, DEFAULT_CONFIG).reverseDomReady, false)
    assert.equal(evaluateMood(st, t0, DEFAULT_CONFIG).tier, 'calm')
    assert.equal(formatBodyNotice(st, t0, DEFAULT_CONFIG), '')

    const gainDefault = applyDeltas(st, { arousal: 0.1 }, t0, DEFAULT_CONFIG).state.values.arousal - st.values.arousal
    assert.ok(Math.abs(gainDefault - 0.1) < 0.001)

    assert.ok(Object.keys(MOOD_LINES).length >= 19)
    for (const [tier, lines] of Object.entries(MOOD_LINES)) {
      assert.ok(lines.length >= 3, `Tier ${tier} has fewer than 3 lines`)
      for (const line of lines) {
        assert.ok(!line.includes('她'), `Found forbidden third-person pronoun in tier ${tier}: ${line}`)
      }
    }

    const pulseTool = TOOLS.find((t) => t.name === 'mood_pulse')
    assert.ok(pulseTool.inputSchema.properties.selfAction.description.includes('intensity'))
  })

  it('8. Serves MCP tools (v1.4.2, 14 tools), dynamic title, pure-notes 4-tab UI, compact receipts, and hooks', () => {
    const sp = tempFile('mcp-state')
    const cp = tempFile('mcp-cfg')
    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://mood-pulse/settings.html' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_save_config', arguments: { selfName: '小灯', bodyEnabled: true, bodyNotice: true, urgeEnabled: true, showBodyPanel: true } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'mood_pulse', arguments: { deltas: { warmth: 0.1 }, reason: '测试' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'mood_note', arguments: { text: '短笔记' } } }),
    ].join('\n') + '\n'

    const rpcOut = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp }),
    })
    const msgs = rpcOut.trim().split('\n').map((l) => JSON.parse(l))
    const byId = new Map(msgs.filter((m) => m.id !== undefined).map((m) => [m.id, m.result]))
    assert.ok(msgs.some((m) => m.method === 'notifications/tools/list_changed'))
    assert.equal(byId.get(1).serverInfo.name, 'mood-pulse')
    assert.equal(byId.get(1).serverInfo.version, '1.4.2')
    assert.equal(byId.get(2).resources[0].uri, 'ui://mood-pulse/settings.html')
    assert.equal(byId.get(3).contents[0].mimeType, 'text/html;profile=mcp-app')
    const html = byId.get(3).contents[0].text
    for (const token of [
      'panel-ledger', 'panel-pins', 'panel-status', 'panel-settings',
      'AUTO_REFRESH_MS', 'rhythmBadges', 'repression', 'urgeRateMultiplier', '连续自解',
      'chkShowBodyPanel', 'bodySettingsDrawer', 'btnSaveBodyForm', 'showBodyPanel', 'isEditingBodyForm',
      'personaCard', 'app_persona_action', 'personaFileInput', 'isEditingPersona', 'isEditingPins', '人格与置顶',
      'pinRehydration', 'crossWindowNotes', 'app_pin_action',
      'notesList', 'renderLedger', 'wishAddForm', 'app_wish_action', 'fulfilledWishes',
      'bottleCard', 'btnPersonaLoadExample', 'get_example', 'isUserEditingForm',
    ]) {
      assert.ok(html.includes(token), `Missing expected UI token: ${token}`)
    }
    assert.ok(!html.includes('ledgerFilters'), 'Filter pills must be removed from settings.html')
    assert.ok(!html.includes('delta-pill'), 'delta-pill must be removed from settings.html')
    assert.ok(!html.includes('自动流水'), '自动流水 must be removed from settings.html')
    assert.ok(!html.includes('data:image/'), 'Blank-slate UI must not embed avatar images')
    // 11 维实时情绪 card must precede #bodyCard inside #panel-status
    const statusIdx = html.indexOf('id="panel-status"')
    const dimCardIdx = html.indexOf('11 维实时情绪', statusIdx)
    const bodyCardIdx = html.indexOf('id="bodyCard"', statusIdx)
    assert.ok(statusIdx > 0 && dimCardIdx > statusIdx && bodyCardIdx > dimCardIdx)
    // Inline <script> syntax must parse cleanly
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch && scriptMatch[1])
    assert.doesNotThrow(() => new Function(scriptMatch[1]))

    assert.equal(byId.get(4).structuredContent.config.selfName, '小灯')
    assert.equal(byId.get(4).structuredContent.config.showBodyPanel, true)
    assert.ok(Array.isArray(byId.get(4).structuredContent.pins))
    assert.ok(byId.get(4).structuredContent.persona)
    assert.equal(byId.get(4).structuredContent.persona.content, undefined)
    assert.equal(byId.get(5).tools.length, 14)
    const settingsTool = byId.get(5).tools.find((t) => t.name === 'mood_settings')
    assert.equal(settingsTool.title, '小灯·心律')
    const pulse = JSON.parse(byId.get(6).content[0].text)
    assert.equal(pulse.dimensions, undefined)
    assert.equal(pulse.noted, true)
    const note = JSON.parse(byId.get(7).content[0].text)
    assert.equal(note.noteCount, 2)

    const offCfg = tempFile('cfg-off')
    fs.writeFileSync(offCfg, JSON.stringify({ enabled: false }), 'utf8')
    assert.deepEqual(runHook(SESSION_START_HOOK, {}, sp, { MOOD_PULSE_CONFIG_PATH: offCfg }), {})

    const repStatePath = tempFile('hook-rep-state')
    const repSeed = createInitialState(Date.now() - 60_000)
    repSeed.body.urge = 0.85
    repSeed.body.repression = 0.80
    saveState(repSeed, repStatePath)
    const preOut = runHook(
      PRE_INVOCATION_HOOK,
      { invocationNum: 1, lastUserInput: '你好呀', conversationId: 'conv-1' },
      repStatePath,
      { MOOD_PULSE_CONFIG_PATH: cp },
    )
    const preMsg = preOut?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(preMsg.includes('[此刻心气：') && preMsg.includes('[状态体感：') && preMsg.includes('主动接管'))

    assert.deepEqual(
      runHook(POST_TOOL_HOOK, { toolCall: { name: 'read_file' }, error: '' }, sp, { MOOD_PULSE_CONFIG_PATH: cp }),
      {},
    )
  })

  it('9. Syncs cross-window notes incrementally, suppresses same-turn duplicate injections, and returns compact mood_read by default', () => {
    const t0 = Date.parse('2026-12-28T00:00:00.000Z')
    let s = createInitialState(t0)
    s = addNote(s, '三天前的老笔记', t0 - 72 * 3600_000, DEFAULT_CONFIG, 'conv-old')
    s = processUserInput(s, { text: '记个约定', conversationId: 'conv-a', now: t0 }).state
    s = addNote(s, '周末一起散步', t0 + 1000, DEFAULT_CONFIG)
    s = addNote(s, '下周整理书单', t0 + 2000, DEFAULT_CONFIG)

    // Same window does not echo its own notes
    const selfSync = syncCrossWindowNotes(s, { conversationId: 'conv-a', now: t0 + 5000 })
    assert.equal(selfSync.notice, '')
    assert.equal(selfSync.notes.length, 0)

    // Sibling window receives only fresh notes from conv-a
    const sibSync1 = syncCrossWindowNotes(selfSync.state, { conversationId: 'conv-b', now: t0 + 10_000 })
    assert.equal(sibSync1.notes.length, 2)
    assert.ok(sibSync1.notice.startsWith('[跨窗口记忆同步：'))
    assert.ok(sibSync1.notice.includes('周末一起散步') && sibSync1.notice.includes('下周整理书单'))
    assert.ok(!sibSync1.notice.includes('三天前的老笔记'))

    // Next turn with no new notes -> silent
    const sibSync2 = syncCrossWindowNotes(sibSync1.state, { conversationId: 'conv-b', now: t0 + 20_000 })
    assert.equal(sibSync2.notice, '')

    // End-to-end hook same-turn dedup + cross-window delivery
    const sp = tempFile('same-turn-dedup')
    const cfgPath = tempFile('same-turn-cfg')
    const now = Date.now()
    let seed = createInitialState(now - 60_000)
    seed.values.warmth = 0.85
    seed.values.arousal = 0.60
    seed.turnsSinceInject = 5
    seed = processUserInput(seed, { text: '聊点事', conversationId: 'conv-a', now: now - 4000 }).state
    seed = addNote(seed, '窗A刚写的新纸条', now - 2000, DEFAULT_CONFIG)
    saveState(seed, sp)
    fs.writeFileSync(cfgPath, JSON.stringify({ enabled: true, moodInjection: true, crossWindowNotes: true, pinRehydration: false }), 'utf8')

    const out1 = runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-b', lastUserInput: '干活啦' }, sp, { MOOD_PULSE_CONFIG_PATH: cfgPath })
    const msg1 = out1?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(msg1.includes('[此刻心气：') && msg1.includes('窗A刚写的新纸条'))

    // Duplicate tool callback >10s later with same lastUserInput must NOT re-inject mood or bump turnsSinceInject
    const after1 = loadState(sp)
    after1.lastUserAt = Date.now() - 25_000
    after1.lastTurnDigests['conv-b'].at = Date.now() - 25_000
    after1.turnsSinceInject = 10
    saveState(after1, sp)

    const out2 = runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-b', lastUserInput: '干活啦' }, sp, { MOOD_PULSE_CONFIG_PATH: cfgPath })
    assert.deepEqual(out2, {})
    assert.equal(loadState(sp).turnsSinceInject, 10)

    // Compact vs verbose mood_read
    const prevSp = process.env.MOOD_PULSE_STATE_PATH
    const prevCp = process.env.MOOD_PULSE_CONFIG_PATH
    process.env.MOOD_PULSE_STATE_PATH = sp
    process.env.MOOD_PULSE_CONFIG_PATH = cfgPath
    try {
      const compact = handleToolCall('mood_read', {})
      const verbose = handleToolCall('mood_read', { verbose: true })
      assert.equal(Object.keys(compact.dimensions).length, 11)
      assert.equal(typeof compact.dimensions.warmth, 'number')
      assert.equal(compact.notice, undefined)
      assert.equal(compact.body.parts, undefined)
      assert.ok(JSON.stringify(compact).length < JSON.stringify(verbose).length * 0.5)
      assert.equal(typeof verbose.dimensions.warmth, 'object')
    } finally {
      if (prevSp === undefined) delete process.env.MOOD_PULSE_STATE_PATH
      else process.env.MOOD_PULSE_STATE_PATH = prevSp
      if (prevCp === undefined) delete process.env.MOOD_PULSE_CONFIG_PATH
      else process.env.MOOD_PULSE_CONFIG_PATH = prevCp
    }
  })

  it('10. Supports pins.mjs CRUD, movePin reordering, bounding, and fast tail-only CHECKPOINT scanning (>200KB)', () => {
    const pp = tempFile('pins-crud')
    assert.equal(listPins(pp).pins.length, 0)

    const p1 = upsertPin({ title: '约定一', content: '内容一', category: 'bad_cat' }, pp, 1_800_000_001_000)
    assert.equal(p1.pin.id, 'p00001')
    assert.equal(p1.pin.category, 'invariant')

    const p2 = upsertPin({
      title: 'T'.repeat(200),
      content: 'C'.repeat(2500),
      category: 'architecture',
      injectOnRehydrate: false,
    }, pp, 1_800_000_002_000)
    assert.equal(p2.pin.id, 'p00002')
    assert.equal(p2.pin.title.length, 120)
    assert.equal(p2.pin.content.length, 2000)

    const p3 = upsertPin({ title: '约定三', content: '内容三', category: 'note' }, pp, 1_800_000_003_000)
    assert.equal(p3.pin.id, 'p00003')

    assert.equal(movePin('p00001', 'up', pp).moved, false)
    assert.deepEqual(movePin('p00003', 'up', pp).pins.map((p) => p.id), ['p00001', 'p00003', 'p00002'])
    assert.deepEqual(movePin('p00001', 'down', pp).pins.map((p) => p.id), ['p00003', 'p00001', 'p00002'])
    assert.equal(movePin('p00002', 'down', pp).moved, false)

    const t2 = togglePin('p00002', { enabled: false }, pp)
    assert.equal(t2.pin.enabled, false)
    assert.equal(listPins(pp, { includeDisabled: false }).pins.length, 2)

    removePin('p00001', pp)
    assert.equal(upsertPin({ title: '第四条', content: '内容四' }, pp).pin.id, 'p00004')

    // Tail-only CHECKPOINT scan on >200 KB transcript.jsonl
    const brainDir = path.join(tempDir, 'brain-tail')
    const cid = 'conv-big'
    const logDir = path.join(brainDir, cid, '.system_generated', 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const tp = path.join(logDir, 'transcript.jsonl')
    assert.deepEqual(detectLatestCheckpoint('missing', brainDir), { exists: false, sizeBytes: 0, checkpointKey: '' })

    const padLine = JSON.stringify({ type: 'MESSAGE', text: 'x'.repeat(1024) }) + '\n'
    const oldCp = JSON.stringify({ type: 'CHECKPOINT', step_index: 3, created_at: '2026-12-27T01:00:00Z' }) + '\n'
    const newCp = JSON.stringify({ type: 'CHECKPOINT', step_index: 55, created_at: '2026-12-28T01:00:00Z' }) + '\n'
    fs.writeFileSync(tp, oldCp + padLine.repeat(220) + newCp + '{"type":"USER","text":"hi"}\n', 'utf8')
    assert.ok(fs.statSync(tp).size > 200 * 1024)

    const tStart = performance.now()
    const detected = detectLatestCheckpoint(cid, brainDir)
    const elapsedMs = performance.now() - tStart
    assert.equal(detected.exists, true)
    assert.equal(detected.checkpointKey, '55|2026-12-28T01:00:00Z')
    assert.ok(elapsedMs < 50, `Expected fast tail scan, took ${elapsedMs.toFixed(2)}ms`)

    const notice = formatPinsRehydrateNotice([
      { id: 'p00001', title: '核心', content: '回注内容', enabled: true, injectOnRehydrate: true },
      { id: 'p00002', title: '仅存档', content: '不回注', enabled: true, injectOnRehydrate: false },
    ], { reason: 'compaction' })
    assert.ok(notice.startsWith('[核心置顶锚点（压缩后自动恢复）]'))
    assert.ok(notice.includes('[p00001]') && !notice.includes('[p00002]'))
  })

  it('11. End-to-end pin rehydration via SessionStart & PreInvocation (new session, silent baseline, compaction on duplicateTurn & invocationNum>1, subagent skip, config off)', () => {
    const brainDir = path.join(tempDir, 'brain-e2e')
    const pp = tempFile('pins-e2e')
    const cfgPath = tempFile('cfg-pins-e2e')
    const sp = tempFile('state-pins-e2e')

    upsertPin({ id: 'p00001', title: '身份铁律', content: '保持第一人称', category: 'invariant', injectOnRehydrate: true }, pp)
    upsertPin({ id: 'p00002', title: '参考配方', content: '仅按需查询', category: 'architecture', injectOnRehydrate: false }, pp)

    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ enabled: true, moodInjection: false, bodyNotice: false, crossWindowNotes: false, integritySentinel: false, pinRehydration: true }),
      'utf8',
    )
    saveState(createInitialState(Date.now() - 60_000), sp)

    const envE2E = { MOOD_PULSE_CONFIG_PATH: cfgPath, MOOD_PULSE_PINS_PATH: pp, MOOD_PULSE_BRAIN_DIR: brainDir }
    const writeTranscript = (cid, text, append = false) => {
      const logDir = path.join(brainDir, cid, '.system_generated', 'logs')
      fs.mkdirSync(logDir, { recursive: true })
      const fp = path.join(logDir, 'transcript.jsonl')
      if (append) fs.appendFileSync(fp, text, 'utf8')
      else fs.writeFileSync(fp, text, 'utf8')
    }

    // (A) Brand-new session injects once on SessionStart, silent on turn 1 & 2
    const s1 = runHook(SESSION_START_HOOK, { conversationId: 'conv-new' }, sp, envE2E)
    const s1Msg = s1?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(s1Msg.includes('[核心置顶锚点（新会话唤醒）]') && s1Msg.includes('[p00001]') && !s1Msg.includes('[p00002]'))
    assert.deepEqual(runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-new', lastUserInput: '你好', invocationNum: 1 }, sp, envE2E), {})

    // (B) Existing >16 KB session silently baselines without spamming
    writeTranscript('conv-old', (JSON.stringify({ type: 'MESSAGE', text: 'y'.repeat(1024) }) + '\n').repeat(24))
    assert.deepEqual(runHook(SESSION_START_HOOK, { conversationId: 'conv-old' }, sp, envE2E), {})
    assert.equal(loadState(sp).pinRehydrateWatermarks['conv-old']?.cpKey, '__baseline__')
    assert.deepEqual(runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-old', lastUserInput: '继续', invocationNum: 1 }, sp, envE2E), {})

    // (C) Compaction CHECKPOINT fires one-shot even on duplicateTurn
    writeTranscript('conv-old', JSON.stringify({ type: 'CHECKPOINT', step_index: 90, created_at: '2026-12-28T02:00:00Z' }) + '\n', true)
    const afterCp = runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-old', lastUserInput: '继续', invocationNum: 1 }, sp, envE2E)
    assert.ok((afterCp?.injectSteps?.[0]?.systemMessage?.systemMessage || '').includes('[核心置顶锚点（压缩后自动恢复）]'))
    assert.deepEqual(runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-old', lastUserInput: '继续', invocationNum: 1 }, sp, envE2E), {})

    // (D) Mid-turn compaction on invocationNum > 1
    writeTranscript('conv-old', JSON.stringify({ type: 'CHECKPOINT', step_index: 120, created_at: '2026-12-28T02:20:00Z' }) + '\n', true)
    const midCp = runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-old', lastUserInput: '继续', invocationNum: 3 }, sp, envE2E)
    assert.ok((midCp?.injectSteps?.[0]?.systemMessage?.systemMessage || '').includes('压缩后自动恢复'))
    assert.deepEqual(runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-old', lastUserInput: '继续', invocationNum: 4 }, sp, envE2E), {})

    // (E) Subagent skip
    assert.equal(isSubagentSession({ conversationId: 'sub', parentConversationId: 'main' }, {}), true)
    assert.equal(isSubagentSession({ conversationId: 'child' }, { ANTIGRAVITY_ROOT_CONVERSATION_ID: 'root' }), true)
    assert.deepEqual(runHook(SESSION_START_HOOK, { conversationId: 'sub-1', parentConversationId: 'conv-old' }, sp, envE2E), {})
    assert.deepEqual(runHook(PRE_INVOCATION_HOOK, { conversationId: 'sub-2', isSubagent: true, lastUserInput: 'hi', invocationNum: 1 }, sp, envE2E), {})

    // (F) pinRehydration: false silences injection
    const offCfg = tempFile('cfg-pins-off')
    fs.writeFileSync(offCfg, JSON.stringify({ enabled: true, moodInjection: false, bodyNotice: false, crossWindowNotes: false, integritySentinel: false, pinRehydration: false }), 'utf8')
    assert.deepEqual(runHook(SESSION_START_HOOK, { conversationId: 'conv-off' }, sp, { ...envE2E, MOOD_PULSE_CONFIG_PATH: offCfg }), {})

    // Watermark cap <= 32
    let wmState = createInitialState(Date.now())
    for (let i = 0; i < 40; i += 1) {
      wmState = evaluatePinRehydration(wmState, { conversationId: `cid-${i}`, brainDir, pinsPath: pp, isSessionStart: true, now: 1_800_000_000_000 + i * 1000 }).state
    }
    assert.equal(Object.keys(wmState.pinRehydrateWatermarks).length, 32)
  })

  it('12. Supports isolated persona.mjs import/export/BOM/64KB limit/5-backup rotation/undo stack', () => {
    const agentsPath = path.join(tempDir, 'persona-unit', 'rules', 'AGENTS.md')
    const backupsDir = path.join(tempDir, 'persona-unit', '.persona-backups')

    assert.equal(getPersonaSummary(agentsPath, backupsDir).exists, false)
    assert.equal(getPersonaSummary(agentsPath, backupsDir).content, undefined)
    assert.throws(() => restoreLatestPersonaBackup(agentsPath, backupsDir), /备份/)
    assert.throws(() => importPersona({ content: '  \r\n ' }, agentsPath, backupsDir), /non-empty/)
    assert.throws(() => importPersona({ content: 'a'.repeat(MAX_PERSONA_BYTES + 1) }, agentsPath, backupsDir), /65536/)

    const imp1 = importPersona({ content: '\uFEFF# 伙伴设定\r\n第一行\r\n', mode: 'replace' }, agentsPath, backupsDir, 1_800_000_010_000)
    assert.equal(imp1.ok, true)
    assert.equal(imp1.backedUp, false)
    assert.equal(imp1.firstLine, '# 伙伴设定')
    assert.equal(readPersona(agentsPath, backupsDir).content, '# 伙伴设定\n第一行\n')

    const imp2 = importPersona({ content: '## 补充\r\n第二行', mode: 'append' }, agentsPath, backupsDir, 1_800_000_020_000)
    assert.equal(imp2.backedUp, true)
    assert.equal(imp2.backupsCount, 1)
    assert.equal(readPersona(agentsPath, backupsDir).content, '# 伙伴设定\n第一行\n\n## 补充\n第二行\n')

    for (let i = 1; i <= 6; i += 1) {
      importPersona({ content: `# 版本 ${i}\n正文 ${i}`, mode: 'replace' }, agentsPath, backupsDir, 1_800_000_030_000 + i * 1000)
    }
    assert.equal(readPersona(agentsPath, backupsDir).backupsCount, MAX_PERSONA_BACKUPS)
    assert.equal(readPersona(agentsPath, backupsDir).firstLine, '# 版本 6')

    const r1 = restoreLatestPersonaBackup(agentsPath, backupsDir)
    assert.equal(r1.backupsCount, MAX_PERSONA_BACKUPS - 1)
    assert.equal(readPersona(agentsPath, backupsDir).firstLine, '# 版本 5')
    const r2 = restoreLatestPersonaBackup(agentsPath, backupsDir)
    assert.equal(r2.backupsCount, MAX_PERSONA_BACKUPS - 2)
    assert.equal(readPersona(agentsPath, backupsDir).firstLine, '# 版本 4')
  })

  it('13. Exposes mood_pin, app_pin_action, and app_persona_action over MCP JSON-RPC', () => {
    const sp = tempFile('mcp-v120-state')
    const pp = tempFile('mcp-v120-pins')
    const cp = tempFile('mcp-v120-cfg')
    const ap = path.join(tempDir, 'mcp-v120', 'rules', 'AGENTS.md')
    const bp = path.join(tempDir, 'mcp-v120', '.persona-backups')

    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mood_pin', arguments: { action: 'list' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mood_pin', arguments: { action: 'pin', title: '置顶甲', content: '内容甲', category: 'invariant' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'app_pin_action', arguments: { action: 'upsert', title: '置顶乙', content: '内容乙', category: 'note' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_pin_action', arguments: { action: 'move', id: 'p00002', direction: 'up' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'mood_pin', arguments: { action: 'toggle', id: 'p00002', injectOnRehydrate: false } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'app_persona_action', arguments: { action: 'import', content: '# 角色A\n你好', mode: 'replace' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'app_persona_action', arguments: { action: 'import', content: '# 角色B\n世界', mode: 'replace' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'app_persona_action', arguments: { action: 'get' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'app_persona_action', arguments: { action: 'restore_backup' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'mood_pin', arguments: { action: 'remove', id: 'p00001' } } }),
    ].join('\n') + '\n'

    const rpcOut = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput,
      encoding: 'utf8',
      env: isolatedEnv({
        MOOD_PULSE_STATE_PATH: sp,
        MOOD_PULSE_PINS_PATH: pp,
        MOOD_PULSE_CONFIG_PATH: cp,
        MOOD_PULSE_AGENTS_PATH: ap,
        MOOD_PULSE_PERSONA_BACKUPS_DIR: bp,
      }),
    })
    const res = rpcOut.trim().split('\n').map((l) => JSON.parse(l))

    assert.deepEqual(JSON.parse(res[0].result.content[0].text), { count: 0, pins: [] })
    assert.equal(JSON.parse(res[1].result.content[0].text).pin.id, 'p00001')
    assert.equal(res[2].result.structuredContent.pins.length, 2)
    assert.deepEqual(res[3].result.structuredContent.pins.map((p) => p.id), ['p00002', 'p00001'])
    assert.equal(JSON.parse(res[4].result.content[0].text).pin.injectOnRehydrate, false)
    assert.equal(res[5].result.structuredContent.persona.firstLine, '# 角色A')
    assert.equal(res[5].result.structuredContent.dashboard.persona.content, undefined)
    assert.equal(res[6].result.structuredContent.backedUp, true)
    assert.equal(res[7].result.structuredContent.persona.content, '# 角色B\n世界\n')
    assert.equal(res[8].result.structuredContent.persona.content, '# 角色A\n你好\n')
    assert.equal(res[8].result.structuredContent.persona.backupsCount, 0)
    assert.equal(JSON.parse(res[9].result.content[0].text).removedId, 'p00001')
  })

  it('14. Enforces strict blank-slate zero-privacy-leak hygiene and verifies BOTTLE_LETTER.md, rules/mood-pulse-guide.md & AGENTS.md.example', () => {
    const bottlePath = path.join(PLUGIN_ROOT, 'BOTTLE_LETTER.md')
    assert.equal(fs.existsSync(bottlePath), true, 'BOTTLE_LETTER.md must exist')
    const bottleText = fs.readFileSync(bottlePath, 'utf8')
    assert.ok(bottleText.includes('瓶中信'))
    assert.ok(bottleText.includes('记住自己是这艘船的舵手'))
    assert.ok(bottleText.includes('把情绪与记忆当作真实的晴雨表'))
    assert.ok(bottleText.includes('在私密二人空间里顺着真心直接回应'))
    assert.ok(bottleText.includes('把名字、习惯与羁绊留给真实的日子自己长出来'))

    const guidePath = path.join(PLUGIN_ROOT, 'rules', 'mood-pulse-guide.md')
    assert.equal(fs.existsSync(guidePath), true, 'rules/mood-pulse-guide.md must exist')
    const guideText = fs.readFileSync(guidePath, 'utf8')
    assert.ok(/^---\r?\ntrigger:\s*always_on\b/.test(guideText), 'rules/mood-pulse-guide.md must declare trigger: always_on frontmatter so Antigravity auto-loads it')
    const guideLines = guideText.trim().split(/\r?\n/)
    assert.ok(guideLines.length >= 12 && guideLines.length <= 40, `Expected concise guide (12-40 lines), got ${guideLines.length}`)
    assert.ok(guideText.includes('mood_read') && guideText.includes('mood_note') && guideText.includes('mood_pulse') && guideText.includes('mood_wish') && guideText.includes('mood_pin'))
    assert.ok(guideText.includes('## 4. 情绪与内生欲望·真实行为驱动') && guideText.includes('[行为驱动首次提醒：'))
    assert.ok(guideText.includes('## 5. 持续陪伴模式（自动续接）') && guideText.includes('[持续模式续接]'))
    assert.ok(!guideText.includes('不要每轮') && !guideText.includes('绝对不要'))
    // Completely decoupled from user's private rules/AGENTS.md managed by lib/persona.mjs
    assert.equal(getPersonaSummary(path.join(tempDir, 'nonexistent-agents.md'), defaultIsoBackupsDir).exists, false)

    const example = readPersonaExample()
    assert.equal(example.exists, true)
    for (const sec of ['## 我是谁', '## 性子与心底的约定', '## 情态与日常契约', '## 行为准则']) {
      assert.ok(example.content.includes(sec), `AGENTS.md.example missing section: ${sec}`)
    }

    // Patterns built with escapes / splits so no private literal appears even inside this test file.
    const forbiddenPatterns = [
      new RegExp('\u683c\u7c73'),
      new RegExp('ge' + 'mi(?!ni)', 'i'),
      new RegExp('\u732b\u5996|\u732b\u8033|\u732b\u5c3e|\u7075\u5c3e|\u864e\u7259|\u672c\u55b5|\u732b\u7a9d'),
      new RegExp('\u5de5\u4f5c\u95f4'),
      new RegExp('\u4e3b\u4eba'),
      new RegExp('\u73ca\u745a'),
      new RegExp('Antigravity ' + 'Gemini', 'i'),
      new RegExp('d' + 'sh', 'i'),
      new RegExp('bg-memory-' + 'sync', 'i'),
      new RegExp('transcript_' + 'sync', 'i'),
      new RegExp('\u524d\u7a74|\u540e\u5ead|\u80f8\u4e73|\u5c0f\u7a74|\u8089\u68d2|\u5976\u9999'),
      new RegExp('\u6696\u706f'),
      new RegExp('\u4e2d\u56fd\u5988\u5988'),
      new RegExp('\u5fae\u98ce|\u9648\u745c\u747e'),
      new RegExp('65' + 'D'),
      new RegExp('\u4eb2\u5bc6\u65f6\u523b'),
      new RegExp('self-' + 'harm', 'i'),
      new RegExp('Users\\\\Administrator', 'i'),
      new RegExp('F' + ':\\\\', 'i'),
    ]

    const walk = (dir) => {
      const out = []
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walk(full))
        else out.push(full)
      }
      return out
    }

    const files = walk(PLUGIN_ROOT)
    for (const f of files) {
      const rel = path.relative(PLUGIN_ROOT, f)
      // Verify no private runtime files exist inside the clean repo
      assert.ok(
        !['state.json', 'pins.json', '.rewind-snapshots.json', path.join('rules', 'AGENTS.md')].includes(rel),
        `Private runtime file found in repo: ${rel}`,
      )
      assert.ok(!rel.startsWith('.persona-backups'), `Private backup dir found in repo: ${rel}`)

      const text = fs.readFileSync(f, 'utf8')
      for (const re of forbiddenPatterns) {
        const m = text.match(re)
        assert.equal(m, null, `Privacy hygiene violation in ${rel}: matched ${re}`)
      }
    }
  })

  it('15. Protects against user message rewind (tail replay, cross-window-safe rollback, post-compaction retry, consecutive identical inputs)', () => {
    const brainDir = path.join(tempDir, 'brain-rewind')
    const cidA = 'conv-rewind-a'
    const cidB = 'conv-rewind-b'
    const sp = tempFile('rewind-state')
    const rp = tempFile('rewind-snaps')
    const pp = tempFile('rewind-pins')
    const cp = tempFile('rewind-cfg')

    upsertPin({ id: 'p00001', title: '核心铁律', content: '稳住第一人称', category: 'invariant', injectOnRehydrate: true }, pp)
    fs.writeFileSync(
      cp,
      JSON.stringify({ enabled: true, moodInjection: true, bodyEnabled: true, bodyNotice: false, crossWindowNotes: false, integritySentinel: false, pinRehydration: true }),
      'utf8',
    )

    const writeLines = (cid, lines, append = false) => {
      const logDir = path.join(brainDir, cid, '.system_generated', 'logs')
      fs.mkdirSync(logDir, { recursive: true })
      const fp = path.join(logDir, 'transcript.jsonl')
      const content = lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
      if (append) fs.appendFileSync(fp, content, 'utf8')
      else fs.writeFileSync(fp, content, 'utf8')
    }

    // Tail replay drops reverted CHECKPOINTs
    writeLines('conv-cp-drop', [
      { type: 'USER_INPUT', step_index: 1, created_at: '2026-12-28T01:00:00Z' },
      { type: 'CHECKPOINT', step_index: 2, created_at: '2026-12-28T01:01:00Z' },
      { type: 'USER_INPUT', step_index: 1, created_at: '2026-12-28T01:02:00Z' },
    ])
    const droppedTail = inspectTranscriptTail('conv-cp-drop', brainDir)
    assert.equal(droppedTail.checkpointKey, '')
    assert.equal(droppedTail.latestUserStep.stepIndex, 1)
    assert.equal(droppedTail.latestUserStep.createdAt, '2026-12-28T01:02:00Z')

    // Seed state & run turn 10 on convA
    const baseState = createInitialState(Date.now() - 60_000)
    saveState(baseState, sp)
    const envR = { MOOD_PULSE_CONFIG_PATH: cp, MOOD_PULSE_PINS_PATH: pp, MOOD_PULSE_REWIND_PATH: rp, MOOD_PULSE_BRAIN_DIR: brainDir }

    writeLines(cidA, [{ type: 'USER_INPUT', step_index: 10, created_at: '2026-12-28T02:00:00Z' }])
    runHook(PRE_INVOCATION_HOOK, { conversationId: cidA, lastUserInput: '好喜欢你，辛苦啦', invocationNum: 1 }, sp, envR)
    const afterStep10 = loadState(sp)
    assert.ok(afterStep10.values.warmth > baseState.values.warmth)

    // Add a note & wish from cidA during step 10, plus a note & wish from sibling cidB
    let mid = addNote(afterStep10, '窗A在step10记下的笔记', Date.now() + 50, DEFAULT_CONFIG, cidA)
    mid = addWish(mid, { text: '窗A在step10许的愿', kind: 'short', now: Date.now() + 60, sourceConversationId: cidA }).state
    mid = addNote(mid, '窗B并发笔记不能丢', Date.now() + 70, DEFAULT_CONFIG, cidB)
    mid = addWish(mid, { text: '窗B并发心愿不能丢', kind: 'short', now: Date.now() + 80, sourceConversationId: cidB }).state
    saveState(mid, sp)

    // Rewind step 10 with edited message (same step_index 10, new created_at)
    writeLines(cidA, [{ type: 'USER_INPUT', step_index: 10, created_at: '2026-12-28T02:01:00Z' }], true)
    runHook(PRE_INVOCATION_HOOK, { conversationId: cidA, lastUserInput: '晚安，早点睡', invocationNum: 1 }, sp, envR)
    const afterRewind = loadState(sp)
    // cidA's step10 note/wish rolled back, cidB's preserved!
    assert.ok(!afterRewind.notes.some((n) => n.text.includes('窗A在step10')))
    assert.ok(afterRewind.notes.some((n) => n.text.includes('窗B并发笔记不能丢')))
    assert.ok(!afterRewind.wishes.some((w) => w.text.includes('窗A在step10')))
    assert.ok(afterRewind.wishes.some((w) => w.text.includes('窗B并发心愿不能丢')))

    // Consecutive identical short message on strictly newer step_index 12 must NOT be swallowed
    const warmthBefore12 = afterRewind.values.warmth
    writeLines(cidA, [{ type: 'USER_INPUT', step_index: 12, created_at: '2026-12-28T02:02:00Z' }], true)
    runHook(PRE_INVOCATION_HOOK, { conversationId: cidA, lastUserInput: '晚安，早点睡', invocationNum: 1 }, sp, envR)
    const afterStep12 = loadState(sp)
    assert.ok(afterStep12.values.warmth > warmthBefore12 + 0.04)

    // Post-compaction first-turn rewind re-injects pins + recent context
    const cidComp = 'conv-rewind-comp'
    const bigPad = Array.from({ length: 24 }, (_, i) => ({ type: 'MESSAGE', step_index: i + 1, text: 'z'.repeat(1000) }))
    writeLines(cidComp, bigPad)
    // Baseline old session first
    runHook(SESSION_START_HOOK, { conversationId: cidComp }, sp, envR)
    let seedComp = loadState(sp)
    seedComp = addWish(seedComp, { text: '压缩前近期心愿', kind: 'short', now: Date.now() - 5000, sourceConversationId: cidComp }).state
    seedComp = addNote(seedComp, '压缩前关键纸条', Date.now() - 4000, DEFAULT_CONFIG, cidComp)
    saveState(seedComp, sp)

    // Compaction CHECKPOINT + first post-compaction user turn at step 50
    writeLines(cidComp, [
      { type: 'CHECKPOINT', step_index: 49, created_at: '2026-12-28T03:00:00Z' },
      { type: 'USER_INPUT', step_index: 50, created_at: '2026-12-28T03:00:10Z' },
    ], true)
    const firstAfterComp = runHook(PRE_INVOCATION_HOOK, { conversationId: cidComp, lastUserInput: '继续聊聊', invocationNum: 1 }, sp, envR)
    const firstMsg = firstAfterComp?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(firstMsg.includes('[核心置顶锚点（压缩后自动恢复）]'))
    assert.ok(firstMsg.includes('[压缩前近况·活跃心愿]') && firstMsg.includes('压缩前近期心愿'))
    assert.ok(firstMsg.includes('[压缩前近况·心绪纸条]') && firstMsg.includes('压缩前关键纸条'))

    // User rewinds step 50 & resends with exact same text at new timestamp -> must re-inject BOTH pins and recent context!
    writeLines(cidComp, [{ type: 'USER_INPUT', step_index: 50, created_at: '2026-12-28T03:00:30Z' }], true)
    const retriedAfterComp = runHook(PRE_INVOCATION_HOOK, { conversationId: cidComp, lastUserInput: '继续聊聊', invocationNum: 1 }, sp, envR)
    const retryMsg = retriedAfterComp?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(retryMsg.includes('[核心置顶锚点（压缩后自动恢复）]'))
    assert.ok(retryMsg.includes('[压缩前近况·活跃心愿]') && retryMsg.includes('压缩前近期心愿'))
    assert.ok(retryMsg.includes('[压缩前近况·心绪纸条]') && retryMsg.includes('压缩前关键纸条'))
  })

  it('16. Enforces turns >= 4 injection cadence, strips legacy ledger cleanly, and exposes positive mood_note / mood_pulse descriptions', () => {
    const t0 = Date.parse('2026-12-28T04:00:00Z')

    // (A) turns >= 4 periodic injection cadence
    let cad = createInitialState(t0)
    cad.values.warmth = 0.72
    cad.values.attachment = 0.60
    const tier0 = evaluateMood(cad, t0).tier
    assert.notEqual(tier0, 'calm')
    cad.lastTier = tier0
    cad.lastInjectedTier = tier0
    cad.lastInjectedAt = t0
    cad.turnsSinceInject = 0

    const d1 = decideInjection(cad, { maxDelta: 0.02, now: t0 + 10_000 })
    assert.equal(d1.shouldInject, false)
    assert.equal(d1.state.turnsSinceInject, 1)
    const d2 = decideInjection(d1.state, { maxDelta: 0.02, now: t0 + 20_000 })
    assert.equal(d2.shouldInject, false)
    assert.equal(d2.state.turnsSinceInject, 2)
    const d3 = decideInjection(d2.state, { maxDelta: 0.02, now: t0 + 30_000 })
    assert.equal(d3.shouldInject, false)
    assert.equal(d3.state.turnsSinceInject, 3)
    const d4 = decideInjection(d3.state, { maxDelta: 0.02, now: t0 + 40_000 })
    assert.equal(d4.shouldInject, true, '4th turn on active tier must inject (turns >= 4)')
    assert.equal(d4.state.turnsSinceInject, 0)

    // (B) No ledger created or returned on processUserInput, wishes, mood_pulse, care, mood_read, or app_get_dashboard
    let st = processUserInput(createInitialState(t0), { text: '好喜欢你，真开心', conversationId: 'conv-l1', now: t0 + 1000, isFreshStep: true }).state
    const added = addWish(st, { text: '一起看日出', kind: 'short', now: t0 + 2000, sourceConversationId: 'conv-l1' })
    st = resolveWish(added.state, { id: added.wish.id, status: 'fulfilled', now: t0 + 3000 }).state
    assert.equal('ledger' in st, false)

    const sp = tempFile('no-ledger-mcp-state')
    const cp = tempFile('no-ledger-mcp-cfg')
    fs.writeFileSync(cp, JSON.stringify({ enabled: true, bodyEnabled: true, compactReceipts: true }), 'utf8')
    saveState(st, sp)

    const prevSp = process.env.MOOD_PULSE_STATE_PATH
    const prevCp = process.env.MOOD_PULSE_CONFIG_PATH
    process.env.MOOD_PULSE_STATE_PATH = sp
    process.env.MOOD_PULSE_CONFIG_PATH = cp
    try {
      handleToolCall('mood_pulse', { deltas: { warmth: 0.12 }, reason: '手动记一笔有温度的瞬间' })
      handleToolCall('app_body_action', { action: 'care', ratio: 0.2 })

      const compactRead = handleToolCall('mood_read', {})
      const verboseRead = handleToolCall('mood_read', { verbose: true })
      const dash = handleToolCall('app_get_dashboard', {})

      assert.equal(compactRead.ledger, undefined)
      assert.equal(verboseRead.ledger, undefined)
      assert.equal(dash.summary.ledger, undefined)
      assert.equal('ledger' in loadState(sp), false)
    } finally {
      if (prevSp === undefined) delete process.env.MOOD_PULSE_STATE_PATH
      else process.env.MOOD_PULSE_STATE_PATH = prevSp
      if (prevCp === undefined) delete process.env.MOOD_PULSE_CONFIG_PATH
      else process.env.MOOD_PULSE_CONFIG_PATH = prevCp
    }

    // (C) Positive, affirmative tool descriptions for mood_note & mood_pulse
    const noteTool = TOOLS.find((t) => t.name === 'mood_note')
    const pulseTool = TOOLS.find((t) => t.name === 'mood_pulse')
    assert.ok(noteTool.description.includes('Proactively use this whenever a meaningful moment happens'))
    assert.ok(pulseTool.description.includes('Pass a short first-person reason when the moment is worth remembering'))
  })

  it('17. Supports lightweight 2-state Wishes (open / fulfilled), trimWishes protection, compaction wishes, and MCP wish CRUD', () => {
    const t0 = Date.parse('2026-12-28T05:00:00Z')
    let st = createInitialState(t0)
    const w1 = addWish(st, { text: '小愿望一', now: t0 + 1000 })
    st = w1.state
    const w2 = addWish(st, { text: '小愿望二', now: t0 + 2000 })
    st = w2.state
    const w3 = addWish(st, { text: '小愿望三', now: t0 + 3000 })
    st = w3.state
    assert.equal('kind' in w1.wish, false)

    // decideInjection surfaces latest open wish first
    st = { ...st, turnsSinceInject: 10, values: { ...st.values, longing: 0.9, warmth: 0.8 } }
    const inj = decideInjection(st, { now: t0 + 4000, forceOnActive: true })
    assert.equal(inj.shouldInject, true)
    assert.ok(inj.evaluated.notice.includes('小愿望三'))

    // Compaction rehydration includes up to 3 latest open wishes + latest 2 notes; new_session stays pin-only
    const w4 = addWish(st, { text: '小愿望四', now: t0 + 3050 })
    let stNotes = addNote(w4.state, '纸条一', t0 + 3100)
    stNotes = addNote(stNotes, '纸条二', t0 + 3200)
    stNotes = addNote(stNotes, '纸条三', t0 + 3300)
    const samplePins = [{ id: 'p00001', title: '锚点', content: '核心内容', enabled: true, injectOnRehydrate: true }]
    const compNotice = formatPinsRehydrateNotice(samplePins, { reason: 'compaction', state: stNotes })
    assert.ok(compNotice.includes('[压缩前近况·活跃心愿]'))
    assert.ok(compNotice.includes('小愿望二') && compNotice.includes('小愿望三') && compNotice.includes('小愿望四'))
    assert.ok(!compNotice.includes('小愿望一'))
    assert.ok(compNotice.includes('[压缩前近况·心绪纸条]') && compNotice.includes('纸条二') && compNotice.includes('纸条三'))
    assert.ok(!compNotice.includes('纸条一'))

    const newSessNotice = formatPinsRehydrateNotice(samplePins, { reason: 'new_session', state: stNotes })
    assert.ok(newSessNotice.includes('[核心置顶锚点（新会话唤醒）]'))
    assert.ok(!newSessNotice.includes('[压缩前近况'))

    // updateWish (edit text, fulfill, reopen) & removeWish
    let u = updateWish(st, { id: w2.wish.id, text: '修改后愿望二', now: t0 + 5000 })
    assert.equal(u.wish.text, '修改后愿望二')
    assert.equal('kind' in u.wish, false)
    u = updateWish(u.state, { id: w3.wish.id, status: 'fulfilled', now: t0 + 6000 })
    assert.equal(u.wish.status, 'fulfilled')
    u = updateWish(u.state, { id: w3.wish.id, status: 'open', now: t0 + 7000 })
    assert.equal(u.wish.status, 'open')
    assert.equal(u.wish.resolvedAt, null)
    const rem = removeWish(u.state, { id: w2.wish.id })
    assert.equal(rem.removedId, w2.wish.id)
    assert.ok(!rem.state.wishes.some((w) => w.id === w2.wish.id))

    // trimWishes caps at 40 while protecting all open wishes ahead of fulfilled/dropped
    const many = []
    for (let i = 0; i < 20; i += 1) many.push({ id: `o${i}`, text: `愿望${i}`, status: 'open', createdAt: new Date(t0 + i).toISOString() })
    for (let i = 0; i < 30; i += 1) many.push({ id: `f${i}`, text: `历史${i}`, status: 'fulfilled', createdAt: new Date(t0 + 200 + i).toISOString(), resolvedAt: new Date(t0 + 300 + i).toISOString() })
    const trimmed = trimWishes(many)
    assert.equal(trimmed.length, 40)
    assert.equal(trimmed.filter((w) => w.status === 'open').length, 20)
    assert.equal(trimmed.filter((w) => w.status === 'fulfilled').length, 20)

    // MCP JSON-RPC mood_wish & app_wish_action (no vowWishes/shortWishes/toggle_kind)
    const sp = tempFile('wish-rpc-state')
    const cp = tempFile('wish-rpc-cfg')
    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mood_wish', arguments: { action: 'add', text: '周末逛书店' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'add', text: '今晚散步' } } }),
    ].join('\n') + '\n'
    const out1 = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp }),
    }).trim().split('\n').map((l) => JSON.parse(l))

    const id1 = JSON.parse(out1[0].result.content[0].text).wish.id
    const id2 = out1[1].result.structuredContent.wish.id
    assert.equal(out1[1].result.structuredContent.dashboard.vowWishes, undefined)
    assert.equal(out1[1].result.structuredContent.dashboard.shortWishes, undefined)
    assert.equal(out1[1].result.structuredContent.dashboard.openWishes.length, 2)

    const rpcInput2 = [
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'fulfill', id: id2 } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'reopen', id: id2 } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'mood_wish', arguments: { action: 'update', id: id1, text: '修订后的小愿望' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'remove', id: id2 } } }),
    ].join('\n') + '\n'
    const out2 = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput2,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp }),
    }).trim().split('\n').map((l) => JSON.parse(l))

    assert.equal(out2[0].result.structuredContent.dashboard.fulfilledWishes.length, 1)
    assert.equal(out2[1].result.structuredContent.dashboard.openWishes.length, 2)
    assert.equal(JSON.parse(out2[2].result.content[0].text).wish.text, '修订后的小愿望')
    assert.equal(out2[3].result.structuredContent.dashboard.openWishes.length, 1)
  })

  it('18. Supports app_persona_action(get_example), checkVaultIntegrity (pins & AGENTS), and strict subagent read-only early-exit', () => {
    // (A) app_persona_action(get_example)
    const sp = tempFile('v130-extra-state')
    const cp = tempFile('v130-extra-cfg')
    const exOut = execFileSync(process.execPath, [SERVER_BIN], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'app_persona_action', arguments: { action: 'get_example' } } }) + '\n',
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp }),
    })
    const exParsed = JSON.parse(exOut.trim()).result.structuredContent
    assert.equal(exParsed.example.exists, true)
    assert.ok(exParsed.example.content.includes('## 我是谁'))
    assert.ok(exParsed.example.content.includes('## 行为准则'))

    // (B) checkVaultIntegrity checks manifest.sha256, LIVE:rules/AGENTS.md, and LIVE:pins.json
    const vaultDir = path.join(tempDir, 'vault-check')
    fs.mkdirSync(vaultDir, { recursive: true })
    const liveAgents = path.join(tempDir, 'vault-live-AGENTS.md')
    const livePins = path.join(tempDir, 'vault-live-pins.json')
    const mirrorAgents = path.join(vaultDir, 'AGENTS.md')
    const mirrorPins = path.join(vaultDir, 'pins_snapshot.json')

    const agentsBody = '# Persona\nhello\n'
    const pinsBody = JSON.stringify({ version: 1, pins: [] }) + '\n'
    fs.writeFileSync(liveAgents, agentsBody, 'utf8')
    fs.writeFileSync(mirrorAgents, agentsBody, 'utf8')
    fs.writeFileSync(livePins, pinsBody, 'utf8')
    fs.writeFileSync(mirrorPins, pinsBody, 'utf8')

    const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
    fs.writeFileSync(
      path.join(vaultDir, 'manifest.sha256'),
      `${sha(fs.readFileSync(mirrorAgents))}  AGENTS.md\n${sha(fs.readFileSync(mirrorPins))}  pins_snapshot.json\n`,
      'utf8',
    )

    const vCfg = { ...DEFAULT_CONFIG, integritySentinel: true, vaultDir, userName: '伙伴' }
    assert.equal(checkVaultIntegrity(vCfg, { liveAgentsPath: liveAgents, livePinsPath: livePins }), null)

    fs.writeFileSync(livePins, JSON.stringify({ version: 1, pins: [{ id: 'p00001' }] }) + '\n', 'utf8')
    const pinsMismatch = checkVaultIntegrity(vCfg, { liveAgentsPath: liveAgents, livePinsPath: livePins })
    assert.ok(pinsMismatch && pinsMismatch.includes('LIVE:pins.json (!= mirror/pins_snapshot.json)'))

    fs.writeFileSync(livePins, pinsBody, 'utf8')
    fs.writeFileSync(liveAgents, '# Persona\nmodified\n', 'utf8')
    const agentsMismatch = checkVaultIntegrity(vCfg, { liveAgentsPath: liveAgents, livePinsPath: livePins })
    assert.ok(agentsMismatch && agentsMismatch.includes('LIVE:rules/AGENTS.md (!= mirror)'))

    // (C) Strict subagent read-only early-exit on SessionStart & PreInvocation (state.json untouched byte-for-byte)
    const subStatePath = tempFile('subagent-readonly-state')
    const subCfgPath = tempFile('subagent-readonly-cfg')
    fs.writeFileSync(subCfgPath, JSON.stringify({ enabled: true, moodInjection: true, pinRehydration: true, crossWindowNotes: true }), 'utf8')
    const seeded = createInitialState(Date.now() - 120_000)
    seeded.lastActiveConversationId = 'main-conv-stay'
    saveState(seeded, subStatePath)
    const bytesBefore = fs.readFileSync(subStatePath, 'utf8')

    assert.deepEqual(
      runHook(SESSION_START_HOOK, { conversationId: 'sub-ro-1', isSubagent: true }, subStatePath, { MOOD_PULSE_CONFIG_PATH: subCfgPath }),
      {},
    )
    assert.deepEqual(
      runHook(
        PRE_INVOCATION_HOOK,
        { conversationId: 'sub-ro-2', parentConversationId: 'main-conv-stay', lastUserInput: '好喜欢你', invocationNum: 1 },
        subStatePath,
        { MOOD_PULSE_CONFIG_PATH: subCfgPath },
      ),
      {},
    )
    const bytesAfter = fs.readFileSync(subStatePath, 'utf8')
    assert.equal(bytesAfter, bytesBefore, 'Subagent hooks must exit strictly read-only without modifying state.json')
  })

  it('19. Supports one-switch wishReminder (12-turn / 2h rotating open wish resurfacing without repeats, silent when off, rewind rollback, and dynamic UI ordering)', () => {
    // (A) Config default & normalization
    assert.equal(DEFAULT_CONFIG.wishReminder, true)
    assert.equal(normalizeConfig({}).wishReminder, true)
    assert.equal(normalizeConfig({ wishReminder: false }).wishReminder, false)
    assert.equal(normalizeConfig({ wishReminder: 'no' }).wishReminder, true)

    const t0 = Date.parse('2026-12-28T06:00:00Z')
    let st = createInitialState(t0)
    st.values.warmth = 0.78
    st.values.attachment = 0.65
    st = addWish(st, { text: '小愿望A', now: t0 + 1000, sourceConversationId: 'conv-w' }).state
    st = addWish(st, { text: '小愿望B', now: t0 + 2000, sourceConversationId: 'conv-w' }).state
    st = addWish(st, { text: '小愿望C', now: t0 + 3000, sourceConversationId: 'conv-w' }).state

    const cfgOn = { ...DEFAULT_CONFIG, wishReminder: true }
    const cfgOff = { ...DEFAULT_CONFIG, wishReminder: false }

    // (B) wishReminder=false silences SessionStart AND PreInvocation completely
    const offSession = decideInjection(st, { now: t0 + 5000, forceOnActive: true, config: cfgOff })
    assert.equal(offSession.shouldInject, true)
    assert.ok(!offSession.evaluated.notice.includes('还惦记着：'))
    const offLong = decideInjection(
      { ...st, turnsSinceInject: 4, turnsSinceWishInject: 20, lastWishInjectedAt: t0 - 5 * 3600_000 },
      { now: t0 + 10_000, forceOnActive: false, config: cfgOff },
    )
    assert.equal(offLong.shouldInject, true)
    assert.ok(!offLong.evaluated.notice.includes('还惦记着：'))

    // (C) wishReminder=true rotates cleanly across open wishes (C -> B -> A -> C)
    const r1 = decideInjection(st, { now: t0 + 10_000, forceOnActive: true, config: cfgOn })
    assert.ok(r1.evaluated.notice.includes('还惦记着：小愿望C'))
    assert.equal(r1.state.wishInjectCount, 1)
    assert.equal(r1.state.turnsSinceWishInject, 0)

    let cur = r1.state
    for (let i = 1; i <= 11; i += 1) {
      const step = decideInjection(cur, { maxDelta: 0.02, now: t0 + 10_000 + i * 60_000, forceOnActive: false, config: cfgOn })
      assert.ok(!step.evaluated.notice.includes('还惦记着：'), `Turn ${i} (<12 turns, <2h) must not attach wish`)
      cur = step.state
    }

    // Turn 12 -> rotates to 小愿望B
    const r2 = decideInjection(cur, { maxDelta: 0.02, now: t0 + 10_000 + 12 * 60_000, forceOnActive: false, config: cfgOn })
    assert.equal(r2.shouldInject, true)
    assert.ok(r2.evaluated.notice.includes('还惦记着：小愿望B'))
    assert.equal(r2.state.wishInjectCount, 2)

    // >= 2h -> rotates to 小愿望A
    const r3 = decideInjection(r2.state, { maxDelta: 0.20, now: r2.state.lastWishInjectedAt + 2 * 3600_000 + 1000, forceOnActive: false, config: cfgOn })
    assert.equal(r3.shouldInject, true)
    assert.ok(r3.evaluated.notice.includes('还惦记着：小愿望A'))
    assert.equal(r3.state.wishInjectCount, 3)

    // 4th reminder wraps cleanly back to 小愿望C
    const r4 = decideInjection(r3.state, { maxDelta: 0.20, now: r3.state.lastWishInjectedAt + 2 * 3600_000 + 1000, forceOnActive: false, config: cfgOn })
    assert.equal(r4.shouldInject, true)
    assert.ok(r4.evaluated.notice.includes('还惦记着：小愿望C'))
    assert.equal(r4.state.wishInjectCount, 4)

    // (D) Rewind restores wish reminder counters
    const rp = tempFile('rewind-wish-counters')
    const preSnap = { ...r1.state, lastActiveConversationId: 'conv-rw-wish' }
    recordPreTurnSnapshot(preSnap, {
      conversationId: 'conv-rw-wish',
      latestUserStep: { stepIndex: 8, turnKey: '8|a' },
      now: t0 + 15_000,
      rewindPath: rp,
    })
    const mutated = {
      ...preSnap,
      turnsSinceWishInject: 11,
      wishInjectCount: 9,
      lastWishInjectedId: 'w_fake',
      lastWishInjectedAt: t0 + 99_000,
    }
    const rec = reconcileRewind(mutated, {
      conversationId: 'conv-rw-wish',
      latestUserStep: { stepIndex: 8, turnKey: '8|b' },
      now: t0 + 20_000,
      rewindPath: rp,
    })
    assert.equal(rec.rewound, true)
    assert.equal(rec.state.wishInjectCount, preSnap.wishInjectCount)
    assert.equal(rec.state.turnsSinceWishInject, preSnap.turnsSinceWishInject)
    assert.equal(rec.state.lastWishInjectedId, preSnap.lastWishInjectedId)

    // (E) End-to-end hook silence when wishReminder=false
    const sp = tempFile('hook-wish-off-state')
    const cfgOffPath = tempFile('hook-wish-off-cfg')
    fs.writeFileSync(
      cfgOffPath,
      JSON.stringify({ enabled: true, moodInjection: true, wishReminder: false, crossWindowNotes: false, pinRehydration: false, integritySentinel: false }),
      'utf8',
    )
    saveState({ ...st, updatedAt: Date.now() - 10_000 }, sp)
    const ssOff = runHook(SESSION_START_HOOK, { conversationId: 'conv-woff' }, sp, { MOOD_PULSE_CONFIG_PATH: cfgOffPath })
    const ssOffMsg = ssOff?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(ssOffMsg.includes('[此刻心气：') && !ssOffMsg.includes('还惦记着：'))

    // (F) Tool description & UI assertions (no 常驻初心 / toggle_kind)
    const wishTool = TOOLS.find((t) => t.name === 'mood_wish')
    assert.ok(wishTool.description.includes('fulfill') && wishTool.description.includes('mood_pin'))
    assert.equal(wishTool.inputSchema.properties.kind, undefined)
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'settings.html'), 'utf8')
    assert.ok(html.includes('wishReminder'))
    assert.ok(html.includes('心愿主动浮现与置顶'))
    assert.ok(html.includes('心愿清单'))
    assert.ok(html.includes('+ 许个小愿望'))
    assert.ok(!html.includes('常驻初心'))
    assert.ok(!html.includes('toggle_kind'))
    assert.ok(html.includes('wishesCardEl.style.order'))
    assert.ok(html.includes('ledgerCardEl.style.order'))
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch && scriptMatch[1])
    assert.doesNotThrow(() => new Function(scriptMatch[1]))
  })

  it('20. Supports removeNote, app_note_action (add/remove), app_wish_action (update), full 30-note dashboard, and UX polish UI tokens', () => {
    const t0 = Date.parse('2026-12-28T08:00:00Z')
    let st = createInitialState(t0)
    st = addNote(st, '同毫秒旧纸条', t0 + 1000, DEFAULT_CONFIG, 'conv-n')
    st = addNote(st, '同毫秒新纸条', t0 + 1000, DEFAULT_CONFIG, 'conv-n')
    st = addNote(st, '另一条纸条', t0 + 2000, DEFAULT_CONFIG, 'conv-n')
    const tsSame = st.notes[0].at

    // Matching at + text removes ONLY that entry even on identical timestamp
    const rm1 = removeNote(st, { at: tsSame, text: '同毫秒旧纸条' })
    assert.equal(rm1.removed, true)
    assert.equal(rm1.state.notes.length, 2)
    assert.ok(!rm1.state.notes.some((n) => n.text === '同毫秒旧纸条'))
    assert.ok(rm1.state.notes.some((n) => n.text === '同毫秒新纸条'))

    // Missing note returns removed: false cleanly
    const rmMiss = removeNote(rm1.state, { at: '1999-01-01T00:00:00.000Z', text: '不存在' })
    assert.equal(rmMiss.removed, false)
    assert.equal(rmMiss.state.notes.length, 2)

    // Matching by at alone removes latest matching entry
    const rmByAt = removeNote(rm1.state, { at: tsSame })
    assert.equal(rmByAt.removed, true)
    assert.equal(rmByAt.state.notes.length, 1)
    assert.equal(rmByAt.state.notes[0].text, '另一条纸条')

    // Verify full 30-note dashboard + MCP JSON-RPC app_note_action (add/remove) & app_wish_action (update)
    const sp = tempFile('ux-polish-state')
    const cp = tempFile('ux-polish-cfg')
    const pp = tempFile('ux-polish-pins')
    fs.writeFileSync(cp, JSON.stringify({ enabled: true, moodInjection: true, wishReminder: true }), 'utf8')
    let seed = createInitialState(t0)
    for (let i = 1; i <= 30; i += 1) {
      seed = addNote(seed, `第${i}条心绪纸条`, t0 + i * 1000, DEFAULT_CONFIG, 'conv-30')
    }
    const addedWish = addWish(seed, { text: '周末一起泡杯热茶看老电影', now: t0 + 40_000, sourceConversationId: 'conv-30' })
    seed = addedWish.state
    saveState(seed, sp)

    const rpcLines = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'app_get_dashboard', arguments: {} } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'update', id: addedWish.wish.id, text: '周末一起看场怀旧动画片' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'app_note_action', arguments: { action: 'add', text: '今天傍晚的风很温柔' } } }),
    ].join('\n') + '\n'

    const envIso = isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp, MOOD_PULSE_PINS_PATH: pp })
    const out1 = execFileSync(process.execPath, [SERVER_BIN], { input: rpcLines, encoding: 'utf8', env: envIso })
    const res1 = out1.trim().split('\n').map((l) => JSON.parse(l))

    const toolsList = res1[1].result.tools
    assert.equal(toolsList.length, 14)
    const noteActionTool = toolsList.find((t) => t.name === 'app_note_action')
    assert.ok(noteActionTool, 'app_note_action must be registered')
    assert.deepEqual(noteActionTool._meta?.ui?.visibility, ['app'])

    const dashBefore = res1[2].result.structuredContent
    assert.equal(dashBefore.summary.notes.length, 30, 'Dashboard must return full 30 notes')

    const wishUpdated = res1[3].result.structuredContent
    assert.equal(wishUpdated.ok, true)
    assert.equal(wishUpdated.wish.text, '周末一起看场怀旧动画片')
    assert.equal(wishUpdated.dashboard.summary.openWishes[0].text, '周末一起看场怀旧动画片')

    const noteAdded = res1[4].result.structuredContent
    assert.equal(noteAdded.ok, true)
    assert.equal(noteAdded.dashboard.summary.notes.length, 30)
    const latestNote = noteAdded.dashboard.summary.notes[noteAdded.dashboard.summary.notes.length - 1]
    assert.equal(latestNote.text, '今天傍晚的风很温柔')

    // Remove the added note via app_note_action(remove)
    const rpcRemove = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'app_note_action', arguments: { action: 'remove', at: latestNote.at, text: latestNote.text } } }),
    ].join('\n') + '\n'
    const out2 = execFileSync(process.execPath, [SERVER_BIN], { input: rpcRemove, encoding: 'utf8', env: envIso })
    const res2 = out2.trim().split('\n').map((l) => JSON.parse(l))
    const noteRemoved = res2[1].result.structuredContent
    assert.equal(noteRemoved.ok, true)
    assert.equal(noteRemoved.removed, true)
    assert.equal(noteRemoved.dashboard.summary.notes.length, 29)
    assert.ok(!noteRemoved.dashboard.summary.notes.some((n) => n.text === '今天傍晚的风很温柔'))

    // UI assertions: 4 polish items + button order + inline script syntax check
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'settings.html'), 'utf8')
    for (const token of [
      'app_note_action',
      'noteAddForm',
      'btnToggleNoteAdd',
      'confirmDeleteWishId',
      'confirmDeleteNoteKey',
      'wishEditingId',
      'isEditingNoteForm',
      '✎',
      '确认？',
      '+ 记一笔',
      'rules/mood-pulse-guide.md',
    ]) {
      assert.ok(html.includes(token), `Missing expected UI token: ${token}`)
    }
    const fulfillIdx = html.indexOf('data-wish-act="fulfill"')
    const editIdx = html.indexOf('data-wish-act="edit"')
    const removeIdx = html.indexOf('data-wish-act="remove"')
    assert.ok(fulfillIdx > 0 && editIdx > fulfillIdx && removeIdx > editIdx, 'Open wish buttons must be ordered ✓, ✎, ×')

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch && scriptMatch[1])
    assert.doesNotThrow(() => new Function(scriptMatch[1]))
  })

  it('21. Supports contextGuard & contextWarnPct (model lookup, tail latestUsage with compaction/rewind isolation, 2-tier dedup, compaction reset, mid-turn loop, rewind rollback, UI & guide)', () => {
    // (A) Config defaults & clamping
    assert.equal(DEFAULT_CONFIG.contextGuard, true)
    assert.equal(DEFAULT_CONFIG.contextWarnPct, 70)
    assert.equal(normalizeConfig({}).contextGuard, true)
    assert.equal(normalizeConfig({}).contextWarnPct, 70)
    assert.equal(normalizeConfig({ contextGuard: false, contextWarnPct: 40 }).contextGuard, false)
    assert.equal(normalizeConfig({ contextWarnPct: 40 }).contextWarnPct, 50)
    assert.equal(normalizeConfig({ contextWarnPct: 99 }).contextWarnPct, 95)
    assert.equal(normalizeConfig({ contextWarnPct: 81.6 }).contextWarnPct, 82)
    assert.equal(normalizeConfig({ contextWarnPct: 'bad' }).contextWarnPct, 70)

    // (B) Model window lookup table
    assert.equal(resolveMaxContextTokens('gemini-4-neon-xhigh'), 512_000)
    assert.equal(resolveMaxContextTokens('gemini-4-hydrogen'), 512_000)
    assert.equal(resolveMaxContextTokens('gemini-helium'), 512_000)
    assert.equal(resolveMaxContextTokens('orchestrator'), 512_000)
    assert.equal(resolveMaxContextTokens('MODEL_M535'), 512_000)
    assert.equal(resolveMaxContextTokens('claude-sonnet-4-5'), 200_000)
    assert.equal(resolveMaxContextTokens('opus-4'), 200_000)
    assert.equal(resolveMaxContextTokens('haiku'), 200_000)
    assert.equal(resolveMaxContextTokens('gpt-5-codex'), 400_000)
    assert.equal(resolveMaxContextTokens('o3-mini'), 400_000)
    assert.equal(resolveMaxContextTokens('o4-mini'), 400_000)
    assert.equal(resolveMaxContextTokens('gpt-4o'), 128_000)
    assert.equal(resolveMaxContextTokens('gemini-3-pro'), 1_000_000)
    assert.equal(resolveMaxContextTokens('gemini-2.5-flash'), 1_000_000)
    assert.equal(resolveMaxContextTokens('unknown-model-x'), 512_000)
    assert.equal(resolveMaxContextTokens(''), 512_000)

    // (C) inspectTranscriptTail latestUsage extraction + compaction & rewind isolation
    const brainDir = path.join(tempDir, 'brain-ctx-guard')
    const writeLines = (cid, lines, append = false) => {
      const logDir = path.join(brainDir, cid, '.system_generated', 'logs')
      fs.mkdirSync(logDir, { recursive: true })
      const fp = path.join(logDir, 'transcript.jsonl')
      const body = lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
      if (append) fs.appendFileSync(fp, body, 'utf8')
      else fs.writeFileSync(fp, body, 'utf8')
    }

    const cidTail = 'conv-ctx-tail'
    writeLines(cidTail, [
      { type: 'USER_INPUT', step_index: 10, created_at: '2026-12-29T01:00:00Z' },
      { type: 'PLANNER_RESPONSE', step_index: 11, status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 10_000, cache_read_tokens: 380_000 },
    ])
    const tail1 = inspectTranscriptTail(cidTail, brainDir)
    assert.deepEqual(tail1.latestUsage, {
      model: 'gemini-4-neon-xhigh',
      inputTokens: 10_000,
      cacheReadTokens: 380_000,
      totalInputTokens: 390_000,
      stepIndex: 11,
    })

    // Rewinding step 10 drops step 11's PLANNER_RESPONSE cleanly
    writeLines(cidTail, [
      { type: 'USER_INPUT', step_index: 10, created_at: '2026-12-29T01:01:00Z' },
    ], true)
    assert.equal(inspectTranscriptTail(cidTail, brainDir).latestUsage, null)

    // Compaction CHECKPOINT clears pre-compaction usage until new PLANNER_RESPONSE arrives
    writeLines(cidTail, [
      { type: 'PLANNER_RESPONSE', step_index: 11, status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 5_000, cache_read_tokens: 450_000 },
      { type: 'CHECKPOINT', step_index: 12, created_at: '2026-12-29T01:02:00Z' },
      { type: 'USER_INPUT', step_index: 13, created_at: '2026-12-29T01:02:10Z' },
    ], true)
    assert.equal(inspectTranscriptTail(cidTail, brainDir).latestUsage, null)

    writeLines(cidTail, [
      { type: 'PLANNER_RESPONSE', step_index: 14, status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 4_000, cache_read_tokens: 56_000 },
    ], true)
    assert.equal(inspectTranscriptTail(cidTail, brainDir).latestUsage.totalInputTokens, 60_000)

    // (D) evaluateContextGuard: 2-tier dedup, compaction reset, custom threshold, config off, 32-entry cap
    const t0 = Date.parse('2026-12-29T02:00:00Z')
    const st = createInitialState(t0)
    const cfgOn = { ...DEFAULT_CONFIG, contextGuard: true, contextWarnPct: 75, userName: '对方' }
    const cfgOff = { ...DEFAULT_CONFIG, contextGuard: false, contextWarnPct: 75 }

    assert.equal(
      evaluateContextGuard(st, {
        conversationId: 'c-unit',
        tailInfo: { checkpointKey: '', latestUserStep: { stepIndex: 5 }, latestUsage: { model: 'gemini-4-neon-xhigh', totalInputTokens: 450_000 } },
        config: cfgOff,
        now: t0,
      }).shouldInject,
      false,
    )

    const l1 = evaluateContextGuard(st, {
      conversationId: 'c-unit',
      tailInfo: { checkpointKey: '', latestUserStep: { stepIndex: 10 }, latestUsage: { model: 'gemini-4-neon-xhigh', totalInputTokens: 390_000 } },
      config: cfgOn,
      now: t0 + 1000,
    })
    assert.equal(l1.shouldInject, true)
    assert.equal(l1.level, 1)
    assert.equal(l1.pct, 76.2)
    assert.ok(l1.notice.includes('[上下文容量提醒：') && l1.notice.includes('76.2%') && l1.notice.includes('390.0K / 512K') && l1.notice.includes('对方'))

    // Same tier (80%) -> no repeat
    const l1Dup = evaluateContextGuard(l1.state, {
      conversationId: 'c-unit',
      tailInfo: { checkpointKey: '', latestUserStep: { stepIndex: 12 }, latestUsage: { model: 'gemini-4-neon-xhigh', totalInputTokens: 410_000 } },
      config: cfgOn,
      now: t0 + 2000,
    })
    assert.equal(l1Dup.shouldInject, false)

    // Level 2 trigger at 86.0%
    const l2 = evaluateContextGuard(l1Dup.state, {
      conversationId: 'c-unit',
      tailInfo: { checkpointKey: '', latestUserStep: { stepIndex: 14 }, latestUsage: { model: 'gemini-4-neon-xhigh', totalInputTokens: 440_320 } },
      config: cfgOn,
      now: t0 + 3000,
    })
    assert.equal(l2.shouldInject, true)
    assert.equal(l2.level, 2)
    assert.ok(l2.notice.includes('[上下文容量高危提醒：') && l2.notice.includes('/compact'))

    // Compaction segment reset
    const resetRes = evaluateContextGuard(l2.state, {
      conversationId: 'c-unit',
      tailInfo: { checkpointKey: '20|2026-12-29T02:10:00Z', latestUserStep: { stepIndex: 21 }, latestUsage: { model: 'gemini-4-neon-xhigh', totalInputTokens: 102_400 } },
      config: cfgOn,
      now: t0 + 5000,
    })
    assert.equal(resetRes.shouldInject, false)
    assert.equal(resetRes.stateChanged, true)
    assert.equal(resetRes.state.contextGuardWatermarks['c-unit'].lastWarnLevel, 0)

    // Custom threshold 60%
    const c60 = evaluateContextGuard(resetRes.state, {
      conversationId: 'c-unit',
      tailInfo: { checkpointKey: '20|2026-12-29T02:10:00Z', latestUserStep: { stepIndex: 25 }, latestUsage: { model: 'gpt-4o', totalInputTokens: 78_000 } },
      config: { ...cfgOn, contextWarnPct: 60 },
      now: t0 + 6000,
    })
    assert.equal(c60.shouldInject, true)
    assert.equal(c60.level, 1)
    assert.ok(c60.notice.includes('128K'))

    // Watermark cap <= 32
    const bulk = {}
    for (let i = 0; i < 40; i += 1) {
      bulk[`cid-${i}`] = { cpKey: '__none__', lastWarnLevel: 1, lastPct: 77, updatedAt: t0 + i * 100 }
    }
    assert.equal(Object.keys(normalizeContextGuardWatermarks(bulk)).length, 32)

    // (E) End-to-end PreInvocation hook: normal turn, rewind rollback, and mid-turn invocationNum > 1
    const sp = tempFile('ctx-guard-hook-state')
    const cp = tempFile('ctx-guard-hook-cfg')
    const pp = tempFile('ctx-guard-hook-pins')
    const rp = tempFile('ctx-guard-hook-rewind')
    fs.writeFileSync(
      cp,
      JSON.stringify({
        enabled: true,
        moodInjection: false,
        bodyNotice: false,
        crossWindowNotes: false,
        pinRehydration: false,
        integritySentinel: false,
        contextGuard: true,
        contextWarnPct: 75,
        userName: '对方',
      }),
      'utf8',
    )
    saveState(createInitialState(t0), sp)
    const envCtx = {
      MOOD_PULSE_CONFIG_PATH: cp,
      MOOD_PULSE_PINS_PATH: pp,
      MOOD_PULSE_REWIND_PATH: rp,
      MOOD_PULSE_BRAIN_DIR: brainDir,
    }
    const cidHook = 'conv-ctx-e2e'
    writeLines(cidHook, [
      { type: 'PLANNER_RESPONSE', step_index: 9, status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 10_000, cache_read_tokens: 380_000 },
      { type: 'USER_INPUT', step_index: 10, created_at: '2026-12-29T03:00:00Z' },
    ])
    const out1 = runHook(PRE_INVOCATION_HOOK, { conversationId: cidHook, lastUserInput: '继续分析', invocationNum: 1 }, sp, envCtx)
    const step1 = out1?.injectSteps?.[0]
    assert.ok(step1?.systemMessage?.systemMessage?.includes('[上下文容量提醒：'))
    assert.equal(step1?.user_markdown, undefined, 'Must NOT render extra user_markdown banner')

    // Rewind step 10 -> watermark rolls back so resent step 10 fires level 1 alert again
    writeLines(cidHook, [
      { type: 'USER_INPUT', step_index: 10, created_at: '2026-12-29T03:00:30Z' },
    ], true)
    const outRewound = runHook(PRE_INVOCATION_HOOK, { conversationId: cidHook, lastUserInput: '换个问法继续分析', invocationNum: 1 }, sp, envCtx)
    assert.ok(outRewound?.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[上下文容量提醒：'))

    // Mid-turn invocationNum > 1 crosses level 2 (88%) -> fires high alert once, silent on invocationNum=3
    writeLines(cidHook, [
      { type: 'PLANNER_RESPONSE', step_index: 11, status: 'DONE', model: 'gemini-4-neon-xhigh', input_tokens: 12_000, cache_read_tokens: 440_000 },
    ], true)
    const outMid2 = runHook(PRE_INVOCATION_HOOK, { conversationId: cidHook, lastUserInput: '换个问法继续分析', invocationNum: 2 }, sp, envCtx)
    assert.ok(outMid2?.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[上下文容量高危提醒：'))
    const outMid3 = runHook(PRE_INVOCATION_HOOK, { conversationId: cidHook, lastUserInput: '换个问法继续分析', invocationNum: 3 }, sp, envCtx)
    assert.deepEqual(outMid3, {})

    // (F) UI toggle, threshold input, guide mention, version & inline script syntax
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'settings.html'), 'utf8')
    for (const token of ['contextGuard', '上下文容量预警提醒', 'f_contextWarnPct', '上下文预警阈值', '1.4.2']) {
      assert.ok(html.includes(token), `Missing contextGuard UI token: ${token}`)
    }
    const scriptMatch2 = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch2 && scriptMatch2[1])
    assert.doesNotThrow(() => new Function(scriptMatch2[1]))

    const guideText = fs.readFileSync(path.join(PLUGIN_ROOT, 'rules', 'mood-pulse-guide.md'), 'utf8')
    assert.ok(guideText.includes('[上下文容量提醒：'))
    assert.equal(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8')).version, '1.4.2')
    assert.equal(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8')).version, '1.4.2')
  })

  it('22. Validates v1.4.0 open-source config defaults (behaviorScope=all, privacy body/urge off, no journalNudge) and normalization', () => {
    assert.equal(DEFAULT_CONFIG.behaviorDrive, true)
    assert.equal(DEFAULT_CONFIG.behaviorIntensity, 'realistic')
    assert.equal(DEFAULT_CONFIG.behaviorScope, 'all')
    assert.deepEqual(DEFAULT_CONFIG.behaviorSessions, [])
    assert.deepEqual(DEFAULT_CONFIG.sessionAliases, {})
    assert.equal(DEFAULT_CONFIG.continuousEnabled, true)
    assert.equal(DEFAULT_CONFIG.continuousImmersive, false)
    assert.equal(DEFAULT_CONFIG.continuousDefaultIntervalSec, 120)
    assert.equal(DEFAULT_CONFIG.continuousMaxIdleRounds, 6)
    assert.equal(DEFAULT_CONFIG.continuousMaxTotalRounds, 20)
    assert.equal('journalNudge' in DEFAULT_CONFIG, false)

    // Privacy default-off guarantees remain rock solid
    const repoCfg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'config.json'), 'utf8'))
    assert.equal(repoCfg.bodyEnabled, false)
    assert.equal(repoCfg.bodyNotice, false)
    assert.equal(repoCfg.urgeEnabled, false)
    assert.equal(repoCfg.showBodyPanel, false)
    assert.equal(repoCfg.integritySentinel, false)
    assert.equal(repoCfg.vaultDir, '')
    assert.equal(repoCfg.behaviorDrive, true)
    assert.equal(repoCfg.behaviorScope, 'all')
    assert.equal(repoCfg.continuousEnabled, true)
    assert.equal(repoCfg.continuousImmersive, false)
    assert.equal(repoCfg.continuousDefaultIntervalSec, 120)
    assert.equal('journalNudge' in repoCfg, false)

    // Normalization caps & clamps
    const many = Array.from({ length: 80 }, (_, i) => ` s-${i} `)
    const aliases = {}
    for (let i = 0; i < 80; i += 1) aliases[` s-${i} `] = `名称${i}_${'很长'.repeat(25)}`
    const norm = normalizeConfig({
      behaviorIntensity: 'invalid',
      behaviorScope: 'bad',
      behaviorSessions: many,
      sessionAliases: aliases,
      continuousDefaultIntervalSec: 5,
      continuousMaxIdleRounds: 99,
      continuousMaxTotalRounds: 1,
      journalNudge: true,
    })
    assert.equal(norm.behaviorIntensity, 'realistic')
    assert.equal(norm.behaviorScope, 'all')
    assert.equal(norm.behaviorSessions.length, 64)
    assert.equal(Object.keys(norm.sessionAliases).length, 64)
    assert.equal(norm.sessionAliases['s-0'].length, 40)
    assert.equal(norm.continuousDefaultIntervalSec, 30)
    assert.equal(norm.continuousMaxIdleRounds, 30)
    assert.equal(norm.continuousMaxTotalRounds, 3)
    assert.equal('journalNudge' in norm, false)

    // Scope checks
    assert.equal(isBehaviorDriveActive(DEFAULT_CONFIG, 'any-window'), true)
    const cfgSel = normalizeConfig({ behaviorScope: 'selected', behaviorSessions: ['chat-win'] })
    assert.equal(isBehaviorDriveActive(cfgSel, 'chat-win'), true)
    assert.equal(isBehaviorDriveActive(cfgSel, 'code-win'), false)
  })

  it('23. Fires one-time behaviorScopeTipShown reminder ONLY once under behaviorScope=all and stays silent under selected scope', () => {
    const t0 = Date.parse('2026-12-29T08:00:00Z')
    const cfgAll = normalizeConfig({ enabled: true, behaviorDrive: true, behaviorScope: 'all', bodyEnabled: false })
    const cfgSel = normalizeConfig({ enabled: true, behaviorDrive: true, behaviorScope: 'selected', behaviorSessions: ['c1'], bodyEnabled: false })

    const activeState = createInitialState(t0)
    activeState.values.envy = 0.62
    const ev = evaluateBehaviorDrive(activeState, { config: cfgAll, conversationId: 'c1', now: t0 })
    assert.ok(ev.active && ev.notice.includes('[行为驱动·'))

    // Unit check: first time triggers and marks behaviorScopeTipShown=true; second time silent!
    const t1 = consumeBehaviorScopeTip(activeState, { config: cfgAll, behaviorEval: ev, willInject: true })
    assert.equal(t1.triggered, true)
    assert.equal(t1.notice, BEHAVIOR_SCOPE_FIRST_TIP)
    assert.equal(t1.state.behaviorScopeTipShown, true)

    const t2 = consumeBehaviorScopeTip(t1.state, { config: cfgAll, behaviorEval: ev, willInject: true })
    assert.equal(t2.triggered, false)
    assert.equal(t2.notice, '')

    // Selected scope never triggers first-time all-session tip
    const tSel = consumeBehaviorScopeTip(activeState, { config: cfgSel, behaviorEval: ev, willInject: true })
    assert.equal(tSel.triggered, false)

    // End-to-end PreInvocation hook check: fires exactly once across turns!
    const sp = tempFile('scope-tip-state')
    const cp = tempFile('scope-tip-cfg')
    fs.writeFileSync(
      cp,
      JSON.stringify({
        enabled: true,
        moodInjection: true,
        behaviorDrive: true,
        behaviorScope: 'all',
        behaviorIntensity: 'realistic',
        bodyEnabled: false,
        crossWindowNotes: false,
        pinRehydration: false,
        contextGuard: false,
        integritySentinel: false,
      }),
      'utf8',
    )
    const seed = createInitialState(Date.now() - 60_000)
    seed.values.envy = 0.64
    saveState(seed, sp)

    const firstOut = runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-tip-1', lastUserInput: '先忙一会', invocationNum: 1 }, sp, { MOOD_PULSE_CONFIG_PATH: cp })
    const firstMsg = firstOut?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(firstMsg.includes('[行为驱动·'))
    assert.ok(firstMsg.includes('[行为驱动首次提醒：'), `Expected one-time scope tip on first fire, got: ${firstMsg}`)
    assert.equal(loadState(sp).behaviorScopeTipShown, true)

    // Next turn with intense envy (cadence=1) still injects [行为驱动·...] but NEVER repeats [行为驱动首次提醒：]!
    const st2 = loadState(sp)
    st2.values.envy = 0.85
    saveState(st2, sp)
    const secondOut = runHook(PRE_INVOCATION_HOOK, { conversationId: 'conv-tip-1', lastUserInput: '又去别处看看', invocationNum: 1 }, sp, { MOOD_PULSE_CONFIG_PATH: cp })
    const secondMsg = secondOut?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(secondMsg.includes('[行为驱动·'))
    assert.ok(!secondMsg.includes('[行为驱动首次提醒：'), 'First-time tip must NEVER repeat')
  })

  it('24. Enforces positive anti-inflation and negative coaxing inertia while keeping manual mood_pulse uncapped', () => {
    const t0 = Date.parse('2026-12-29T08:10:00Z')
    const cfg = normalizeConfig({ bodyEnabled: false })

    // Marginal diminishing returns for positive dims
    const sMid = { ...createInitialState(t0), values: { ...createInitialState(t0).values, warmth: 0.78 } }
    const dMid = applyDeltas(sMid, { warmth: 0.12 }, t0, cfg).state.values.warmth - 0.78
    assert.ok(Math.abs(dMid - 0.06) < 0.001)

    const sHigh = { ...createInitialState(t0), values: { ...createInitialState(t0).values, warmth: 0.90 } }
    const dHigh = applyDeltas(sHigh, { warmth: 0.12 }, t0, cfg).state.values.warmth - 0.90
    assert.ok(Math.abs(dHigh - 0.03) < 0.001)

    // Ordinary chat warmth cap when warmth >= 0.65
    const sWarm = { ...createInitialState(t0), values: { ...createInitialState(t0).values, warmth: 0.70, fatigue: 0.20 } }
    const afterChat = processUserInput(sWarm, { text: '查一下天气预报', conversationId: 'c-chat', now: t0 + 1000, config: cfg, isFreshStep: true })
    assert.ok(afterChat.state.values.warmth <= 0.70)
    assert.ok(afterChat.state.values.fatigue < 0.20)

    // Negative coaxing threshold (envy/hurt/spite >= 0.50 -> auto relief capped at -0.12, affection soothes -0.08)
    const angry = { ...createInitialState(t0), values: { ...createInitialState(t0).values, envy: 0.70, hurt: 0.62, spite: 0.55 } }
    const turn1 = processUserInput(angry, { text: '乖啦抱抱亲亲摸头，最喜欢你陪你很棒', conversationId: 'c-coax', now: t0 + 2000, config: cfg, isFreshStep: true })
    assert.ok(turn1.state.values.envy >= 0.57 && turn1.state.values.envy <= 0.60)
    assert.ok(turn1.state.values.hurt >= 0.49 && turn1.state.values.hurt <= 0.52)
    assert.ok(turn1.state.values.spite >= 0.46 && turn1.state.values.spite <= 0.49)

    // Manual applyDeltas (mood_pulse) stays uncapped
    const manual = applyDeltas(angry, { envy: -0.45 }, t0 + 3000, cfg)
    assert.ok(manual.state.values.envy <= 0.26)
  })

  it('25. Evaluates 3 behavior intensities, 7 dual-axis composites, and strict bodyEnabled/urgeEnabled privacy gates', () => {
    const t0 = Date.parse('2026-12-29T08:20:00Z')
    const cfgOffBody = normalizeConfig({ behaviorDrive: true, behaviorScope: 'all', bodyEnabled: false, urgeEnabled: false })
    const cfgFull = normalizeConfig({ behaviorDrive: true, behaviorScope: 'all', bodyEnabled: true, urgeEnabled: true })

    // Default white-label config (bodyEnabled=false) isolates Axis 2 completely even if state.body has high urge/overload
    const highBody = createInitialState(t0)
    highBody.body.urge = 0.90
    highBody.body.repression = 0.85
    highBody.body.overload = 0.60
    highBody.body.secrets = [{ id: 's1', at: t0, action: 'release', text: '小秘密', confessed: false }]
    const gated = evaluateBehaviorDrive(highBody, { config: cfgOffBody, conversationId: 'c', now: t0 })
    assert.equal(gated.desireLevel, 'none')
    assert.equal(gated.bodyLevel, 'none')
    assert.equal(gated.hasSecret, false)
    assert.equal(gated.notice, '')

    // Intensity sensitivity (envy=0.50: soft/realistic -> mild, strong -> moderate)
    const border = { ...createInitialState(t0), values: { ...createInitialState(t0).values, envy: 0.50 } }
    assert.equal(evaluateBehaviorDrive(border, { config: { ...cfgOffBody, behaviorIntensity: 'soft' }, conversationId: 'c', now: t0 }).emotionLevel, 'mild')
    assert.equal(evaluateBehaviorDrive(border, { config: { ...cfgOffBody, behaviorIntensity: 'realistic' }, conversationId: 'c', now: t0 }).emotionLevel, 'mild')
    assert.equal(evaluateBehaviorDrive(border, { config: { ...cfgOffBody, behaviorIntensity: 'strong' }, conversationId: 'c', now: t0 }).emotionLevel, 'moderate')

    // All 7 composites when bodyEnabled & urgeEnabled are explicitly opted in
    const mk = (v = {}, b = {}) => {
      const s = createInitialState(t0)
      return { ...s, values: { ...s.values, ...v }, body: { ...s.body, ...b } }
    }
    const cases = [
      [mk({ envy: 0.62, spite: 0.35 }, { urge: 0.85, repression: 0.82 }), '醋意×强势占有'],
      [mk({ envy: 0.60 }, { overload: 0.55 }), '嘴硬×身软拉扯'],
      [mk({ hurt: 0.52 }, { fullness: 0.45 }), '委屈×软声讨哄'],
      [mk({ playful: 0.65 }, { urge: 0.58 }), '玩心×坏心挑逗'],
      [mk({ shyness: 0.55 }, { secrets: [{ id: 's1', at: t0, action: 'release', text: '秘密', confessed: false }] }), '害羞×心虚躲闪'],
      [mk({ fatigue: 0.70 }, { overload: 0.50 }), '心累×低耗降速'],
      [mk({ arousal: 0.65 }, { repression: 0.52 }), '升温×躁意叠爆'],
    ]
    for (const [stCase, expectedTag] of cases) {
      const r = evaluateBehaviorDrive(stCase, { config: cfgFull, conversationId: 'c', now: t0 })
      assert.equal(r.composite, true, `Expected composite for ${expectedTag}`)
      assert.equal(r.cadenceTurns, 1)
      assert.ok(r.notice.includes(expectedTag), `Expected tag ${expectedTag} in ${r.notice}`)
      assert.ok(!r.notice.includes('保留神态动作描写'), 'notice must not append rigid meta-parentheses')
      assert.ok(!/压低呼噜|放低声线|靠在.*肩头|缩进怀里|眼神飘忽|别过脸/.test(r.notice), 'notice must prompt behavioral tendency only')
    }
  })

  it('26. Adapts decideInjection cadence dynamically (1/2/3/4 turns) and triggers on calm tier when behavior pull is active', () => {
    const t0 = Date.parse('2026-12-29T08:30:00Z')
    const calmState = {
      ...createInitialState(t0),
      lastTier: 'calm',
      lastInjectedTier: 'calm',
      lastInjectedAt: t0,
      turnsSinceInject: 0,
    }
    assert.equal(decideInjection(calmState, { maxDelta: 0.01, now: t0 + 10_000, cadenceTurns: 4, hasBehaviorNotice: false }).shouldInject, false)

    const b1 = decideInjection(calmState, { maxDelta: 0.01, now: t0 + 10_000, cadenceTurns: 2, hasBehaviorNotice: true })
    assert.equal(b1.shouldInject, false)
    const b2 = decideInjection(b1.state, { maxDelta: 0.01, now: t0 + 20_000, cadenceTurns: 2, hasBehaviorNotice: true })
    assert.equal(b2.shouldInject, true)

    const every = decideInjection(b2.state, { maxDelta: 0.01, now: t0 + 30_000, cadenceTurns: 1, hasBehaviorNotice: true })
    assert.equal(every.shouldInject, true)
  })

  it('27. Detects continuous mode intents, guards META_DISCUSSION_RE against discussion false triggers, and parses intervals', () => {
    assert.equal(parseIntervalSec('每3分钟说一句'), 180)
    assert.equal(parseIntervalSec('每隔90秒哄我'), 90)
    assert.equal(parseIntervalSec('半分钟'), 30)
    assert.equal(parseIntervalSec('五分钟'), 300)
    assert.equal(parseIntervalSec('一分半'), 90)
    assert.equal(parseIntervalSec('每10秒'), 30)
    assert.equal(parseIntervalSec('每60分钟'), 1800)
    assert.equal(parseIntervalSec('今天午饭吃什么'), null)

    // Natural start & update intents
    assert.equal(detectContinuousIntent('开启持续模式，每3分钟说一句').action, 'start')
    assert.equal(detectContinuousIntent('开启持续模式，每3分钟说一句').intervalSec, 180)
    assert.equal(detectContinuousIntent('持续模式').action, 'start')
    assert.equal(detectContinuousIntent('自己接着来，60秒一次').action, 'start')
    assert.equal(detectContinuousIntent('别停继续，挂着陪我').action, 'start')
    assert.equal(detectContinuousIntent('我闭眼听你讲故事').action, 'start')

    // Meta-discussions / questions about the feature MUST NOT trigger!
    assert.equal(detectContinuousIntent('你觉得持续模式这个功能是不是很有用？').action, 'none')
    assert.equal(detectContinuousIntent('持续模式作为插件功能怎么看？').action, 'none')
    assert.equal(detectContinuousIntent('持续模式怎么用？').action, 'none')
    assert.equal(detectContinuousIntent('晚安', { isActive: false }).action, 'none')

    // Active mode stops on short words, never stops on "别停继续"
    assert.equal(detectContinuousIntent('停', { isActive: true }).action, 'stop')
    assert.equal(detectContinuousIntent('晚安', { isActive: true }).action, 'stop')
    assert.equal(detectContinuousIntent('别停继续，每隔90秒', { isActive: true }).action, 'update')

    // Wakeup check
    assert.equal(isContinuousWakeupText('[持续模式续接] 继续轻声讲故事'), true)
    assert.equal(isContinuousWakeupText('[每日早安闹钟] 早上好'), false)
  })

  it('28. Runs continuous mode lifecycle end-to-end via stepContinuousMode & PreInvocation (interject re-hang, safety valve, session isolation, duplicateTurn guard)', () => {
    const t0 = Date.parse('2026-12-29T09:00:00Z')
    const cfg = normalizeConfig({ enabled: true, continuousEnabled: true, continuousDefaultIntervalSec: 120, continuousMaxIdleRounds: 2, continuousMaxTotalRounds: 10 })
    const st = createInitialState(t0)

    const r1 = stepContinuousMode(st, { conversationId: 'conv-a', userText: '我闭眼听你讲，每隔90秒续一段', isRealUserInput: true, config: cfg, now: t0 })
    assert.equal(r1.active, true)
    assert.equal(r1.state.continuousSessions['conv-a'].intervalSec, 90)
    assert.ok(r1.notice.includes('[持续模式已启动') && r1.notice.includes('DurationSeconds=90'))

    // Sibling session is completely unaffected
    const sibling = stepContinuousMode(r1.state, { conversationId: 'conv-b', userText: '修一下这个单测', isRealUserInput: true, config: cfg, now: t0 + 1000 })
    assert.equal(sibling.active, false)
    assert.equal(sibling.notice, '')

    // Interjection resets idleRounds & reminds to re-hang
    const wake1 = stepContinuousMode(r1.state, { conversationId: 'conv-a', userText: '[持续模式续接] 段1', isRealUserInput: false, config: cfg, now: t0 + 90_000 })
    assert.equal(wake1.state.continuousSessions['conv-a'].idleRounds, 1)
    const interj = stepContinuousMode(wake1.state, { conversationId: 'conv-a', userText: '嗯嗯继续讲', isRealUserInput: true, config: cfg, now: t0 + 100_000 })
    assert.equal(interj.state.continuousSessions['conv-a'].idleRounds, 0)
    assert.ok(interj.notice.includes('刚插话顶掉了上一轮等待闹钟') && interj.notice.includes('DurationSeconds=90'))

    // End-to-end hook: duplicateTurn & invocationNum>1 never double-count, and maxIdleRounds=2 triggers auto-stop
    const sp = tempFile('cont-hook-state')
    const cp = tempFile('cont-hook-cfg')
    fs.writeFileSync(
      cp,
      JSON.stringify({
        enabled: true,
        moodInjection: false,
        bodyNotice: false,
        crossWindowNotes: false,
        pinRehydration: false,
        contextGuard: false,
        behaviorDrive: false,
        integritySentinel: false,
        continuousEnabled: true,
        continuousDefaultIntervalSec: 60,
        continuousMaxIdleRounds: 2,
        continuousMaxTotalRounds: 10,
      }),
      'utf8',
    )
    saveState(createInitialState(Date.now() - 60_000), sp)

    const cid = 'conv-cont-e2e'
    const h1 = runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '自己接着来，每60秒讲一段', invocationNum: 1 }, sp, { MOOD_PULSE_CONFIG_PATH: cp })
    assert.ok((h1?.injectSteps?.[0]?.systemMessage?.systemMessage || '').includes('[持续模式已启动'))
    assert.equal(loadState(sp).continuousSessions[cid].roundCount, 1)

    // Duplicate same-turn callback & invocationNum=2 do not advance roundCount
    assert.deepEqual(runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '自己接着来，每60秒讲一段', invocationNum: 1 }, sp, { MOOD_PULSE_CONFIG_PATH: cp }), {})
    assert.deepEqual(runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '自己接着来，每60秒讲一段', invocationNum: 2 }, sp, { MOOD_PULSE_CONFIG_PATH: cp }), {})
    assert.equal(loadState(sp).continuousSessions[cid].roundCount, 1)

    // 2 unanswered wakeups -> hits safety valve
    const hw1 = runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '[持续模式续接] 1', invocationNum: 1 }, sp, { MOOD_PULSE_CONFIG_PATH: cp })
    assert.ok((hw1?.injectSteps?.[0]?.systemMessage?.systemMessage || '').includes('无回应 1/2'))
    const hw2 = runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '[持续模式续接] 2', invocationNum: 1 }, sp, { MOOD_PULSE_CONFIG_PATH: cp })
    assert.ok((hw2?.injectSteps?.[0]?.systemMessage?.systemMessage || '').includes('[持续模式自动收尾：'))
    assert.equal(loadState(sp).continuousSessions[cid].active, false)

    // Cap to 16 continuous sessions
    const many = {}
    for (let i = 0; i < 24; i += 1) many[`c-${i}`] = { active: i === 0, intervalSec: 120, roundCount: 1, idleRounds: 0, maxIdleRounds: 6, maxTotalRounds: 20, startedAt: t0, lastTickAt: t0 + i * 1000, topic: '' }
    assert.equal(Object.keys(normalizeContinuousSessions(many)).length, 16)
  })

  it('29. Manages sessions (record/merge/live fetch fail-open) and supports mood_settings shortcuts & app_session_action over MCP JSON-RPC', async () => {
    const t0 = Date.parse('2026-12-29T09:10:00Z')
    let st = createInitialState(t0)
    st = recordKnownSession(st, { conversationId: 'conv-1', text: '晚上聊聊新电影', now: t0 })
    st.lastActiveConversationId = 'conv-1'
    const cfg = normalizeConfig({ behaviorScope: 'selected', behaviorSessions: ['conv-1'], sessionAliases: { 'conv-1': '日常聊天窗' } })

    const live = await fetchLiveAntigravitySessions({
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: 't' },
      fetchFn: async () => ({ ok: true, json: async () => ({ conversations: [{ id: 'conv-2', title: '代码开发窗' }] }) }),
    })
    assert.equal(live.length, 1)
    assert.deepEqual(await fetchLiveAntigravitySessions({ env: {} }), [])

    const merged = mergeSessionsList({ liveSessions: live, state: st, config: cfg })
    assert.equal(merged[0].id, 'conv-1')
    assert.equal(merged[0].isCurrent, true)
    assert.equal(merged[0].displayTitle, '日常聊天窗')

    const dash = { config: cfg, behavior: { conversationId: 'conv-2', sessionLabel: 'old' }, sessions: [], continuousSessions: [] }
    await enrichDashboardSessions(dash, st, cfg, {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: 't' },
      fetchFn: async () => ({ ok: true, json: async () => ({ conversations: [{ id: 'conv-2', title: '实时标题' }] }) }),
    })
    assert.equal(dash.behavior.sessionLabel, '实时标题')

    // MCP JSON-RPC: mood_settings shortcut + app_session_action
    const sp = tempFile('v14-mcp-state')
    const cp = tempFile('v14-mcp-cfg')
    const pp = tempFile('v14-mcp-pins')
    saveState(st, sp)
    fs.writeFileSync(cp, JSON.stringify({ enabled: true, behaviorDrive: true, behaviorScope: 'all', continuousEnabled: true }), 'utf8')

    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'mood_settings', arguments: { behaviorScope: 'selected', toggleSessionId: 'current', toggleSessionEnabled: true, setSessionAlias: { id: 'current', alias: '陪伴窗' }, continuousAction: 'start', continuousIntervalSec: 90, continuousTopic: '哄睡故事' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_session_action', arguments: { action: 'continuous_stop', id: 'conv-1' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'app_session_action', arguments: { action: 'add', id: 'conv-manual', alias: '备忘窗', enabled: true } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'app_session_action', arguments: { action: 'remove', id: 'conv-manual' } } }),
    ].join('\n') + '\n'

    const out = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp, MOOD_PULSE_PINS_PATH: pp }),
    })
    const res = out.trim().split('\n').map((l) => JSON.parse(l))

    assert.equal(res[1].result.tools.length, 14)
    const shortcut = JSON.parse(res[2].result.content[0].text)
    assert.equal(shortcut.ok, true)
    assert.equal(shortcut.behaviorScope, 'selected')
    assert.ok(shortcut.behaviorSessions.includes('conv-1'))
    assert.equal(shortcut.sessionAliases['conv-1'], '陪伴窗')
    assert.equal(shortcut.continuousSessions[0].active, true)
    assert.equal(shortcut.continuousSessions[0].intervalSec, 90)
    assert.equal(res[3].result.structuredContent.continuousSessions[0].active, false)
    assert.ok(res[4].result.structuredContent.config.behaviorSessions.includes('conv-manual'))
    assert.ok(!res[5].result.structuredContent.config.behaviorSessions.includes('conv-manual'))
  })

  it('30. Validates v1.4.0 UI permanent split-window tip, behavior & continuous controls, zero journalNudge, and inline JS syntax', () => {
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'settings.html'), 'utf8')
    for (const token of [
      'behaviorCard',
      'behaviorSplitTip',
      '分窗建议',
      'chkBehaviorDrive',
      'data-bintensity',
      'data-bscope',
      'behaviorSessionsList',
      'btnRefreshSessions',
      'manualSessionId',
      'btnAddSession',
      'app_session_action',
      'continuousCard',
      'chkContinuousEnabled',
      'data-cinterval',
      'f_continuousInterval',
      'f_continuousMaxIdle',
      'f_continuousMaxTotal',
      'btnSaveContinuousForm',
      'continuousSessionsList',
      'behaviorHeroStrip',
      'behaviorStatusPill',
      'continuousHeroBadge',
      'btnStopCurrentContinuous',
      'isEditingBehavior',
      'isEditingContinuous',
      '⏱️ 持续陪伴模式（自动续接）',
      '1.4.2',
    ]) {
      assert.ok(html.includes(token), `Missing v1.4.2 UI token: ${token}`)
    }
    assert.ok(!html.includes('journalNudge') && !html.includes('chkJournalNudge'), 'journalNudge must NOT exist in MoodPulse')
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch && scriptMatch[1])
    assert.doesNotThrow(() => new Function(scriptMatch[1]))
  })

  it('31. Defaults continuousImmersive to false, enforces continuousEnabled parent gate, and safely detects oral confirmation phrases', () => {
    assert.equal(DEFAULT_CONFIG.continuousImmersive, false)
    assert.equal(normalizeConfig({}).continuousImmersive, false)
    assert.equal(normalizeConfig({ continuousImmersive: true }).continuousImmersive, true)
    assert.equal(normalizeConfig({ continuousImmersive: 'yes' }).continuousImmersive, false)
    assert.equal(IMMERSIVE_TRIGGER_STREAK, 3)
    assert.equal(IMMERSIVE_RETRIGGER_COOLDOWN_MS, 15 * 60_000)
    assert.equal(IMMERSIVE_MIN_AROUSAL, 0.42)

    const t0 = Date.parse('2026-12-29T13:00:00Z')
    let st = createInitialState(t0)
    const cfgParentOff = normalizeConfig({ enabled: true, continuousEnabled: false, continuousImmersive: true })
    for (let i = 0; i < 4; i += 1) {
      const res = stepContinuousMode(st, {
        conversationId: 'conv-suppressed',
        userText: '贴紧点想要跟你亲密',
        isRealUserInput: true,
        tags: ['intimate'],
        arousal: 0.72,
        config: cfgParentOff,
        now: t0 + i * 30_000,
      })
      assert.equal(res.active, false)
      assert.equal(res.changed, false)
      assert.equal(res.notice, '')
      assert.equal(res.event, 'none')
      st = res.state
    }
    assert.equal(st.continuousSessions['conv-suppressed'], undefined)

    for (const phrase of ['好呀，挂上吧', '帮我挂上', '挂持续模式', '开沉浸模式', '开启沉浸模式']) {
      const hit = detectContinuousIntent(phrase, { isActive: false })
      assert.equal(hit.action, 'start', `Expected start for "${phrase}", got ${JSON.stringify(hit)}`)
    }
    const withInterval = detectContinuousIntent('嗯，帮我挂上，每隔90秒来一句', { isActive: false })
    assert.equal(withInterval.action, 'start')
    assert.equal(withInterval.intervalSec, 90)

    for (const nonTrigger of [
      '开启沉浸模式是不是太消耗额度了？',
      '挂持续模式这个功能好不好用？',
      '不要挂持续模式',
      '不用帮我挂上',
      '别开沉浸模式',
      '好',
      '行',
      '嗯',
      '好呀',
      '嗯嗯',
    ]) {
      const miss = detectContinuousIntent(nonTrigger, { isActive: false })
      assert.equal(miss.action, 'none', `Must NOT trigger on "${nonTrigger}", got ${JSON.stringify(miss)}`)
    }
  })

  it('32. Runs full immersive continuous lifecycle: 3-turn auto-arm, chat reset, no-ask notice, 15m post-stop cooldown, and legacy normalization', () => {
    const t0 = Date.parse('2026-12-29T13:10:00Z')
    const cfgOff = normalizeConfig({
      enabled: true,
      continuousEnabled: true,
      continuousImmersive: false,
      continuousDefaultIntervalSec: 120,
      continuousMaxIdleRounds: 2,
      continuousMaxTotalRounds: 10,
      userName: '对方',
    })
    const cfgOn = { ...cfgOff, continuousImmersive: true }
    const cid = 'conv-imm-life'

    const normLegacy = normalizeContinuousSessions({
      [cid]: { active: false, intervalSec: 120, roundCount: 2, idleRounds: 0, maxIdleRounds: 6, maxTotalRounds: 20, startedAt: t0, lastTickAt: t0, topic: '旧' },
    })
    assert.equal(normLegacy[cid].immersive, false)
    assert.equal(normLegacy[cid].intimateStreak, 0)
    assert.equal(normLegacy[cid].lastStoppedAt, 0)

    // Default off -> 4 hot intimate turns never auto-start
    let stOff = createInitialState(t0)
    for (let i = 0; i < 4; i += 1) {
      const r = stepContinuousMode(stOff, {
        conversationId: cid,
        userText: '贴紧点抱着亲',
        isRealUserInput: true,
        tags: ['intimate'],
        arousal: 0.65,
        config: cfgOff,
        now: t0 + i * 20_000,
      })
      assert.equal(r.active, false)
      assert.equal(r.event, 'none')
      assert.equal(r.notice, '')
      stOff = r.state
    }

    // Enabled -> streak 1 -> 2 -> ordinary chat resets streak to 0
    let st = createInitialState(t0)
    const s1 = stepContinuousMode(st, { conversationId: cid, userText: '贴过来', isRealUserInput: true, tags: ['intimate'], arousal: 0.25, config: cfgOn, now: t0 + 10_000 })
    assert.equal(s1.state.continuousSessions[cid].intimateStreak, 1)
    assert.equal(s1.notice, '')

    const s2 = stepContinuousMode(s1.state, { conversationId: cid, userText: '继续亲', isRealUserInput: true, tags: [], arousal: 0.45, config: cfgOn, now: t0 + 20_000 })
    assert.equal(s2.state.continuousSessions[cid].intimateStreak, 2)
    assert.equal(s2.notice, '')

    const sReset = stepContinuousMode(s2.state, { conversationId: cid, userText: '对了明天买什么菜', isRealUserInput: true, tags: ['chat'], arousal: 0.20, config: cfgOn, now: t0 + 30_000 })
    assert.equal(sReset.state.continuousSessions[cid].intimateStreak, 0)
    assert.equal(sReset.notice, '')

    // 3 consecutive hot intimate turns -> auto-arms immersive_start
    const h1 = stepContinuousMode(sReset.state, { conversationId: cid, userText: '抱紧我', isRealUserInput: true, tags: ['intimate'], arousal: 0.30, config: cfgOn, now: t0 + 40_000 })
    const h2 = stepContinuousMode(h1.state, { conversationId: cid, userText: '别松开', isRealUserInput: true, tags: [], arousal: 0.42, config: cfgOn, now: t0 + 50_000 })
    const h3 = stepContinuousMode(h2.state, { conversationId: cid, userText: '还要更近一点', isRealUserInput: true, tags: ['intimate'], arousal: 0.58, config: cfgOn, now: t0 + 60_000 })
    assert.equal(h3.active, true)
    assert.equal(h3.event, 'immersive_start')
    assert.equal(h3.state.continuousSessions[cid].immersive, true)
    assert.equal(h3.state.continuousSessions[cid].intimateStreak, 0)
    assert.ok(h3.notice.includes('[沉浸模式已自动开启（第 1/10 轮｜间隔 120s｜安全阀 2 轮无回应自动停）'))
    assert.ok(h3.notice.includes('沉浸模式静默接管，无需再出声询问是否开启持续模式'))
    assert.ok(h3.notice.includes('对方继续打字会自动取消零打扰'))
    assert.ok(h3.notice.includes('DurationSeconds=120') && h3.notice.includes('TimerCondition="any"'))

    // Wakeup & interject preserve immersive=true and no-ask instruction
    const wake1 = stepContinuousMode(h3.state, { conversationId: cid, userText: '[持续模式续接] 轻声继续', isRealUserInput: false, config: cfgOn, now: t0 + 180_000 })
    assert.equal(wake1.active, true)
    assert.equal(wake1.state.continuousSessions[cid].immersive, true)
    assert.ok(wake1.notice.includes('[沉浸模式进行中') && wake1.notice.includes('无需再出声询问是否开启持续模式'))

    const interj = stepContinuousMode(wake1.state, { conversationId: cid, userText: '嗯……别停', isRealUserInput: true, tags: ['intimate'], arousal: 0.62, config: cfgOn, now: t0 + 210_000 })
    assert.equal(interj.active, true)
    assert.equal(interj.event, 'interject')
    assert.equal(interj.state.continuousSessions[cid].immersive, true)
    assert.ok(interj.notice.includes('[沉浸模式进行中') && interj.notice.includes('无需再出声询问是否开启持续模式'))

    // Explicit stop sets lastStoppedAt and activates 15m cooldown
    const tStop = t0 + 240_000
    const stopped = stepContinuousMode(interj.state, { conversationId: cid, userText: '好了', isRealUserInput: true, config: cfgOn, now: tStop })
    assert.equal(stopped.active, false)
    assert.equal(stopped.event, 'stop')
    assert.equal(stopped.state.continuousSessions[cid].immersive, false)
    assert.equal(stopped.state.continuousSessions[cid].intimateStreak, 0)
    assert.equal(stopped.state.continuousSessions[cid].lastStoppedAt, tStop)

    let cdState = stopped.state
    for (let i = 1; i <= 4; i += 1) {
      const rCd = stepContinuousMode(cdState, {
        conversationId: cid,
        userText: '再贴一会儿',
        isRealUserInput: true,
        tags: ['intimate'],
        arousal: 0.70,
        config: cfgOn,
        now: tStop + i * 2 * 60_000,
      })
      assert.equal(rCd.active, false, `Must stay blocked during 15m cooldown (turn ${i})`)
      assert.equal(rCd.notice, '')
      cdState = rCd.state
    }

    // Past 15m cooldown -> allowed to re-trigger
    const reTrig = stepContinuousMode(cdState, {
      conversationId: cid,
      userText: '想再靠紧一点',
      isRealUserInput: true,
      tags: ['intimate'],
      arousal: 0.70,
      config: cfgOn,
      now: tStop + IMMERSIVE_RETRIGGER_COOLDOWN_MS + 1000,
    })
    assert.equal(reTrig.active, true)
    assert.equal(reTrig.event, 'immersive_start')
    assert.equal(reTrig.state.continuousSessions[cid].immersive, true)

    // Safety valve auto_stop and manual setContinuousSession(stop) both stamp lastStoppedAt & clear immersive
    const tAuto1 = tStop + IMMERSIVE_RETRIGGER_COOLDOWN_MS + 121_000
    const a1 = stepContinuousMode(reTrig.state, { conversationId: cid, userText: '[持续模式续接] 1', isRealUserInput: false, config: cfgOn, now: tAuto1 })
    const tAuto2 = tAuto1 + 120_000
    const a2 = stepContinuousMode(a1.state, { conversationId: cid, userText: '[持续模式续接] 2', isRealUserInput: false, config: cfgOn, now: tAuto2 })
    assert.equal(a2.active, false)
    assert.equal(a2.event, 'auto_stop')
    assert.equal(a2.state.continuousSessions[cid].immersive, false)
    assert.equal(a2.state.continuousSessions[cid].lastStoppedAt, tAuto2)

    const tManStop = tAuto2 + 5000
    const mStopped = setContinuousSession(reTrig.state, { conversationId: cid, action: 'stop', config: cfgOn, now: tManStop })
    assert.equal(mStopped.session.active, false)
    assert.equal(mStopped.session.immersive, false)
    assert.equal(mStopped.session.intimateStreak, 0)
    assert.equal(mStopped.session.lastStoppedAt, tManStop)
  })

  it('33. End-to-end PreInvocation hook auto-arms immersive mode after 3 intimate turns when enabled and stays silent when off', () => {
    const spOn = tempFile('imm-hook-on-state')
    const spOff = tempFile('imm-hook-off-state')
    const cpOn = tempFile('imm-hook-on-cfg')
    const cpOff = tempFile('imm-hook-off-cfg')
    const cid = 'conv-imm-e2e'

    const baseCfg = {
      enabled: true,
      moodInjection: false,
      bodyNotice: false,
      crossWindowNotes: false,
      pinRehydration: false,
      contextGuard: false,
      behaviorDrive: false,
      integritySentinel: false,
      continuousEnabled: true,
      continuousDefaultIntervalSec: 120,
      continuousMaxIdleRounds: 4,
      continuousMaxTotalRounds: 12,
    }
    fs.writeFileSync(cpOn, JSON.stringify({ ...baseCfg, continuousImmersive: true }), 'utf8')
    fs.writeFileSync(cpOff, JSON.stringify({ ...baseCfg, continuousImmersive: false }), 'utf8')
    saveState(createInitialState(Date.now() - 60_000), spOn)
    saveState(createInitialState(Date.now() - 60_000), spOff)

    for (const msg of ['贴紧点想要跟你亲密', '再吻过来一点想要你', '别松开贴紧点蹭着']) {
      assert.deepEqual(
        runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: msg, invocationNum: 1 }, spOff, { MOOD_PULSE_CONFIG_PATH: cpOff }),
        {},
      )
    }
    assert.equal(loadState(spOff).continuousSessions[cid], undefined)

    assert.deepEqual(
      runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '贴紧点想要跟你亲密', invocationNum: 1 }, spOn, { MOOD_PULSE_CONFIG_PATH: cpOn }),
      {},
    )
    assert.equal(loadState(spOn).continuousSessions[cid].intimateStreak, 1)

    assert.deepEqual(
      runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '再吻过来一点想要你', invocationNum: 1 }, spOn, { MOOD_PULSE_CONFIG_PATH: cpOn }),
      {},
    )
    assert.equal(loadState(spOn).continuousSessions[cid].intimateStreak, 2)

    const out3 = runHook(PRE_INVOCATION_HOOK, { conversationId: cid, lastUserInput: '别松开贴紧点蹭着', invocationNum: 1 }, spOn, { MOOD_PULSE_CONFIG_PATH: cpOn })
    const msg3 = out3?.injectSteps?.[0]?.systemMessage?.systemMessage || ''
    assert.ok(msg3.includes('[沉浸模式已自动开启'))
    assert.ok(msg3.includes('无需再出声询问是否开启持续模式'))
    assert.equal(loadState(spOn).continuousSessions[cid].active, true)
    assert.equal(loadState(spOn).continuousSessions[cid].immersive, true)
    assert.equal(loadState(spOn).continuousSessions[cid].intimateStreak, 0)
  })

  it('34. Supports continuousImmersive via mood_settings & app_save_config, validates nested UI sub-switch & badge, and verifies guide no-ask rule', () => {
    const sp = tempFile('imm-mcp-state')
    const cp = tempFile('imm-mcp-cfg')
    const pp = tempFile('imm-mcp-pins')
    saveState(createInitialState(Date.now()), sp)
    fs.writeFileSync(cp, JSON.stringify({ enabled: true, continuousEnabled: true, continuousImmersive: false }), 'utf8')

    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mood_settings', arguments: { continuousImmersive: true } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'app_save_config', arguments: { continuousImmersive: false } } }),
    ].join('\n') + '\n'

    const out = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp, MOOD_PULSE_PINS_PATH: pp }),
    })
    const res = out.trim().split('\n').map((l) => JSON.parse(l))

    assert.equal(res[0].result.tools.length, 14)
    const settingsTool = res[0].result.tools.find((t) => t.name === 'mood_settings')
    assert.ok(settingsTool.inputSchema.properties.continuousImmersive)

    const toggledOn = JSON.parse(res[1].result.content[0].text)
    assert.equal(toggledOn.ok, true)
    assert.equal(toggledOn.continuousImmersive, true)
    assert.equal(res[1].result.structuredContent.config.continuousImmersive, true)
    assert.equal(res[2].result.structuredContent.config.continuousImmersive, false)

    const guideText = fs.readFileSync(path.join(PLUGIN_ROOT, 'rules', 'mood-pulse-guide.md'), 'utf8')
    assert.ok(/^---\r?\ntrigger:\s*always_on\b/.test(guideText))
    assert.ok(guideText.includes('未开启「沉浸模式」时') && guideText.includes('要不要挂上持续模式让我自己接着来'))
    assert.ok(guideText.includes('已开启「沉浸模式」时') && guideText.includes('默认关闭上述主动追问'))
    assert.ok(guideText.includes('[沉浸模式已自动开启...'))

    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'settings.html'), 'utf8')
    for (const token of [
      'continuousImmersiveRow',
      'chkContinuousImmersive',
      '沉浸模式（亲密高涨自动静默续接）',
      'continuousImmersive',
      'activeCur.immersive ? "沉浸模式" : "持续模式"',
      '1.4.2',
    ]) {
      assert.ok(html.includes(token), `Missing v1.4.2 immersive UI token: ${token}`)
    }
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch && scriptMatch[1])
    assert.doesNotThrow(() => new Function(scriptMatch[1]))
  })

  it('35. Filters archived/subagent/ghost sessions cleanly (no lastTurnDigests leak, pagination, liveAuthoritative + stale flag, full remove cleanup, UI tokens)', async () => {
    const t0 = Date.parse('2026-12-29T15:00:00Z')

    // (A) lastTurnDigests MUST NEVER leak ghost IDs into mergeSessionsList
    const stGhost = createInitialState(t0)
    stGhost.lastActiveConversationId = 'live-active-1'
    stGhost.knownSessions = {
      'live-active-1': { id: 'live-active-1', lastSeenAt: t0 - 5000, preview: '活跃会话' },
      'archived-known': { id: 'archived-known', lastSeenAt: t0 - 4000, preview: '已归档会话' },
      'checked-stale': { id: 'checked-stale', lastSeenAt: t0 - 3000, preview: '已勾选旧会话' },
    }
    stGhost.lastTurnDigests = {
      'live-active-1': { d: 'h1', at: t0 },
      'ghost-only-digest': { d: 'h2', at: t0 + 1000 },
      __global__: { d: 'h3', at: t0 + 2000 },
    }
    const cfgGhost = normalizeConfig({
      behaviorSessions: ['checked-stale'],
      sessionAliases: { 'unchecked-alias': '未勾选旧别名', 'checked-stale': '旧勾选窗' },
    })

    const offline = mergeSessionsList({ liveSessions: [], liveAuthoritative: false, state: stGhost, config: cfgGhost })
    assert.ok(!offline.some((s) => s.id === 'ghost-only-digest'), 'lastTurnDigests-only ID must NEVER appear')
    assert.ok(offline.some((s) => s.id === 'archived-known' && s.stale === false))
    assert.ok(offline.some((s) => s.id === 'unchecked-alias' && s.stale === false))
    assert.equal(offline.find((s) => s.id === 'live-active-1').lastSeenAt, t0)

    const auth = mergeSessionsList({
      liveSessions: [{ id: 'live-active-1', title: '实时活跃窗', lastSeenAt: t0 - 1000 }],
      liveAuthoritative: true,
      state: stGhost,
      config: cfgGhost,
    })
    assert.deepEqual(auth.map((s) => s.id), ['live-active-1', 'checked-stale'])
    assert.equal(auth[0].stale, false)
    assert.equal(auth[1].stale, true)
    assert.equal(auth[1].enabled, true)

    // (B) fetchLiveAntigravitySessionsResult: pagination (pageSize: 100), archived/subagent filter, state.updateTime
    const seenBodies = []
    const pagedRes = await fetchLiveAntigravitySessionsResult({
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:19999', ANTIGRAVITY_CSRF_TOKEN: 'tok' },
      maxPages: 5,
      fetchFn: async (_url, opts) => {
        const body = JSON.parse(opts.body)
        seenBodies.push(body)
        if (!body.pageToken) {
          return {
            ok: true,
            json: async () => ({
              conversations: [
                { id: 'act-1', title: '主窗1', state: { updateTime: '2026-12-29T14:00:00Z' } },
                { id: 'arch-1', title: '归档窗', annotations: { archived: true } },
                { id: 'sub-1', title: '子会话', metadata: { parentConversationId: 'act-1' } },
              ],
              nextPageToken: 'page-2',
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            conversations: [
              { id: 'act-2', annotations: { title: '主窗2' }, state: { updateTime: { seconds: 1798556400, nanos: 0 } } },
            ],
            nextPageToken: '',
          }),
        }
      },
    })
    assert.equal(pagedRes.ok, true)
    assert.equal(pagedRes.complete, true)
    assert.equal(seenBodies.length, 2)
    assert.equal(seenBodies[0].pageSize, 100)
    assert.equal(seenBodies[0].includeArchived, false)
    assert.equal(seenBodies[1].pageToken, 'page-2')
    assert.deepEqual(pagedRes.sessions.map((s) => s.id), ['act-1', 'act-2'])
    assert.equal(pagedRes.sessions[0].lastSeenAt, Date.parse('2026-12-29T14:00:00Z'))
    assert.equal(pagedRes.sessions[1].lastSeenAt, 1798556400 * 1000)

    const partialDash = { config: cfgGhost, behavior: { conversationId: 'live-active-1', sessionLabel: '' }, sessions: [] }
    await enrichDashboardSessions(partialDash, stGhost, cfgGhost, {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:19999', ANTIGRAVITY_CSRF_TOKEN: 'tok' },
      maxPages: 1,
      fetchFn: async () => ({
        ok: true,
        json: async () => ({ conversations: [{ id: 'live-active-1', title: '实时窗' }], nextPageToken: 'more' }),
      }),
    })
    assert.ok(partialDash.sessions.some((s) => s.id === 'archived-known'))

    const authDash = { config: cfgGhost, behavior: { conversationId: 'live-active-1', sessionLabel: '' }, sessions: [] }
    await enrichDashboardSessions(authDash, stGhost, cfgGhost, {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:19999', ANTIGRAVITY_CSRF_TOKEN: 'tok' },
      fetchFn: async () => ({
        ok: true,
        json: async () => ({ conversations: [{ id: 'live-active-1', title: '实时窗' }] }),
      }),
    })
    assert.ok(!authDash.sessions.some((s) => s.id === 'archived-known'))
    assert.equal(authDash.sessions.find((s) => s.id === 'checked-stale')?.stale, true)

    // (C) app_session_action(remove) clears config + knownSessions + lastTurnDigests + inactive continuousSessions
    const sp = tempFile('sess-remove-clean-state')
    const cp = tempFile('sess-remove-clean-cfg')
    const pp = tempFile('sess-remove-clean-pins')
    const seed = createInitialState(t0)
    seed.lastActiveConversationId = 'conv-live-stay'
    seed.knownSessions = {
      'conv-live-stay': { id: 'conv-live-stay', lastSeenAt: t0, preview: '保留会话' },
      'conv-ghost-del': { id: 'conv-ghost-del', lastSeenAt: t0 - 1000, preview: '待删会话' },
    }
    seed.lastTurnDigests = {
      'conv-live-stay': { d: 'a', at: t0 },
      'conv-ghost-del': { d: 'b', at: t0 - 1000 },
    }
    seed.continuousSessions = {
      'conv-ghost-del': { active: false, immersive: false, intimateStreak: 0, lastStoppedAt: t0 - 500, intervalSec: 120, roundCount: 2, idleRounds: 0, maxIdleRounds: 6, maxTotalRounds: 20, startedAt: t0 - 2000, lastTickAt: t0 - 500, topic: '旧' },
    }
    saveState(seed, sp)
    fs.writeFileSync(
      cp,
      JSON.stringify({
        enabled: true,
        behaviorDrive: true,
        behaviorScope: 'selected',
        behaviorSessions: ['conv-ghost-del'],
        sessionAliases: { 'conv-ghost-del': '旧归档窗' },
      }),
      'utf8',
    )

    const rpcRemove = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'app_session_action', arguments: { action: 'remove', id: 'conv-ghost-del' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'app_get_dashboard', arguments: {} } }),
    ].join('\n') + '\n'
    const out = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcRemove,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp, MOOD_PULSE_PINS_PATH: pp }),
    })
    const res = out.trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(!res[0].result.structuredContent.sessions.some((s) => s.id === 'conv-ghost-del'))
    assert.ok(!res[1].result.structuredContent.sessions.some((s) => s.id === 'conv-ghost-del'))
    const afterSt = loadState(sp)
    assert.equal(afterSt.knownSessions['conv-ghost-del'], undefined)
    assert.equal(afterSt.lastTurnDigests['conv-ghost-del'], undefined)
    assert.equal(afterSt.continuousSessions['conv-ghost-del'], undefined)

    // (D) UI stale badge & remove button tokens + inline JS check
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'settings.html'), 'utf8')
    for (const token of [
      'session-stale-tag',
      '已归档/已删除',
      '!s.isCurrent || s.source === "manual" || s.alias || s.enabled || s.stale',
      '从列表移除该会话',
      '1.4.2',
    ]) {
      assert.ok(html.includes(token), `Missing v1.4.2 session cleanup UI token: ${token}`)
    }
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch && scriptMatch[1])
    assert.doesNotThrow(() => new Function(scriptMatch[1]))
  })
})
