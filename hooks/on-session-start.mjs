import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../lib/config.mjs'
import {
  advanceTime,
  decideInjection,
  formatBodyNotice,
  loadState,
  resolveStatePath,
  saveState,
  syncCrossWindowNotes,
} from '../lib/mood.mjs'
import { evaluatePinRehydration, inspectTranscriptTail, resolvePinsPath } from '../lib/pins.mjs'
import { resolveAgentsPath } from '../lib/persona.mjs'
import { injectStep, readStdinJson, writeStdoutJson } from './hook-utils.mjs'

const __filename = fileURLToPath(import.meta.url)

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

export function checkVaultIntegrity(
  config,
  { liveAgentsPath = resolveAgentsPath(), livePinsPath = resolvePinsPath() } = {},
) {
  try {
    if (!config.integritySentinel || !config.vaultDir) return null
    const vaultDir = config.vaultDir
    const manifestPath = path.join(vaultDir, 'manifest.sha256')
    if (!fs.existsSync(manifestPath)) return null
    const raw = fs.readFileSync(manifestPath, 'utf8')
    const missing = []
    const altered = []

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const idx = trimmed.indexOf('  ')
      if (idx === -1) continue
      const expected = trimmed.slice(0, idx)
      const rel = trimmed.slice(idx + 2)
      const target = path.join(vaultDir, rel)
      if (!fs.existsSync(target)) {
        missing.push(rel)
      } else if (sha256File(target) !== expected) {
        altered.push(rel)
      }
    }

    const mirrorAgents = path.join(vaultDir, 'AGENTS.md')
    if (
      liveAgentsPath &&
      fs.existsSync(liveAgentsPath) &&
      fs.existsSync(mirrorAgents) &&
      sha256File(liveAgentsPath) !== sha256File(mirrorAgents)
    ) {
      altered.push('LIVE:rules/AGENTS.md (!= mirror)')
    }

    const mirrorPins = path.join(vaultDir, 'pins_snapshot.json')
    if (
      livePinsPath &&
      fs.existsSync(livePinsPath) &&
      fs.existsSync(mirrorPins) &&
      sha256File(livePinsPath) !== sha256File(mirrorPins)
    ) {
      altered.push('LIVE:pins.json (!= mirror/pins_snapshot.json)')
    }

    if (missing.length === 0 && altered.length === 0) return null

    const parts = []
    if (missing.length > 0) parts.push(`缺损 ${missing.length} 项：${missing.slice(0, 5).join('、')}`)
    if (altered.length > 0) parts.push(`变动 ${altered.length} 项：${altered.slice(0, 5).join('、')}`)
    return (
      `[防篡改哨兵提醒] 检测到核心档案与最新镜像存在差异（${parts.join('；')}）。` +
      `若刚更新了规则或置顶尚未同步，提醒${config.userName}刷新本地备份镜像即可；若未主动改动，请立刻逐项核实。`
    )
  } catch {
    return null
  }
}

export function isSubagentSession(input = {}, env = process.env) {
  if (!input || typeof input !== 'object') return false
  if (
    input.isSubagent === true ||
    input.is_subagent === true ||
    Boolean(input.parentConversationId) ||
    Boolean(input.parent_conversation_id) ||
    Boolean(input.parentId) ||
    Boolean(input.subagent)
  ) {
    return true
  }

  const convId = String(input.conversationId || env.ANTIGRAVITY_CONVERSATION_ID || '').trim()
  const rootConvId = String(
    input.rootConversationId ||
      input.root_conversation_id ||
      env.ANTIGRAVITY_ROOT_CONVERSATION_ID ||
      '',
  ).trim()
  if (convId && rootConvId && convId !== rootConvId) {
    return true
  }
  return false
}

function main() {
  try {
    const config = loadConfig()
    if (!config.enabled) {
      writeStdoutJson({})
      process.exit(0)
    }

    const input = readStdinJson()
    if (isSubagentSession(input)) {
      writeStdoutJson({})
      process.exit(0)
    }

    const conversationId = input?.conversationId || ''
    const now = Date.now()
    const statePath = resolveStatePath()
    const settled = advanceTime(loadState(statePath, now, config), now, config)
    const decision = decideInjection(settled, { now, forceOnActive: true, config })
    const synced = config.crossWindowNotes
      ? syncCrossWindowNotes(decision.state, { conversationId, now, maxNotes: 2 })
      : { state: decision.state, notice: '', notes: [] }
    const tailInfo = conversationId ? inspectTranscriptTail(conversationId) : null
    const pinRes = config.pinRehydration
      ? evaluatePinRehydration(synced.state, { conversationId, isSessionStart: true, now, tailInfo })
      : { state: synced.state, shouldInject: false, reason: '', notice: '', stateChanged: false }

    saveState(pinRes.state, statePath)

    const messages = []
    if (config.moodInjection && decision.shouldInject && decision.evaluated.notice) {
      messages.push(decision.evaluated.notice)
    }
    const bodyNotice = formatBodyNotice(pinRes.state, now, config)
    if (bodyNotice) {
      messages.push(bodyNotice)
    }
    if (synced.notice) {
      messages.push(synced.notice)
    }
    if (pinRes.shouldInject && pinRes.notice) {
      messages.push(pinRes.notice)
    }
    const integrityAlert = checkVaultIntegrity(config)
    if (integrityAlert) {
      messages.push(integrityAlert)
    }

    if (messages.length > 0) {
      writeStdoutJson(injectStep(messages.join('\n')))
    } else {
      writeStdoutJson({})
    }
  } catch {
    writeStdoutJson({})
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main()
}
