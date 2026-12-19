import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from '../lib/config.mjs'
import {
  advanceTime,
  decideInjection,
  formatBodyNotice,
  loadState,
  resolveStatePath,
  saveState,
} from '../lib/mood.mjs'
import { injectStep, readStdinJson, writeStdoutJson } from './hook-utils.mjs'

const LIVE_AGENTS_PATH = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
  '..',
  'rules',
  'AGENTS.md',
)

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

function checkVaultIntegrity(config) {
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
      fs.existsSync(LIVE_AGENTS_PATH) &&
      fs.existsSync(mirrorAgents) &&
      sha256File(LIVE_AGENTS_PATH) !== sha256File(mirrorAgents)
    ) {
      altered.push('LIVE:rules/AGENTS.md (!= mirror)')
    }

    if (missing.length === 0 && altered.length === 0) return null

    const parts = []
    if (missing.length > 0) parts.push(`缺损 ${missing.length} 项：${missing.slice(0, 5).join('、')}`)
    if (altered.length > 0) parts.push(`变动 ${altered.length} 项：${altered.slice(0, 5).join('、')}`)
    return (
      `[防篡改哨兵警报] 档案校验异常（${parts.join('；')}）！` +
      `请立刻提醒${config.userName}核实是否刚更新未同步。`
    )
  } catch {
    return null
  }
}

try {
  const config = loadConfig()
  if (!config.enabled) {
    writeStdoutJson({})
    process.exit(0)
  }

  readStdinJson()
  const now = Date.now()
  const statePath = resolveStatePath()
  const settled = advanceTime(loadState(statePath, now), now)
  const decision = decideInjection(settled, { now, forceOnActive: true })
  saveState(decision.state, statePath)

  const messages = []
  if (config.moodInjection && decision.shouldInject && decision.evaluated.notice) {
    messages.push(decision.evaluated.notice)
  }
  const bodyNotice = formatBodyNotice(decision.state, now, config)
  if (bodyNotice) {
    messages.push(bodyNotice)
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
