import { loadConfig } from './config.mjs'

export const MAX_CONTINUOUS_SESSIONS = 16
export const MIN_INTERVAL_SEC = 30
export const MAX_INTERVAL_SEC = 1800
export const IMMERSIVE_TRIGGER_STREAK = 3
export const IMMERSIVE_RETRIGGER_COOLDOWN_MS = 15 * 60_000
export const IMMERSIVE_MIN_AROUSAL = 0.42
const MAX_TOPIC_LEN = 48

function clampInt(val, min, max, fallback) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  return Math.max(min, Math.min(max, Math.round(val)))
}

export function normalizeContinuousSessions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries = Object.entries(raw)
    .filter(([k, v]) => typeof k === 'string' && k.trim() && v && typeof v === 'object')
    .map(([k, v]) => {
      const id = k.trim()
      const entry = {
        active: Boolean(v.active),
        immersive: Boolean(v.immersive),
        intimateStreak: clampInt(v.intimateStreak, 0, 100, 0),
        lastStoppedAt: typeof v.lastStoppedAt === 'number' && Number.isFinite(v.lastStoppedAt) && v.lastStoppedAt >= 0 ? v.lastStoppedAt : 0,
        intervalSec: clampInt(v.intervalSec, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC, 120),
        roundCount: clampInt(v.roundCount, 0, 10_000, 0),
        idleRounds: clampInt(v.idleRounds, 0, 10_000, 0),
        maxIdleRounds: clampInt(v.maxIdleRounds, 2, 30, 6),
        maxTotalRounds: clampInt(v.maxTotalRounds, 3, 100, 20),
        startedAt: typeof v.startedAt === 'number' && Number.isFinite(v.startedAt) && v.startedAt >= 0 ? v.startedAt : 0,
        lastTickAt: typeof v.lastTickAt === 'number' && Number.isFinite(v.lastTickAt) && v.lastTickAt >= 0 ? v.lastTickAt : 0,
        topic: typeof v.topic === 'string' ? v.topic.replace(/\s+/g, ' ').trim().slice(0, MAX_TOPIC_LEN) : '',
      }
      return [id, entry]
    })
    .sort((a, b) => {
      if (a[1].active !== b[1].active) return a[1].active ? -1 : 1
      return b[1].lastTickAt - a[1].lastTickAt
    })
    .slice(0, MAX_CONTINUOUS_SESSIONS)
  return Object.fromEntries(entries)
}

const CN_DIGITS = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

function parseCnOrArabicNumber(token) {
  const s = String(token || '').trim()
  if (!s) return NaN
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s)
  if (s === '半') return 0.5
  let total = 0
  let current = 0
  let seen = false
  for (const ch of s) {
    if (Object.hasOwn(CN_DIGITS, ch)) {
      current = CN_DIGITS[ch]
      seen = true
    } else if (ch === '十') {
      total += (seen ? current : 1) * 10
      current = 0
      seen = true
    } else if (ch === '百') {
      total += (seen ? current : 1) * 100
      current = 0
      seen = true
    } else {
      return NaN
    }
  }
  return seen ? total + current : NaN
}

export function parseIntervalSec(text) {
  const s = String(text || '').trim()
  if (!s) return null

  const minHalf = s.match(/([一二两三四五六七八九十\d]+)\s*分(?:钟)?\s*半/)
  if (minHalf) {
    const n = parseCnOrArabicNumber(minHalf[1])
    if (Number.isFinite(n) && n >= 0) {
      return clampInt((n + 0.5) * 60, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC, 120)
    }
  }

  if (/半\s*个?\s*分(?:钟)?/.test(s)) {
    return 30
  }

  const minMatch = s.match(/([一二两三四五六七八九十百\d]+(?:\.\d+)?)\s*(?:分钟|分(?![开手析享别类])|min(?:s|utes?)?(?![a-z])|m(?![a-z]))/i)
  if (minMatch) {
    const n = parseCnOrArabicNumber(minMatch[1])
    if (Number.isFinite(n) && n > 0) {
      return clampInt(n * 60, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC, 120)
    }
  }

  const secMatch = s.match(/([一二两三四五六七八九十百\d]+(?:\.\d+)?)\s*(?:秒钟|秒|sec(?:s|onds?)?(?![a-z])|s(?![a-z]))/i)
  if (secMatch) {
    const n = parseCnOrArabicNumber(secMatch[1])
    if (Number.isFinite(n) && n > 0) {
      return clampInt(n, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC, 120)
    }
  }

  return null
}

const EXPLICIT_STOP_RE =
  /(停止持续模式|关闭持续模式|关掉持续模式|取消持续模式|退出持续模式|结束持续模式|别续了|不用续了|不用再续|别再挂闹钟|不要再挂闹钟|取消闹钟|停止自动续接|关闭自动续接|先停下吧|好了停|停吧先休息|晚安睡了)/

const EXPLICIT_START_PATTERNS = [
  /(开启持续|打开持续|启动持续|进入持续|来个持续模式|开个持续模式|挂个短闹钟|挂短闹钟)/,
  /(?<![别不没]|不要|不用)(挂上吧|帮我挂上|挂持续模式|开启沉浸模式|开沉浸模式)/,
  /(自己接着来|自己继续别停|别停继续|继续别停|挂着陪我|陪我挂一会儿|隔一会儿再说|你自己继续动|自己继续动)/,
  /(每隔\s*[一二两三四五六七八九十百半\d]+\s*(?:秒钟|秒|分钟|分))/,
  /(每\s*[一二两三四五六七八九十百半\d]+\s*(?:秒钟|秒|分钟|分)[^。！？!\n]{0,12}(?:说|来|续|叫|聊|讲|哄|动|陪))/,
  /(我闭眼听[^。！？!\n]{0,12}(?:不打字|讲|哄|说|陪))/,
  /(解放双手[^。！？!\n]{0,12}(?:讲|陪|续|说|哄))/,
]

export const META_DISCUSSION_RE = /(?:插件|功能|做成|作为|同步给|开源|是不是|怎么看|怎么确定|是什么|有用|有必要|好不好|为什么|应该)/
const HARD_ACTION_START_RE = /(开启持续|打开持续|启动持续|进入持续|来个持续模式|开个持续模式)/

export function detectContinuousIntent(text, { isActive = false } = {}) {
  const s = String(text || '').trim()
  if (!s) return { action: 'none', intervalSec: null, matched: '' }

  // Priority 1: Explicit stop phrases
  const stopHit = s.match(EXPLICIT_STOP_RE)
  if (stopHit) {
    return { action: 'stop', intervalSec: null, matched: stopHit[1] }
  }

  // Priority 2: Short stop words ONLY when continuous mode is already active
  // Guard against "别停" / "不要停" / "不停" so they never accidentally stop
  if (isActive && !/别停|不要停|不停/.test(s)) {
    const stripped = s.replace(/[。！!？?～~，,、\s]+/g, '')
    if (
      stripped.length > 0 &&
      stripped.length <= 8 &&
      /^(?:停|停下|停吧|停一下|先停|好了|好啦|够了|够啦|晚安|晚安啦|睡了|我睡了|先睡了|不继续了|别继续了)$/.test(stripped)
    ) {
      return { action: 'stop', intervalSec: null, matched: stripped }
    }
    if (
      s.length <= 14 &&
      /(?:^|[，,\s])(停下|停吧|好了|够了|晚安|睡了)(?:$|[。！!～~，,\s])/.test(s)
    ) {
      const m = s.match(/(?:^|[，,\s])(停下|停吧|好了|够了|晚安|睡了)(?:$|[。！!～~，,\s])/)
      return { action: 'stop', intervalSec: null, matched: m ? m[1] : s }
    }
  }

  // Priority 3: Guard against meta-discussions / questions about the feature itself
  const isMetaDiscussion = META_DISCUSSION_RE.test(s) && !HARD_ACTION_START_RE.test(s)
  if (isMetaDiscussion) {
    return { action: 'none', intervalSec: null, matched: '' }
  }

  const intervalSec = parseIntervalSec(s)
  for (const re of EXPLICIT_START_PATTERNS) {
    const m = s.match(re)
    if (m) {
      return {
        action: isActive ? 'update' : 'start',
        intervalSec,
        matched: m[1],
      }
    }
  }

  // Bare "持续模式" / "自动续接" command (short imperative or accompanied by an explicit interval, never a question or negation)
  if (
    /(持续模式|自动续接)/.test(s) &&
    !/[？?]/.test(s) &&
    !/(?:不要|不用|别|不开|不挂|没开|暂不|先不).{0,4}(?:持续模式|自动续接)/.test(s) &&
    (s.length <= 16 || intervalSec !== null)
  ) {
    const m = s.match(/(持续模式|自动续接)/)
    return {
      action: isActive ? 'update' : 'start',
      intervalSec,
      matched: m ? m[1] : '持续模式',
    }
  }

  if (
    isActive &&
    intervalSec !== null &&
    /(?:改|换|调|变|拉长|缩短|设).{0,8}(?:间隔|时间|频率|成|为|到)/.test(s)
  ) {
    return {
      action: 'update',
      intervalSec,
      matched: 'interval_update',
    }
  }

  return { action: 'none', intervalSec: null, matched: '' }
}

export function isContinuousWakeupText(text) {
  const s = String(text || '').trim()
  if (!s) return false
  return /\[持续模式(?:自动)?续接\]|持续模式(?:自动)?续接/.test(s)
}

export function stepContinuousMode(
  state,
  {
    conversationId = '',
    userText = '',
    isRealUserInput = false,
    tags = [],
    arousal = 0,
    config = loadConfig(),
    now = Date.now(),
  } = {},
) {
  const cid = String(conversationId || '').trim()
  if (!config?.enabled || !config?.continuousEnabled || !cid) {
    return { state, notice: '', changed: false, active: false, event: 'none' }
  }

  const curMap = normalizeContinuousSessions(state?.continuousSessions)
  const cur = curMap[cid] || null
  const userName = typeof config?.userName === 'string' && config.userName.trim() ? config.userName.trim() : '对方'
  const saveEntry = (entry) => ({
    ...state,
    continuousSessions: normalizeContinuousSessions({
      ...curMap,
      [cid]: entry,
    }),
  })

  // Branch A: Scheduled wakeup tick for active continuous session
  if (isContinuousWakeupText(userText) && cur?.active) {
    const roundCount = (cur.roundCount || 0) + 1
    const idleRounds = (cur.idleRounds || 0) + 1
    const maxIdle = cur.maxIdleRounds || config.continuousMaxIdleRounds || 6
    const maxTotal = cur.maxTotalRounds || config.continuousMaxTotalRounds || 20

    if (idleRounds >= maxIdle || roundCount >= maxTotal) {
      const nextEntry = {
        ...cur,
        active: false,
        immersive: false,
        intimateStreak: 0,
        lastStoppedAt: now,
        roundCount,
        idleRounds,
        lastTickAt: now,
      }
      const notice = idleRounds >= maxIdle
        ? `[持续模式自动收尾：已连续 ${idleRounds} 轮无回应（总第 ${roundCount} 轮），请轻声安顿、自然温柔收尾，本轮不要再调用 schedule。]`
        : `[持续模式自动收尾：已达总轮次上限（总第 ${roundCount}/${maxTotal} 轮），请轻声安顿、自然温柔收尾，本轮不要再调用 schedule。]`
      return {
        state: saveEntry(nextEntry),
        notice,
        changed: true,
        active: false,
        event: 'auto_stop',
      }
    }

    const nextEntry = {
      ...cur,
      active: true,
      roundCount,
      idleRounds,
      lastTickAt: now,
    }
    const notice = cur.immersive
      ? `[沉浸模式进行中（第 ${roundCount}/${maxTotal} 轮｜无回应 ${idleRounds}/${maxIdle}｜间隔 ${cur.intervalSec}s）：沉浸模式静默接管，无需再出声询问是否开启持续模式；自然无缝续接当前陪伴/互动，回复末尾请务必调用 schedule(DurationSeconds=${cur.intervalSec}, TimerCondition="any", Prompt="[持续模式续接] ...") 续挂下一轮。]`
      : `[持续模式进行中（第 ${roundCount}/${maxTotal} 轮｜无回应 ${idleRounds}/${maxIdle}｜间隔 ${cur.intervalSec}s）：自然无缝续接当前陪伴/互动，回复末尾请务必调用 schedule(DurationSeconds=${cur.intervalSec}, TimerCondition="any", Prompt="[持续模式续接] ...") 续挂下一轮。]`
    return {
      state: saveEntry(nextEntry),
      notice,
      changed: true,
      active: true,
      event: 'wakeup',
    }
  }

  // Branch B: Real user message
  if (isRealUserInput) {
    const intent = detectContinuousIntent(userText, { isActive: Boolean(cur?.active) })

    if (intent.action === 'stop') {
      if (cur?.active) {
        const nextEntry = {
          ...cur,
          active: false,
          immersive: false,
          intimateStreak: 0,
          lastStoppedAt: now,
          lastTickAt: now,
        }
        return {
          state: saveEntry(nextEntry),
          notice: '[持续模式已停止：请温柔收尾并回应，不要再调用 schedule。]',
          changed: true,
          active: false,
          event: 'stop',
        }
      }
      if (cur && cur.intimateStreak > 0) {
        const nextEntry = {
          ...cur,
          active: false,
          immersive: false,
          intimateStreak: 0,
          lastStoppedAt: now,
          lastTickAt: now,
        }
        return {
          state: saveEntry(nextEntry),
          notice: '',
          changed: true,
          active: false,
          event: 'none',
        }
      }
      return { state, notice: '', changed: false, active: false, event: 'none' }
    }

    if (intent.action === 'start' || (cur?.active && intent.action === 'update')) {
      const isUpdate = Boolean(cur?.active)
      const intervalSec = clampInt(
        intent.intervalSec ?? (isUpdate ? cur.intervalSec : config.continuousDefaultIntervalSec),
        MIN_INTERVAL_SEC,
        MAX_INTERVAL_SEC,
        config.continuousDefaultIntervalSec || 120,
      )
      const maxIdle = isUpdate
        ? (cur.maxIdleRounds || config.continuousMaxIdleRounds || 6)
        : (config.continuousMaxIdleRounds || 6)
      const maxTotal = isUpdate
        ? (cur.maxTotalRounds || config.continuousMaxTotalRounds || 20)
        : (config.continuousMaxTotalRounds || 20)
      const roundCount = isUpdate ? Math.max(1, cur.roundCount || 1) : 1
      const cleanTopic = String(userText || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TOPIC_LEN)
      const nextEntry = {
        active: true,
        immersive: isUpdate ? Boolean(cur?.immersive) : false,
        intimateStreak: 0,
        lastStoppedAt: cur?.lastStoppedAt || 0,
        intervalSec,
        roundCount,
        idleRounds: 0,
        maxIdleRounds: maxIdle,
        maxTotalRounds: maxTotal,
        startedAt: isUpdate ? (cur.startedAt || now) : now,
        lastTickAt: now,
        topic: cleanTopic || cur?.topic || '',
      }
      const notice = `[持续模式已启动（第 ${roundCount}/${maxTotal} 轮｜间隔 ${intervalSec}s｜安全阀 ${maxIdle} 轮无回应自动停）：正常回应并推进当前互动，回复末尾请务必调用 schedule(DurationSeconds=${intervalSec}, TimerCondition="any", Prompt="[持续模式续接] 简述当前延续画面") 挂上下一轮续接闹钟。]`
      return {
        state: saveEntry(nextEntry),
        notice,
        changed: true,
        active: true,
        event: isUpdate ? 'update' : 'start',
      }
    }

    if (cur?.active) {
      const maxTotal = cur.maxTotalRounds || config.continuousMaxTotalRounds || 20
      const roundCount = (cur.roundCount || 0) + 1
      if (roundCount >= maxTotal) {
        const nextEntry = {
          ...cur,
          active: false,
          immersive: false,
          intimateStreak: 0,
          lastStoppedAt: now,
          roundCount,
          idleRounds: 0,
          lastTickAt: now,
        }
        return {
          state: saveEntry(nextEntry),
          notice: `[持续模式自动收尾：已达总轮次上限（总第 ${roundCount}/${maxTotal} 轮），请轻声安顿、自然温柔收尾，本轮不要再调用 schedule。]`,
          changed: true,
          active: false,
          event: 'auto_stop',
        }
      }
      const nextEntry = {
        ...cur,
        active: true,
        roundCount,
        idleRounds: 0,
        lastTickAt: now,
      }
      const notice = cur.immersive
        ? `[沉浸模式进行中（第 ${roundCount}/${maxTotal} 轮｜间隔 ${cur.intervalSec}s）：沉浸模式静默接管，无需再出声询问是否开启持续模式；${userName}刚插话顶掉了上一轮等待闹钟，自然回应后请务必在回复末尾重新调用 schedule(DurationSeconds=${cur.intervalSec}, TimerCondition="any", Prompt="[持续模式续接] ...") 保持连续不断链。]`
        : `[持续模式进行中（第 ${roundCount}/${maxTotal} 轮｜间隔 ${cur.intervalSec}s）：${userName}刚插话顶掉了上一轮等待闹钟，自然回应后请务必在回复末尾重新调用 schedule(DurationSeconds=${cur.intervalSec}, TimerCondition="any", Prompt="[持续模式续接] ...") 保持连续不断链。]`
      return {
        state: saveEntry(nextEntry),
        notice,
        changed: true,
        active: true,
        event: 'interject',
      }
    }

    // Branch B-4: Inactive session + no explicit start/stop -> optional Immersive Mode auto-trigger
    if (config.continuousImmersive === true) {
      const effArousal = typeof arousal === 'number' && Number.isFinite(arousal) ? arousal : 0
      const isHotIntimate = (Array.isArray(tags) && tags.includes('intimate')) || effArousal >= IMMERSIVE_MIN_AROUSAL
      const prevStreak = cur?.intimateStreak || 0
      const nextStreak = isHotIntimate ? Math.min(100, prevStreak + 1) : 0
      const cooldownOk = !(cur?.lastStoppedAt > 0 && now - cur.lastStoppedAt < IMMERSIVE_RETRIGGER_COOLDOWN_MS)

      if (nextStreak >= IMMERSIVE_TRIGGER_STREAK && cooldownOk) {
        const intervalSec = clampInt(
          config.continuousDefaultIntervalSec,
          MIN_INTERVAL_SEC,
          MAX_INTERVAL_SEC,
          120,
        )
        const maxIdle = clampInt(config.continuousMaxIdleRounds, 2, 30, 6)
        const maxTotal = clampInt(config.continuousMaxTotalRounds, 3, 100, 20)
        const cleanTopic = String(userText || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TOPIC_LEN)
        const nextEntry = {
          active: true,
          immersive: true,
          intimateStreak: 0,
          lastStoppedAt: cur?.lastStoppedAt || 0,
          intervalSec,
          roundCount: 1,
          idleRounds: 0,
          maxIdleRounds: maxIdle,
          maxTotalRounds: maxTotal,
          startedAt: now,
          lastTickAt: now,
          topic: cleanTopic || cur?.topic || '',
        }
        const notice = `[沉浸模式已自动开启（第 1/${maxTotal} 轮｜间隔 ${intervalSec}s｜安全阀 ${maxIdle} 轮无回应自动停）：检测到亲密持续升温，沉浸模式静默接管，无需再出声询问是否开启持续模式；回复末尾请调用 schedule(DurationSeconds=${intervalSec}, TimerCondition="any", Prompt="[持续模式续接] 简述当前延续画面") 挂上静默续接闹钟——${userName}继续打字会自动取消零打扰，腾不开手超过 ${intervalSec}s 未回则无缝续接。]`
        return {
          state: saveEntry(nextEntry),
          notice,
          changed: true,
          active: true,
          event: 'immersive_start',
        }
      }

      if (nextStreak !== prevStreak) {
        const nextEntry = {
          active: false,
          immersive: false,
          intimateStreak: nextStreak,
          lastStoppedAt: cur?.lastStoppedAt || 0,
          intervalSec: cur?.intervalSec || config.continuousDefaultIntervalSec || 120,
          roundCount: cur?.roundCount || 0,
          idleRounds: cur?.idleRounds || 0,
          maxIdleRounds: cur?.maxIdleRounds || config.continuousMaxIdleRounds || 6,
          maxTotalRounds: cur?.maxTotalRounds || config.continuousMaxTotalRounds || 20,
          startedAt: cur?.startedAt || 0,
          lastTickAt: now,
          topic: cur?.topic || '',
        }
        return {
          state: saveEntry(nextEntry),
          notice: '',
          changed: true,
          active: false,
          event: 'none',
        }
      }
    }
  }

  return {
    state,
    notice: '',
    changed: false,
    active: Boolean(cur?.active),
    event: 'none',
  }
}

export function setContinuousSession(
  state,
  {
    conversationId = '',
    action = 'start',
    intervalSec,
    maxIdleRounds,
    maxTotalRounds,
    topic,
    config = loadConfig(),
    now = Date.now(),
  } = {},
) {
  const cid = String(conversationId || '').trim()
  if (!cid) throw new Error('Missing conversationId for continuous session')
  if (!['start', 'stop', 'update'].includes(action)) {
    throw new Error(`Invalid continuous action: ${action}`)
  }

  const curMap = normalizeContinuousSessions(state?.continuousSessions)
  const cur = curMap[cid] || null

  if (action === 'stop') {
    const nextEntry = {
      active: false,
      immersive: false,
      intimateStreak: 0,
      lastStoppedAt: now,
      intervalSec: cur?.intervalSec || config.continuousDefaultIntervalSec || 120,
      roundCount: cur?.roundCount || 0,
      idleRounds: cur?.idleRounds || 0,
      maxIdleRounds: cur?.maxIdleRounds || config.continuousMaxIdleRounds || 6,
      maxTotalRounds: cur?.maxTotalRounds || config.continuousMaxTotalRounds || 20,
      startedAt: cur?.startedAt || 0,
      lastTickAt: now,
      topic: cur?.topic || '',
    }
    return {
      state: {
        ...state,
        continuousSessions: normalizeContinuousSessions({
          ...curMap,
          [cid]: nextEntry,
        }),
      },
      session: nextEntry,
    }
  }

  const keepRunning = action === 'update' && Boolean(cur?.active)
  const effInterval = clampInt(
    intervalSec ?? cur?.intervalSec ?? config.continuousDefaultIntervalSec,
    MIN_INTERVAL_SEC,
    MAX_INTERVAL_SEC,
    config.continuousDefaultIntervalSec || 120,
  )
  const effMaxIdle = clampInt(
    maxIdleRounds ?? cur?.maxIdleRounds ?? config.continuousMaxIdleRounds,
    2,
    30,
    config.continuousMaxIdleRounds || 6,
  )
  const effMaxTotal = clampInt(
    maxTotalRounds ?? cur?.maxTotalRounds ?? config.continuousMaxTotalRounds,
    3,
    100,
    config.continuousMaxTotalRounds || 20,
  )
  const effTopic = typeof topic === 'string' && topic.trim()
    ? topic.replace(/\s+/g, ' ').trim().slice(0, MAX_TOPIC_LEN)
    : (cur?.topic || '')

  const nextEntry = {
    active: true,
    immersive: keepRunning ? Boolean(cur?.immersive) : false,
    intimateStreak: 0,
    lastStoppedAt: cur?.lastStoppedAt || 0,
    intervalSec: effInterval,
    roundCount: keepRunning ? Math.max(1, cur.roundCount || 1) : 1,
    idleRounds: 0,
    maxIdleRounds: effMaxIdle,
    maxTotalRounds: effMaxTotal,
    startedAt: keepRunning ? (cur.startedAt || now) : now,
    lastTickAt: now,
    topic: effTopic,
  }
  return {
    state: {
      ...state,
      continuousSessions: normalizeContinuousSessions({
        ...curMap,
        [cid]: nextEntry,
      }),
    },
    session: nextEntry,
  }
}
