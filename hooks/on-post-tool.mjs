import { loadConfig } from '../lib/config.mjs'
import { loadState, processToolEvent, resolveStatePath, saveState } from '../lib/mood.mjs'
import { readStdinJson, writeStdoutJson } from './hook-utils.mjs'

try {
  const config = loadConfig()
  if (!config.enabled) {
    writeStdoutJson({})
    process.exit(0)
  }
  const input = readStdinJson()
  const now = Date.now()
  const statePath = resolveStatePath()
  const current = loadState(statePath, now, config)
  const next = processToolEvent(current, {
    toolName: input?.toolCall?.name || '',
    error: input?.error || '',
    now,
    config,
  })
  saveState(next, statePath)
  writeStdoutJson({})
} catch {
  writeStdoutJson({})
}
