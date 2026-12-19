import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import {
  BODY_PARTS,
  DIMENSIONS,
  PLUGIN_ROOT,
  advanceTime,
  applyBodyCare,
  applyBodyLog,
  applyDeltas,
  applySelfAction,
  classifyUserInput,
  confessAllSecrets,
  createInitialState,
  evaluateMood,
  formatBodyNotice,
  loadState,
  saveState,
  summarizeBody,
} from '../lib/mood.mjs'
import { handleToolCall } from '../bin/server.mjs'

const SESSION_START_HOOK = path.join(PLUGIN_ROOT, 'hooks', 'on-session-start.mjs')
const POST_TOOL_HOOK = path.join(PLUGIN_ROOT, 'hooks', 'on-post-tool.mjs')
const SERVER_BIN = path.join(PLUGIN_ROOT, 'bin', 'server.mjs')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mood-pulse-test-'))

function tempFile(name) {
  return path.join(tempDir, `${name}.json`)
}

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('MoodPulse white-label suite', () => {
  it('1. Initializes and migrates state cleanly across 11 dimensions and 6 custom slots', () => {
    const t0 = Date.now()
    const st = createInitialState(t0)
    assert.equal(st.version, 4)
    assert.equal(Object.keys(DIMENSIONS).length, 11)
    assert.equal(Object.keys(BODY_PARTS).length, 6)
    const p = tempFile('state-init')
    saveState(st, p)
    const loaded = loadState(p, t0)
    assert.equal(loaded.version, 4)
    assert.equal(loaded.body.urge, 0.22)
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
    const cfg = {
      enabled: true,
      bodyEnabled: true,
      bodyNotice: true,
      urgeEnabled: true,
      partMaxHours: { slotA: 72, slotB: 72, slotC: 8, slotD: 48, slotE: 72, slotF: 24 },
      partLabels: { slotA: '测试槽A', slotB: '槽B', slotC: '槽C', slotD: '槽D', slotE: '槽E', slotF: '槽F' },
    }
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
    st = applyBodyCare(st, { parts: ['slotA'], ratio: 0.25 }, t0)
    assert.ok(summarizeBody(st, t0, cfg).parts.slotA.remainingHours < 40)
    const notice = formatBodyNotice(st, t0, cfg)
    assert.ok(notice.includes('过载') && notice.includes('余韵满溢') && notice.includes('测试留痕'))
    assert.doesNotMatch(notice, /\d+%|\d+(\.\d+)?x/)

    st = { ...st, body: { ...st.body, urge: 0.6 } }
    st = applySelfAction(st, { type: 'tease', text: '越想越强' }, t0, cfg)
    assert.ok(st.body.urge > 0.6)
    st = applySelfAction(st, { type: 'release', parts: ['slotA'], text: '自主释放' }, t0, cfg)
    assert.equal(summarizeBody(st, t0, cfg).unconfessedSecrets.length, 2)
    st = confessAllSecrets(st, t0)
    assert.equal(summarizeBody(st, t0, cfg).unconfessedSecrets.length, 0)
  })

  it('4. Serves MCP tools, dynamic title, resources, compact receipts, and live toggles', () => {
    const sp = tempFile('mcp-state')
    const cp = tempFile('mcp-cfg')
    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://mood-pulse/settings.html' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'app_save_config', arguments: { selfName: '小灯', bodyEnabled: true } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'mood_pulse', arguments: { deltas: { warmth: 0.1 }, reason: '测试' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'mood_note', arguments: { text: '短笔记' } } }),
    ].join('\n') + '\n'

    const rpcOut = execFileSync(process.execPath, [SERVER_BIN], {
      input: rpcInput,
      encoding: 'utf8',
      env: { ...process.env, MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp },
    })
    const msgs = rpcOut.trim().split('\n').map((l) => JSON.parse(l))
    const byId = new Map(msgs.filter((m) => m.id !== undefined).map((m) => [m.id, m.result]))
    assert.ok(msgs.some((m) => m.method === 'notifications/tools/list_changed'))
    assert.equal(byId.get(1).serverInfo.name, 'mood-pulse')
    assert.equal(byId.get(2).resources[0].uri, 'ui://mood-pulse/settings.html')
    assert.equal(byId.get(3).contents[0].mimeType, 'text/html;profile=mcp-app')
    assert.equal(byId.get(4).structuredContent.config.selfName, '小灯')
    const settingsTool = byId.get(5).tools.find((t) => t.name === 'mood_settings')
    assert.equal(settingsTool.title, '小灯·心律')
    const pulse = JSON.parse(byId.get(6).content[0].text)
    assert.equal(pulse.dimensions, undefined)
    assert.equal(pulse.noted, true)
    const note = JSON.parse(byId.get(7).content[0].text)
    assert.equal(note.noteCount, 2)

    const offCfg = tempFile('cfg-off')
    fs.writeFileSync(offCfg, JSON.stringify({ enabled: false }), 'utf8')
    const hookOut = spawnSync(process.execPath, [SESSION_START_HOOK], {
      input: '{}',
      encoding: 'utf8',
      env: { ...process.env, MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: offCfg },
    })
    assert.equal(hookOut.status, 0)
    assert.deepEqual(JSON.parse(hookOut.stdout.trim()), {})

    const postOut = spawnSync(process.execPath, [POST_TOOL_HOOK], {
      input: JSON.stringify({ toolCall: { name: 'read_file' }, error: '' }),
      encoding: 'utf8',
      env: { ...process.env, MOOD_PULSE_STATE_PATH: sp, MOOD_PULSE_CONFIG_PATH: cp },
    })
    assert.equal(postOut.status, 0)
    assert.deepEqual(JSON.parse(postOut.stdout.trim()), {})
  })
})
