import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../lib/config.mjs'
import {
  decideInjection,
  formatBodyNotice,
  isSystemOrCronText,
  loadState,
  processUserInput,
  resolveStatePath,
  saveState,
  syncCrossWindowNotes,
} from '../lib/mood.mjs'
import { evaluatePinRehydration, inspectTranscriptTail } from '../lib/pins.mjs'
import { reconcileRewind, recordPreTurnSnapshot } from '../lib/rewind.mjs'
import { injectStep, readStdinJson, writeStdoutJson } from './hook-utils.mjs'
import { isSubagentSession } from './on-session-start.mjs'

const __filename = fileURLToPath(import.meta.url)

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

    const now = Date.now()
    const statePath = resolveStatePath()
    const conversationId = input?.conversationId || ''

    const invocationNum = input?.invocationNum
    if (typeof invocationNum === 'number' && invocationNum > 1) {
      // Catch mid-turn auto-compaction checkpoints on follow-up tool-loop invocations
      if (config.pinRehydration && conversationId) {
        const current = loadState(statePath, now, config)
        if (current?.pinRehydrateWatermarks?.[conversationId]) {
          const tailMid = inspectTranscriptTail(conversationId)
          const pinMid = evaluatePinRehydration(current, {
            conversationId,
            isSessionStart: false,
            now,
            tailInfo: tailMid,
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

    const userText = input?.lastUserInput || ''
    const isRealUserInput = !isSystemOrCronText(userText)
    const tail = conversationId ? inspectTranscriptTail(conversationId) : null
    const current = loadState(statePath, now, config)

    let workingState = current
    let rec = { state: current, rewound: false, sameTurnKey: false, freshStep: false, rewoundFromCapturedAt: null }
    if (isRealUserInput && tail?.latestUserStep) {
      rec = reconcileRewind(current, {
        conversationId,
        latestUserStep: tail.latestUserStep,
        now,
        statePath,
      })
      workingState = rec.state
      if (!rec.sameTurnKey) {
        recordPreTurnSnapshot(workingState, {
          conversationId,
          latestUserStep: tail.latestUserStep,
          now,
          statePath,
        })
      }
    }

    const processed = processUserInput(workingState, {
      text: userText,
      conversationId,
      now,
      config,
      isSameTurnKey: Boolean(rec.sameTurnKey),
      isFreshStep: Boolean(rec.freshStep),
    })

    // Tool callbacks within the same user turn must NEVER re-inject mood/body notices or bump turnsSinceInject,
    // while still syncing cross-window notes and detecting post-compaction checkpoints.
    if (processed.duplicateTurn) {
      const syncedDup = config.crossWindowNotes
        ? syncCrossWindowNotes(processed.state, { conversationId, now, maxNotes: 3 })
        : { state: processed.state, notice: '', notes: [] }
      const pinDup = config.pinRehydration
        ? evaluatePinRehydration(syncedDup.state, {
            conversationId,
            isSessionStart: false,
            now,
            tailInfo: tail,
          })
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

    const pinRes = config.pinRehydration
      ? evaluatePinRehydration(synced.state, {
          conversationId,
          isSessionStart: false,
          now,
          tailInfo: tail,
        })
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
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main()
}
