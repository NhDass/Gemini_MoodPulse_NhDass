import { loadConfig } from '../lib/config.mjs'
import {
  decideInjection,
  formatBodyNotice,
  loadState,
  processUserInput,
  resolveStatePath,
  saveState,
} from '../lib/mood.mjs'
import { injectStep, readStdinJson, writeStdoutJson } from './hook-utils.mjs'

try {
  const config = loadConfig()
  if (!config.enabled) {
    writeStdoutJson({})
    process.exit(0)
  }

  const input = readStdinJson()
  const invocationNum = input?.invocationNum
  if (typeof invocationNum === 'number' && invocationNum > 1) {
    writeStdoutJson({})
    process.exit(0)
  }

  const now = Date.now()
  const statePath = resolveStatePath()
  const current = loadState(statePath, now)
  const processed = processUserInput(current, {
    text: input?.lastUserInput || '',
    conversationId: input?.conversationId || '',
    now,
  })
  const decision = decideInjection(processed.state, {
    maxDelta: processed.maxDelta,
    now,
  })

  saveState(decision.state, statePath)

  const parts = []
  if (config.moodInjection && decision.shouldInject && decision.evaluated.notice) {
    parts.push(decision.evaluated.notice)
  }
  if (decision.shouldInject && config.bodyEnabled && config.bodyNotice) {
    const bn = formatBodyNotice(decision.state, now, config)
    if (bn) parts.push(bn)
  }

  if (parts.length > 0) {
    writeStdoutJson(injectStep(parts.join('\n')))
  } else {
    writeStdoutJson({})
  }
} catch {
  writeStdoutJson({})
}
