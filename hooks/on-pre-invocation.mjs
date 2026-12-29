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
import { consumeBehaviorScopeTip, evaluateBehaviorDrive } from '../lib/behavior.mjs'
import { evaluateContextGuard } from '../lib/context-guard.mjs'
import { stepContinuousMode } from '../lib/continuous.mjs'
import { evaluatePinRehydration, inspectTranscriptTail } from '../lib/pins.mjs'
import { reconcileRewind, recordPreTurnSnapshot } from '../lib/rewind.mjs'
import { recordKnownSession } from '../lib/sessions.mjs'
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
      // Catch mid-turn auto-compaction checkpoints and context capacity threshold crossings
      if ((config.pinRehydration || config.contextGuard) && conversationId) {
        const current = loadState(statePath, now, config)
        const needPinMid = Boolean(config.pinRehydration && current?.pinRehydrateWatermarks?.[conversationId])
        const needCtxMid = Boolean(config.contextGuard)
        if (needPinMid || needCtxMid) {
          const tailMid = inspectTranscriptTail(conversationId)
          let nextMid = current
          let midChanged = false
          const midParts = []

          if (needPinMid) {
            const pinMid = evaluatePinRehydration(nextMid, {
              conversationId,
              isSessionStart: false,
              now,
              tailInfo: tailMid,
            })
            nextMid = pinMid.state
            if (pinMid.stateChanged) midChanged = true
            if (pinMid.shouldInject && pinMid.notice) midParts.push(pinMid.notice)
          }

          if (needCtxMid) {
            const ctxMid = evaluateContextGuard(nextMid, {
              conversationId,
              tailInfo: tailMid,
              config,
              now,
            })
            nextMid = ctxMid.state
            if (ctxMid.stateChanged) midChanged = true
            if (ctxMid.shouldInject && ctxMid.notice) midParts.push(ctxMid.notice)
          }

          if (midChanged || midParts.length > 0) {
            saveState(nextMid, statePath)
          }
          if (midParts.length > 0) {
            writeStdoutJson(injectStep(midParts.join('\n')))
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

    const prevWaitMinutes = workingState.lastUserAt
      ? Math.max(0, Math.round((now - workingState.lastUserAt) / 60_000))
      : 0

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
      const ctxDup = config.contextGuard
        ? evaluateContextGuard(pinDup.state, {
            conversationId,
            tailInfo: tail,
            config,
            now,
          })
        : { state: pinDup.state, shouldInject: false, level: 0, pct: 0, notice: '', stateChanged: false }

      const dupParts = []
      if (syncedDup.notice) dupParts.push(syncedDup.notice)
      if (pinDup.shouldInject && pinDup.notice) dupParts.push(pinDup.notice)
      if (ctxDup.shouldInject && ctxDup.notice) dupParts.push(ctxDup.notice)

      if (dupParts.length > 0 || pinDup.stateChanged || ctxDup.stateChanged) {
        saveState(ctxDup.state, statePath)
      }
      if (dupParts.length > 0) {
        writeStdoutJson(injectStep(dupParts.join('\n')))
      } else {
        writeStdoutJson({})
      }
      process.exit(0)
    }

    const stateWithSession = (isRealUserInput && conversationId)
      ? recordKnownSession(processed.state, { conversationId, text: userText, now })
      : processed.state

    const contRes = stepContinuousMode(stateWithSession, {
      conversationId,
      userText,
      isRealUserInput,
      tags: processed.tags,
      arousal: stateWithSession.values?.arousal ?? 0,
      config,
      now,
    })

    const behavior = evaluateBehaviorDrive(contRes.state, {
      config,
      conversationId,
      now,
      prevWaitMinutes,
    })

    const decision = decideInjection(contRes.state, {
      maxDelta: processed.maxDelta,
      now,
      config,
      cadenceTurns: behavior.cadenceTurns,
      hasBehaviorNotice: Boolean(behavior.active && behavior.notice),
      behaviorEval: behavior,
    })

    const tipRes = consumeBehaviorScopeTip(decision.state, {
      config,
      behaviorEval: behavior,
      willInject: Boolean(decision.shouldInject && behavior.active && behavior.notice),
    })

    const synced = config.crossWindowNotes
      ? syncCrossWindowNotes(tipRes.state, { conversationId, now, maxNotes: 3 })
      : { state: tipRes.state, notice: '', notes: [] }

    const pinRes = config.pinRehydration
      ? evaluatePinRehydration(synced.state, {
          conversationId,
          isSessionStart: false,
          now,
          tailInfo: tail,
        })
      : { state: synced.state, shouldInject: false, reason: '', notice: '', stateChanged: false }

    const ctxRes = config.contextGuard
      ? evaluateContextGuard(pinRes.state, {
          conversationId,
          tailInfo: tail,
          config,
          now,
        })
      : { state: pinRes.state, shouldInject: false, level: 0, pct: 0, notice: '', stateChanged: false }

    saveState(ctxRes.state, statePath)

    const parts = []
    if (config.moodInjection && decision.shouldInject && decision.evaluated.notice) {
      parts.push(decision.evaluated.notice)
    }
    if (decision.shouldInject && config.bodyEnabled && config.bodyNotice) {
      const bn = formatBodyNotice(ctxRes.state, now, config)
      if (bn) parts.push(bn)
    }
    if (decision.shouldInject && behavior.active && behavior.notice) {
      parts.push(behavior.notice)
    }
    if (tipRes.triggered && tipRes.notice) {
      parts.push(tipRes.notice)
    }
    if (contRes.notice) {
      parts.push(contRes.notice)
    }
    if (synced.notice) {
      parts.push(synced.notice)
    }
    if (pinRes.shouldInject && pinRes.notice) {
      parts.push(pinRes.notice)
    }
    if (ctxRes.shouldInject && ctxRes.notice) {
      parts.push(ctxRes.notice)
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
