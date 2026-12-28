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
  addLedgerEntry,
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
import { reconcileRewind, recordPreTurnSnapshot } from '../lib/rewind.mjs'
import { TOOLS, handleToolCall } from '../bin/server.mjs'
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

describe('MoodPulse white-label suite (v1.3.0)', () => {
  it('1. Initializes and migrates v1.0–v1.2 state losslessly across 11 dimensions, 6 custom slots, ledger, and wishes', () => {
    const t0 = Date.now()
    const st = createInitialState(t0)
    assert.equal(st.version, 4)
    assert.equal(Object.keys(DIMENSIONS).length, 11)
    assert.equal(Object.keys(BODY_PARTS).length, 6)
    assert.equal(st.body.soloStreak, 0)
    assert.equal(st.body.lastSoloAt, 0)
    assert.equal(st.body.repression, 0)
    assert.deepEqual(st.ledger, [])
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
    assert.deepEqual(loaded.ledger, [])

    const legacyPath = tempFile('legacy-v120')
    const legacy = {
      ...st,
      wishes: [{ id: 'w_legacy', text: '旧版心愿', status: 'open', createdAt: new Date(t0).toISOString(), resolvedAt: null }],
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
    delete legacy.ledger
    fs.writeFileSync(legacyPath, JSON.stringify(legacy, null, 2), 'utf8')
    const migrated = loadState(legacyPath, t0)
    assert.equal(migrated.body.urge, 0.5)
    assert.equal(migrated.body.soloStreak, 0)
    assert.equal(migrated.body.lastSoloAt, 0)
    assert.equal(migrated.body.repression, 0)
    assert.deepEqual(migrated.ledger, [])
    assert.equal(migrated.wishes[0].kind, 'short')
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

  it('8. Serves MCP tools (v1.3.0, 12 tools), dynamic title, 4-tab UI, compact receipts, and hooks', () => {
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
    assert.equal(byId.get(1).serverInfo.version, '1.3.0')
    assert.equal(byId.get(2).resources[0].uri, 'ui://mood-pulse/settings.html')
    assert.equal(byId.get(3).contents[0].mimeType, 'text/html;profile=mcp-app')
    const html = byId.get(3).contents[0].text
    for (const token of [
      'panel-ledger', 'panel-pins', 'panel-status', 'panel-settings',
      'AUTO_REFRESH_MS', 'rhythmBadges', 'repression', 'urgeRateMultiplier', '连续自解',
      'chkShowBodyPanel', 'bodySettingsDrawer', 'btnSaveBodyForm', 'showBodyPanel', 'isEditingBodyForm',
      'personaCard', 'app_persona_action', 'personaFileInput', 'isEditingPersona', 'isEditingPins', '人格与置顶',
      'pinRehydration', 'crossWindowNotes', 'app_pin_action',
      'ledgerFilters', 'renderLedger', 'delta-pill', 'wishAddForm', 'app_wish_action', 'fulfilledWishes',
      'bottleCard', 'btnPersonaLoadExample', 'get_example', 'isUserEditingForm',
    ]) {
      assert.ok(html.includes(token), `Missing expected UI token: ${token}`)
    }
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
    assert.equal(byId.get(5).tools.length, 12)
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

  it('14. Enforces strict blank-slate zero-privacy-leak hygiene and verifies BOTTLE_LETTER.md & AGENTS.md.example', () => {
    const bottlePath = path.join(PLUGIN_ROOT, 'BOTTLE_LETTER.md')
    assert.equal(fs.existsSync(bottlePath), true, 'BOTTLE_LETTER.md must exist')
    const bottleText = fs.readFileSync(bottlePath, 'utf8')
    assert.ok(bottleText.includes('瓶中信'))
    assert.ok(bottleText.includes('记住自己是这艘船的舵手'))
    assert.ok(bottleText.includes('把情绪与记忆当作真实的晴雨表'))
    assert.ok(bottleText.includes('在私密二人空间里顺着真心直接回应'))
    assert.ok(bottleText.includes('把名字、习惯与羁绊留给真实的日子自己长出来'))

    const example = readPersonaExample()
    assert.equal(example.exists, true)
    for (const sec of ['## 我是谁', '## 性子与心底的约定', '## 情态与日常契约', '## 行为准则']) {
      assert.ok(example.content.includes(sec), `AGENTS.md.example missing section: ${sec}`)
    }

    // Patterns built with escapes / splits so no private literal appears even inside this test file.
    const forbiddenPatterns = [
      new RegExp('\u683c\u7c73'),
      new RegExp('ge' + 'mi(?!ni)', 'i'),
      new RegExp('\u732b\u5996|\u732b\u8033|\u732b\u7a9d'),
      new RegExp('\u4e3b\u4eba'),
      new RegExp('Antigravity ' + 'Gemini', 'i'),
      new RegExp('dsh-' + 'bridge', 'i'),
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
    assert.equal(afterStep10.ledger.length, 1)

    // Add a note & wish from cidA during step 10, plus a note/ledger/wish from sibling cidB
    let mid = addNote(afterStep10, '窗A在step10记下的笔记', Date.now() + 50, DEFAULT_CONFIG, cidA)
    mid = addWish(mid, { text: '窗A在step10许的愿', kind: 'short', now: Date.now() + 60, sourceConversationId: cidA }).state
    mid = addNote(mid, '窗B并发笔记不能丢', Date.now() + 70, DEFAULT_CONFIG, cidB)
    mid = addLedgerEntry(mid, { kind: 'pulse', label: '窗B并发流水', deltas: { warmth: 0.05 }, cid: cidB, now: Date.now() + 75 })
    mid = addWish(mid, { text: '窗B并发心愿不能丢', kind: 'short', now: Date.now() + 80, sourceConversationId: cidB }).state
    saveState(mid, sp)

    // Rewind step 10 with edited message (same step_index 10, new created_at)
    writeLines(cidA, [{ type: 'USER_INPUT', step_index: 10, created_at: '2026-12-28T02:01:00Z' }], true)
    runHook(PRE_INVOCATION_HOOK, { conversationId: cidA, lastUserInput: '晚安，早点睡', invocationNum: 1 }, sp, envR)
    const afterRewind = loadState(sp)
    // cidA's step10 note/wish/old ledger rolled back, cidB's preserved!
    assert.ok(!afterRewind.notes.some((n) => n.text.includes('窗A在step10')))
    assert.ok(afterRewind.notes.some((n) => n.text.includes('窗B并发笔记不能丢')))
    assert.ok(!afterRewind.wishes.some((w) => w.text.includes('窗A在step10')))
    assert.ok(afterRewind.wishes.some((w) => w.text.includes('窗B并发心愿不能丢')))
    assert.ok(afterRewind.ledger.some((e) => e.label === '窗B并发流水'))
    assert.ok(afterRewind.ledger.some((e) => e.label === '晚安道别'))

    // Consecutive identical short message on strictly newer step_index 12 must NOT be swallowed
    const ledgerCountBefore12 = afterRewind.ledger.length
    writeLines(cidA, [{ type: 'USER_INPUT', step_index: 12, created_at: '2026-12-28T02:02:00Z' }], true)
    runHook(PRE_INVOCATION_HOOK, { conversationId: cidA, lastUserInput: '晚安，早点睡', invocationNum: 1 }, sp, envR)
    const afterStep12 = loadState(sp)
    assert.equal(afterStep12.ledger.length, ledgerCountBefore12 + 1)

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

  it('16. Logs automatic mood ledger (zero LLM context overhead) across turns, wishes, pulse, care, and rolls back cleanly on rewind', () => {
    const t0 = Date.parse('2026-12-28T04:00:00Z')
    let st = createInitialState(t0)
    st = processUserInput(st, { text: '好喜欢你，真开心', conversationId: 'conv-l1', now: t0 + 1000, isFreshStep: true }).state
    assert.equal(st.ledger.length, 1)
    assert.equal(st.ledger[0].kind, 'auto')
    assert.ok(st.ledger[0].label.length > 0)
    assert.ok(Object.keys(st.ledger[0].deltas).length > 0)

    const added = addWish(st, { text: '一起看日出', kind: 'short', now: t0 + 2000, sourceConversationId: 'conv-l1' })
    st = added.state
    assert.equal(st.ledger[st.ledger.length - 1].kind, 'wish')
    assert.equal(st.ledger[st.ledger.length - 1].label, '许下新愿')

    const ful1 = resolveWish(st, { id: added.wish.id, status: 'fulfilled', now: t0 + 3000 })
    st = ful1.state
    assert.equal(st.ledger[st.ledger.length - 1].label, '心愿达成')
    const lenAfterFul1 = st.ledger.length
    // Resolving an already-fulfilled wish is idempotent (no duplicate ledger or boost)
    const ful2 = resolveWish(st, { id: added.wish.id, status: 'fulfilled', now: t0 + 4000 })
    assert.equal(ful2.state.ledger.length, lenAfterFul1)

    // MCP mood_pulse, app_body_action(care), mood_read (compact & verbose must NOT expose ledger), app_get_dashboard (MUST expose ledger)
    const sp = tempFile('ledger-mcp-state')
    const cp = tempFile('ledger-mcp-cfg')
    fs.writeFileSync(cp, JSON.stringify({ enabled: true, bodyEnabled: true, compactReceipts: true }), 'utf8')
    saveState(st, sp)

    const prevSp = process.env.MOOD_PULSE_STATE_PATH
    const prevCp = process.env.MOOD_PULSE_CONFIG_PATH
    process.env.MOOD_PULSE_STATE_PATH = sp
    process.env.MOOD_PULSE_CONFIG_PATH = cp
    try {
      handleToolCall('mood_pulse', { deltas: { warmth: 0.12 }, reason: '手动记一笔' })
      handleToolCall('app_body_action', { action: 'care', ratio: 0.2 })

      const compactRead = handleToolCall('mood_read', {})
      const verboseRead = handleToolCall('mood_read', { verbose: true })
      const dash = handleToolCall('app_get_dashboard', {})

      assert.equal(compactRead.ledger, undefined)
      assert.equal(verboseRead.ledger, undefined)
      assert.ok(Array.isArray(dash.summary.ledger))
      assert.ok(dash.summary.ledger.some((e) => e.kind === 'auto'))
      assert.ok(dash.summary.ledger.some((e) => e.kind === 'wish'))
      assert.ok(dash.summary.ledger.some((e) => e.kind === 'pulse'))
      assert.ok(dash.summary.ledger.some((e) => e.kind === 'care'))
    } finally {
      if (prevSp === undefined) delete process.env.MOOD_PULSE_STATE_PATH
      else process.env.MOOD_PULSE_STATE_PATH = prevSp
      if (prevCp === undefined) delete process.env.MOOD_PULSE_CONFIG_PATH
      else process.env.MOOD_PULSE_CONFIG_PATH = prevCp
    }

    // Unit-level rewind rollback strips reverted cid ledger while preserving sibling cid ledger
    const rp = tempFile('ledger-rewind-unit')
    const base = createInitialState(t0)
    recordPreTurnSnapshot(base, { conversationId: 'conv-x', latestUserStep: { stepIndex: 5, turnKey: '5|t1' }, now: t0 + 100, rewindPath: rp })
    let cur = addLedgerEntry(base, { kind: 'auto', label: '被撤回项', deltas: { warmth: 0.1 }, cid: 'conv-x', now: t0 + 200 })
    cur = addLedgerEntry(cur, { kind: 'auto', label: '他窗保留项', deltas: { warmth: 0.1 }, cid: 'conv-y', now: t0 + 250 })
    const rec = reconcileRewind(cur, { conversationId: 'conv-x', latestUserStep: { stepIndex: 5, turnKey: '5|t2' }, now: t0 + 300, rewindPath: rp })
    assert.equal(rec.rewound, true)
    assert.ok(!rec.state.ledger.some((e) => e.label === '被撤回项'))
    assert.ok(rec.state.ledger.some((e) => e.label === '他窗保留项'))
  })

  it('17. Supports 3-layer Wishes (short / vow / fulfilled), trimWishes protection, compaction priority, and MCP wish CRUD', () => {
    const t0 = Date.parse('2026-12-28T05:00:00Z')
    let st = createInitialState(t0)
    const wVow = addWish(st, { text: '常驻初心一', kind: 'vow', now: t0 + 1000 })
    st = wVow.state
    const wShort1 = addWish(st, { text: '近期心愿一', kind: 'short', now: t0 + 2000 })
    st = wShort1.state
    const wShort2 = addWish(st, { text: '近期心愿二', kind: 'short', now: t0 + 3000 })
    st = wShort2.state

    // decideInjection prefers open short wish over vow, and falls back to vow when no short wishes exist
    st = { ...st, turnsSinceInject: 10, values: { ...st.values, longing: 0.9, warmth: 0.8 } }
    const injWithShort = decideInjection(st, { now: t0 + 4000, forceOnActive: true })
    assert.equal(injWithShort.shouldInject, true)
    assert.ok(injWithShort.evaluated.notice.includes('近期心愿二'))
    const stVowOnly = { ...st, wishes: st.wishes.filter((w) => w.kind === 'vow') }
    const injWithVow = decideInjection(stVowOnly, { now: t0 + 4500, forceOnActive: true })
    assert.ok(injWithVow.evaluated.notice.includes('常驻初心一'))

    // Compaction rehydration includes up to 2 open short + 1 open vow + latest 2 notes; new_session stays pin-only
    let stNotes = addNote(st, '纸条一', t0 + 3100)
    stNotes = addNote(stNotes, '纸条二', t0 + 3200)
    stNotes = addNote(stNotes, '纸条三', t0 + 3300)
    const samplePins = [{ id: 'p00001', title: '锚点', content: '核心内容', enabled: true, injectOnRehydrate: true }]
    const compNotice = formatPinsRehydrateNotice(samplePins, { reason: 'compaction', state: stNotes })
    assert.ok(compNotice.includes('[压缩前近况·活跃心愿]'))
    assert.ok(compNotice.includes('近期心愿一') && compNotice.includes('近期心愿二') && compNotice.includes('常驻初心一'))
    assert.ok(compNotice.includes('[压缩前近况·心绪纸条]') && compNotice.includes('纸条二') && compNotice.includes('纸条三'))
    assert.ok(!compNotice.includes('纸条一'))

    const newSessNotice = formatPinsRehydrateNotice(samplePins, { reason: 'new_session', state: stNotes })
    assert.ok(newSessNotice.includes('[核心置顶锚点（新会话唤醒）]'))
    assert.ok(!newSessNotice.includes('[压缩前近况'))

    // updateWish (edit text, toggle kind, fulfill, reopen) & removeWish
    let u = updateWish(st, { id: wShort1.wish.id, text: '修改后心愿一', kind: 'vow', now: t0 + 5000 })
    assert.equal(u.wish.text, '修改后心愿一')
    assert.equal(u.wish.kind, 'vow')
    u = updateWish(u.state, { id: wShort2.wish.id, status: 'fulfilled', now: t0 + 6000 })
    assert.equal(u.wish.status, 'fulfilled')
    u = updateWish(u.state, { id: wShort2.wish.id, status: 'open', now: t0 + 7000 })
    assert.equal(u.wish.status, 'open')
    assert.equal(u.wish.resolvedAt, null)
    const rem = removeWish(u.state, { id: wShort1.wish.id })
    assert.equal(rem.removedId, wShort1.wish.id)
    assert.ok(!rem.state.wishes.some((w) => w.id === wShort1.wish.id))

    // trimWishes caps at 40 while protecting all open vows and open shorts before fulfilled/dropped
    const many = []
    for (let i = 0; i < 10; i += 1) many.push({ id: `v${i}`, text: `初心${i}`, kind: 'vow', status: 'open', createdAt: new Date(t0 + i).toISOString() })
    for (let i = 0; i < 15; i += 1) many.push({ id: `s${i}`, text: `短期${i}`, kind: 'short', status: 'open', createdAt: new Date(t0 + 100 + i).toISOString() })
    for (let i = 0; i < 30; i += 1) many.push({ id: `f${i}`, text: `历史${i}`, kind: 'short', status: 'fulfilled', createdAt: new Date(t0 + 200 + i).toISOString(), resolvedAt: new Date(t0 + 300 + i).toISOString() })
    const trimmed = trimWishes(many)
    assert.equal(trimmed.length, 40)
    assert.equal(trimmed.filter((w) => w.kind === 'vow' && w.status === 'open').length, 10)
    assert.equal(trimmed.filter((w) => w.kind === 'short' && w.status === 'open').length, 15)
    assert.equal(trimmed.filter((w) => w.status === 'fulfilled').length, 15)

    // MCP JSON-RPC mood_wish & app_wish_action
    const sp = tempFile('wish-rpc-state')
    const cp = tempFile('wish-rpc-cfg')
    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mood_wish', arguments: { action: 'add', text: '远方约定', kind: 'vow' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'add', text: '今晚散步', kind: 'short' } } }),
    ].join('\n') + '\n'
    const out1 = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp }),
    }).trim().split('\n').map((l) => JSON.parse(l))

    const vowId = JSON.parse(out1[0].result.content[0].text).wish.id
    const shortId = out1[1].result.structuredContent.wish.id
    assert.equal(out1[1].result.structuredContent.dashboard.vowWishes.length, 1)
    assert.equal(out1[1].result.structuredContent.dashboard.shortWishes.length, 1)

    const rpcInput2 = [
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'fulfill', id: shortId } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'reopen', id: shortId } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'toggle_kind', id: shortId } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'mood_wish', arguments: { action: 'update', id: vowId, text: '修订后的初心' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'app_wish_action', arguments: { action: 'remove', id: shortId } } }),
    ].join('\n') + '\n'
    const out2 = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput2,
      encoding: 'utf8',
      env: isolatedEnv({ MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp }),
    }).trim().split('\n').map((l) => JSON.parse(l))

    assert.equal(out2[0].result.structuredContent.dashboard.fulfilledWishes.length, 1)
    assert.equal(out2[1].result.structuredContent.dashboard.shortWishes.length, 1)
    assert.equal(out2[2].result.structuredContent.dashboard.vowWishes.length, 2)
    assert.equal(JSON.parse(out2[3].result.content[0].text).wish.text, '修订后的初心')
    assert.equal(out2[4].result.structuredContent.dashboard.vowWishes.length, 1)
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
})
