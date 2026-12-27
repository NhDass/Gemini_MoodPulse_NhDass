import { loadConfig } from '../lib/config.mjs'
import {
  decideInjection,
  formatBodyNotice,
  loadState,
  processUserInput,
  resolveStatePath,
  saveState,
  syncCrossWindowNotes,
} from '../lib/mood.mjs'
import { evaluatePinRehydration } from '../lib/pins.mjs'
import { injectStep, readStdinJson, writeStdoutJson } from './hook-utils.mjs'
import { isSubagentSession } from './on-session-start.mjs'

try {
  const config = loadConfig()
  if (!config.enabled) {
    writeStdoutJson({})
    process.exit(0)
  }

  const input = readStdinJson()
  const now = Date.now()
  const statePath = resolveStatePath()
  const conversationId = input?.conversationId || ''
  const subagent = isSubagentSession(input)

  const invocationNum = input?.invocationNum
  if (typeof invocationNum === 'number' && invocationNum > 1) {
    // Still catch mid-turn auto-compaction checkpoints on follow-up tool-loop invocations
    if (config.pinRehydration && !subagent && conversationId) {
      const current = loadState(statePath, now, config)
      if (current?.pinRehydrateWatermarks?.[conversationId]) {
        const pinMid = evaluatePinRehydration(current, {
          conversationId,
          isSessionStart: false,
          now,
        })
        if (pinMid.shouldInject && pinMid.notice) {
          saveState(pinMid.state, statePath)
          writeStdoutJson(injectStep(pinMid.notice))
          process.exit(0)
        }
      }
    }
    writeStdoutJson({})
    process.exit(0)
  }

  const current = loadState(statePath, now, config)
  const processed = processUserInput(current, {
    text: input?.lastUserInput || '',
    conversationId,
    now,
    config,
  })

  // Tool callbacks within the same user turn must NEVER re-inject mood/body notices or bump turnsSinceInject,
  // while still syncing cross-window notes and detecting post-compaction checkpoints.
  if (processed.duplicateTurn) {
    const syncedDup = config.crossWindowNotes
      ? syncCrossWindowNotes(processed.state, { conversationId, now, maxNotes: 3 })
      : { state: processed.state, notice: '', notes: [] }
    const pinDup = (config.pinRehydration && !subagent)
      ? evaluatePinRehydration(syncedDup.state, { conversationId, isSessionStart: false, now })
      : { state: syncedDup.state, shouldInject: false, reason: '', notice: '', stateChanged: false }

    const dupParts = []
    if (syncedDup.notice) dupParts.push(syncedDup.notice)
    if (pinDup.shouldInject && pinDup.notice) dupParts.push(pinDup.notice)

    if (dupParts.length > 0 || pinDup.stateChanged) {
      saveState(pinDup.state, statePath)
    }
    if (dupParts.length > 0) {
      writeStdoutJson(injectStep(dupParts.join('\n')))
    } else {
      writeStdoutJson({})
    }
    process.exit(0)
  }

  const decision = decideInjection(processed.state, {
    maxDelta: processed.maxDelta,
    now,
    config,
  })

  const synced = config.crossWindowNotes
    ? syncCrossWindowNotes(decision.state, { conversationId, now, maxNotes: 3 })
    : { state: decision.state, notice: '', notes: [] }

  const pinRes = (config.pinRehydration && !subagent)
    ? evaluatePinRehydration(synced.state, { conversationId, isSessionStart: false, now })
    : { state: synced.state, shouldInject: false, reason: '', notice: '', stateChanged: false }

  saveState(pinRes.state, statePath)

  const parts = []
  if (config.moodInjection && decision.shouldInject && decision.evaluated.notice) {
    parts.push(decision.evaluated.notice)
  }
  if (decision.shouldInject && config.bodyEnabled && config.bodyNotice) {
    const bn = formatBodyNotice(pinRes.state, now, config)
    if (bn) parts.push(bn)
  }
  if (synced.notice) {
    parts.push(synced.notice)
  }
  if (pinRes.shouldInject && pinRes.notice) {
    parts.push(pinRes.notice)
  }

  if (parts.length > 0) {
    writeStdoutJson(injectStep(parts.join('\n')))
  } else {
    writeStdoutJson({})
  }
} catch {
  writeStdoutJson({})
}
