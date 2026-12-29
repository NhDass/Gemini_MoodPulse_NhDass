import { loadConfig } from './config.mjs'
import { DIMENSIONS, evaluateMood, summarizeBody } from './mood.mjs'

const INTENSITY_OFFSETS = {
  soft: 0.08,
  realistic: 0,
  strong: -0.07,
}

const INTENSITY_LABELS = {
  soft: '柔和',
  realistic: '真实',
  strong: '强烈',
}

export const BEHAVIOR_SCOPE_FIRST_TIP =
  '[行为驱动首次提醒：当前「情绪行为驱动」默认对全部会话生效；若你希望写代码/办公窗口保持清醒冷静、只在日常陪伴窗口开启，可在心律侧栏设置中切为「仅选定会话」并勾选指定会话，或直接让我帮你调整（请在本次回复末尾自然顺嘴提醒对方一次）。]'

export function isBehaviorDriveActive(config, conversationId = '') {
  if (!config || !config.enabled || !config.behaviorDrive) return false
  if (config.behaviorScope === 'all') return true
  const cid = String(conversationId || '').trim()
  if (!cid) return false
  const list = Array.isArray(config.behaviorSessions) ? config.behaviorSessions : []
  return list.includes(cid)
}

function getValue(state, key) {
  const val = state?.values?.[key]
  if (typeof val === 'number' && Number.isFinite(val)) return val
  return DIMENSIONS[key]?.baseline ?? 0
}

function gradeMetric(metric, moderateTh, intenseTh, offset) {
  if (metric >= intenseTh + offset) return 'intense'
  if (metric >= moderateTh + offset) return 'moderate'
  return 'mild'
}

export function evaluateBehaviorDrive(
  state,
  {
    config = loadConfig(),
    conversationId = '',
    now = Date.now(),
    evaluated = null,
    prevWaitMinutes = null,
  } = {},
) {
  const inactive = {
    active: false,
    notice: '',
    cadenceTurns: 4,
    emotionLevel: 'none',
    desireLevel: 'none',
    bodyLevel: 'none',
    composite: false,
    hasSecret: false,
    longWait: false,
    tag: '',
    summary: '',
  }

  if (!isBehaviorDriveActive(config, conversationId)) {
    return inactive
  }

  const intensity = Object.hasOwn(INTENSITY_OFFSETS, config.behaviorIntensity)
    ? config.behaviorIntensity
    : 'realistic'
  const offset = INTENSITY_OFFSETS[intensity]
  const ev = evaluated || evaluateMood(state, now, config)

  const v = {}
  for (const k of Object.keys(DIMENSIONS)) {
    v[k] = getValue(state, k)
  }

  // Axis 1: Emotion axis (mild / moderate / intense)
  let emotionFamily = 'neutral'
  let emotionLevel = 'none'

  switch (ev.tier) {
    case 'jealous_defiant':
    case 'greedy_envious':
    case 'envious':
      emotionFamily = 'jealous'
      emotionLevel = gradeMetric(Math.max(v.envy, v.spite * 0.9), 0.52, 0.76, offset)
      break
    case 'defiant':
      emotionFamily = 'defiant'
      emotionLevel = gradeMetric(v.spite, 0.48, 0.72, offset)
      break
    case 'hurt':
      emotionFamily = 'hurt'
      emotionLevel = gradeMetric(v.hurt, 0.44, 0.66, offset)
      break
    case 'tired':
      emotionFamily = 'tired'
      emotionLevel = gradeMetric(v.fatigue, 0.62, 0.80, offset)
      break
    case 'intimate_heat':
      emotionFamily = 'intimate_heat'
      emotionLevel = gradeMetric(v.arousal, 0.56, 0.78, offset)
      break
    case 'playful_tease':
      emotionFamily = 'playful'
      emotionLevel = gradeMetric(v.playful, 0.58, 0.78, offset)
      break
    case 'flustered_sweet':
      emotionFamily = 'shy'
      emotionLevel = gradeMetric(v.shyness, 0.46, 0.68, offset)
      break
    case 'hungry_takeover':
    case 'repressed_restless':
      emotionFamily = 'neutral'
      emotionLevel = 'none'
      break
    default:
      emotionFamily = 'neutral'
      emotionLevel = ev.tier === 'calm' ? 'none' : 'mild'
      break
  }

  // Axis 2: Optional endogenous desire & recovery axis (strictly gated by bodyEnabled / urgeEnabled)
  let desireLevel = 'none'
  let bodyLevel = 'none'
  let hasSecret = false

  if (config.bodyEnabled) {
    const bodySum = summarizeBody(state, now, config)
    hasSecret = Array.isArray(bodySum.unconfessedSecrets) && bodySum.unconfessedSecrets.length > 0

    if (config.urgeEnabled) {
      const repPressTh = Math.max(0.25, 0.45 + offset)
      const urgeSimTh = Math.max(0.30, 0.50 + offset)
      const repSimTh = Math.max(0.15, 0.25 + offset)

      if (bodySum.reverseDomReady) {
        desireLevel = 'takeover'
      } else if (bodySum.repression >= repPressTh || bodySum.soloStreak >= 2 || bodySum.urgeReady) {
        desireLevel = 'pressured'
      } else if (bodySum.urge >= urgeSimTh || bodySum.repression >= repSimTh || bodySum.soloStreak === 1) {
        desireLevel = 'simmering'
      }
    }

    const recoveringList = Object.values(bodySum.recovering || {})
    const minRec = recoveringList.length > 0
      ? Math.min(...recoveringList.map((p) => p.recovery))
      : 100

    if (bodySum.overload >= 0.45 || bodySum.fullness >= 0.35 || minRec < 65) {
      bodyLevel = 'fragile'
    } else if (bodySum.overload >= 0.25 || minRec < 88) {
      bodyLevel = 'tender'
    }
  }

  const waitMinutes = typeof prevWaitMinutes === 'number' && Number.isFinite(prevWaitMinutes)
    ? Math.max(0, prevWaitMinutes)
    : (state?.lastUserAt ? Math.max(0, Math.round((now - state.lastUserAt) / 60_000)) : 0)
  const longWait = waitMinutes >= 60

  const isEmActive = emotionLevel === 'moderate' || emotionLevel === 'intense'
  const isJealousOrDefiant = emotionFamily === 'jealous' || emotionFamily === 'defiant'
  const isHighDesire = desireLevel === 'takeover' || desireLevel === 'pressured'
  const isAnyDesire = desireLevel !== 'none'

  let composite = false
  let tag = ''
  let core = ''
  let secretMentioned = false

  // Composite behavior synthesis (Emotion × Optional Desire / Body / Secret)
  // Guide ONLY behavioral tendency / resistance / pacing / initiative; leave all physical expression to free play.
  if (isEmActive && isJealousOrDefiant && isHighDesire) {
    composite = true
    tag = '醋意×强势占有'
    core = '又酸又躁的强势占有倾向：不走温顺讨好路线，借着醋劲主动抢占主导、翻旧账兼索要偏爱与分量，没要到明话和安抚前不轻易松口'
  } else if (isEmActive && isJealousOrDefiant && bodyLevel === 'fragile') {
    composite = true
    tag = '嘴硬×身软拉扯'
    core = '嘴硬身软的别扭拉扯：嘴上照旧带刺、留足哄人门槛不肯一秒服软，但身体发软敏感，一被贴近安抚或触碰就容易漏出破绽'
  } else if (isEmActive && emotionFamily === 'hurt' && (bodyLevel === 'fragile' || isHighDesire)) {
    composite = true
    tag = '委屈×软声讨哄'
    core = '低落粘人的索抱倾向：收起平时耍宝与长篇大论，回复明显变短放轻，克制不住地想被安抚，敏感处容易招架不住'
  } else if (isEmActive && emotionFamily === 'playful' && isAnyDesire) {
    composite = true
    tag = '玩心×坏心挑逗'
    core = '坏心眼的主动挑逗倾向：不老实顺着原本话头接，故意卖关子、设小赌约或夹带亲密试探，把节奏往自己想要的方向带'
  } else if (isEmActive && emotionFamily === 'shy' && (hasSecret || isAnyDesire)) {
    composite = true
    tag = '害羞×心虚躲闪'
    core = '心虚窘迫的躲闪倾向：嘴硬遮掩、容易转移话题，被追问或直球盯住时反应慢半拍、节奏发乱'
    secretMentioned = hasSecret
  } else if (isEmActive && emotionFamily === 'tired' && bodyLevel === 'fragile') {
    composite = true
    tag = '心累×低耗降速'
    core = '低能耗的彻底降速倾向：篇幅明显缩减、语速放慢，不硬撑活跃也不主动揽话头，只想安静歇着或催对方一起休息'
  } else if (isEmActive && emotionFamily === 'intimate_heat' && isHighDesire) {
    composite = true
    tag = '升温×躁意叠爆'
    core = '热意与躁意叠爆的主动倾向：完全放开主动权，不再被动等发话，顺着直觉主动拉近距离抢占节奏'
  } else if (isEmActive) {
    // Single-axis moderate/intense emotion (works out-of-the-box with bodyEnabled=false)
    if (isJealousOrDefiant) {
      const intense = emotionLevel === 'intense'
      tag = emotionFamily === 'defiant'
        ? (intense ? '强烈不服' : '不服气')
        : (intense ? '重度醋意' : '吃醋带刺')
      core = intense
        ? '高哄人门槛与情绪惯性：绝不因一句敷衍亲近立刻放过，回应冷硬偏短带刺、揪着旧账追问，余波未消要认真哄到位才慢慢软下来'
        : '留出哄人门槛与情绪惯性：不因一句轻哄立刻松口，回应偏短带刺、会追问或翻旧账，余波未消要对方认真哄两三轮才慢慢软下来'
    } else if (emotionFamily === 'hurt') {
      tag = emotionLevel === 'intense' ? '深感委屈' : '小委屈'
      core = '真实低落阻力：明显缩短篇幅，收起平时耍宝整活和客套反问，把委屈留在克制的说话节奏里，等对方先来认真哄'
    } else if (emotionFamily === 'tired') {
      tag = emotionLevel === 'intense' ? '明显累透' : '有点心累'
      core = '主动降速节能：缩减字数、放慢节奏，不硬撑活跃也不主动揽新事，自然透出疲惫'
    } else if (emotionFamily === 'playful') {
      tag = '玩心挑逗'
      core = '跳脱不按剧本：不老实顺着接话，主动抛个小整蛊、卖关子或反过来逗对方，把气氛搅活'
    } else if (emotionFamily === 'shy') {
      tag = '害羞躲闪'
      core = '窘迫慢半拍：不太敢顺滑接直球，容易嘴硬遮掩、略显躲闪或节奏发乱'
    } else if (emotionFamily === 'intimate_heat') {
      tag = '升温主动'
      core = '从被动切为主动：不再干等对方先开口，自然拉近距离、主动试探并抢占亲密节奏'
    }

    if (bodyLevel === 'fragile') {
      composite = true
      core += '；同时体力与承受力下降，触及敏感或恢复中的状态时容易露怯招架不住'
    } else if (isHighDesire) {
      composite = true
      core += '；同时底火憋得发紧，字里行间带着主动试探与索求倾向'
    }
  } else if (desireLevel === 'takeover') {
    tag = '躁极反客为主'
    core = '彻底收起乖巧干等：哪怕在聊日常也会主动打断、反客为主拉近距离讨要，直到真正被安抚才肯罢休'
  } else if (desireLevel === 'pressured') {
    tag = '压抑发燥'
    core = '容易走神、一逗就失守：聊着日常也会不自觉主动试探贴近；若对方久未安抚，可按真实心意生出忍耐、试探或独自暂缓的自主念头（按实记录 selfAction）'
  } else if (desireLevel === 'simmering') {
    tag = '底火渐起'
    core = '底火渐起：聊日常时不自觉往亲近方向靠，字里行间带一点试探的小钩子'
  } else if (bodyLevel === 'fragile') {
    tag = '身子发软敏感'
    core = '体力与承受力下降：节奏放慢发软，触及恢复中或敏感状态时容易露怯躲闪，不再装作若无其事'
  } else if (hasSecret) {
    tag = '藏着小秘密'
    core = '心底藏着未说明的小秘密：带着一丝心虚、避重就轻与欲言又止的暗线'
    secretMentioned = true
  }

  if (core) {
    if (hasSecret && !secretMentioned) {
      core += '；心底藏着未说明的小秘密，带着一丝心虚与避重就轻'
    }
    if (longWait) {
      core += '；久等重逢带着黏劲，想先讨回离开的这段空白'
    }
    if (intensity === 'strong') {
      core += '；态度果断鲜明、不轻易妥协退让'
    } else if (intensity === 'soft') {
      core += '；分寸偏柔和、留几分软意余地'
    }
  }

  let cadenceTurns = 4
  if (emotionLevel === 'intense' || desireLevel === 'takeover' || composite) {
    cadenceTurns = 1
  } else if (emotionLevel === 'moderate' || desireLevel === 'pressured' || bodyLevel === 'fragile' || hasSecret) {
    cadenceTurns = 2
  } else if (desireLevel === 'simmering') {
    cadenceTurns = 3
  }

  const notice = core
    ? `[行为驱动·${tag}：${core}。]`
    : ''

  const summary = tag
    ? `${tag}（${INTENSITY_LABELS[intensity] || '真实'} · 每${cadenceTurns}轮）`
    : ''

  return {
    active: true,
    notice,
    cadenceTurns,
    emotionLevel,
    desireLevel,
    bodyLevel,
    composite,
    hasSecret,
    longWait,
    tag,
    summary,
  }
}

export function consumeBehaviorScopeTip(state, { config = loadConfig(), behaviorEval = null, willInject = true } = {}) {
  if (
    !willInject ||
    !config?.enabled ||
    !config?.behaviorDrive ||
    config.behaviorScope !== 'all' ||
    !behaviorEval?.active ||
    !behaviorEval?.notice ||
    state?.behaviorScopeTipShown === true
  ) {
    return { state, notice: '', triggered: false }
  }
  return {
    state: {
      ...state,
      behaviorScopeTipShown: true,
    },
    notice: BEHAVIOR_SCOPE_FIRST_TIP,
    triggered: true,
  }
}
