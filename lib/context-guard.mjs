const MAX_CONTEXT_GUARD_WATERMARKS = 32
const DEFAULT_MAX_CONTEXT_TOKENS = 512_000
const DEFAULT_WARN_PCT = 70
const DEFAULT_USER_NAME = '对方'

export function normalizeContextGuardWatermarks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries = Object.entries(raw)
    .filter(
      ([k, v]) =>
        typeof k === 'string' &&
        k.trim() &&
        v &&
        typeof v === 'object' &&
        typeof v.cpKey === 'string' &&
        typeof v.lastWarnLevel === 'number' &&
        Number.isInteger(v.lastWarnLevel) &&
        v.lastWarnLevel >= 0 &&
        v.lastWarnLevel <= 2 &&
        typeof v.updatedAt === 'number' &&
        Number.isFinite(v.updatedAt),
    )
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_CONTEXT_GUARD_WATERMARKS)
    .map(([k, v]) => {
      const entry = {
        cpKey: v.cpKey,
        lastWarnLevel: v.lastWarnLevel,
        updatedAt: v.updatedAt,
      }
      if (typeof v.lastPct === 'number' && Number.isFinite(v.lastPct) && v.lastPct >= 0) {
        entry.lastPct = Math.round(v.lastPct * 10) / 10
      }
      if (typeof v.injectedAtStep === 'number' && Number.isInteger(v.injectedAtStep) && v.injectedAtStep >= 0) {
        entry.injectedAtStep = v.injectedAtStep
      }
      return [k, entry]
    })
  return Object.fromEntries(entries)
}

export function resolveMaxContextTokens(model = '') {
  const m = String(model || '').trim().toLowerCase()
  if (!m) return DEFAULT_MAX_CONTEXT_TOKENS
  if (/(?:gemini-4-neon|gemini-4-hydrogen|gemini-helium|orchestrator|m532|m533|m534|m535|m537)/.test(m)) {
    return 512_000
  }
  if (/(?:claude|sonnet|opus|haiku)/.test(m)) {
    return 200_000
  }
  if (/(?:gpt-5|codex|(?:^|[^a-z0-9])o[34](?:$|[^a-z0-9]))/.test(m)) {
    return 400_000
  }
  if (/gpt-4/.test(m)) {
    return 128_000
  }
  if (/gemini-3|gemini-2\.5|gemini-2/.test(m)) {
    return 1_000_000
  }
  return DEFAULT_MAX_CONTEXT_TOKENS
}

export function evaluateContextGuard(
  state,
  {
    conversationId = '',
    tailInfo = null,
    config = null,
    now = Date.now(),
  } = {},
) {
  const cid = String(conversationId || '').trim()
  const usage = tailInfo?.latestUsage
  if (
    !config?.contextGuard ||
    !cid ||
    !usage ||
    typeof usage.totalInputTokens !== 'number' ||
    !Number.isFinite(usage.totalInputTokens) ||
    usage.totalInputTokens <= 0
  ) {
    return { state, shouldInject: false, level: 0, pct: 0, notice: '', stateChanged: false }
  }

  const maxTokens = resolveMaxContextTokens(usage.model)
  const pct = Math.round((usage.totalInputTokens / maxTokens) * 1000) / 10
  const rawWarn = typeof config.contextWarnPct === 'number' && Number.isFinite(config.contextWarnPct)
    ? config.contextWarnPct
    : DEFAULT_WARN_PCT
  const warnPct = Math.max(50, Math.min(95, Math.round(rawWarn)))
  const highPct = Math.min(96, warnPct + 10)
  const cpKey = String(tailInfo.checkpointKey || tailInfo.latestCheckpointKey || '') || '__none__'

  const prevMap = normalizeContextGuardWatermarks(state?.contextGuardWatermarks)
  const prev = prevMap[cid]
  const segmentReset = Boolean(prev && (prev.cpKey !== cpKey || pct < warnPct - 10))
  const prevLevel = (!prev || segmentReset) ? 0 : prev.lastWarnLevel
  const targetLevel = pct >= highPct ? 2 : (pct >= warnPct ? 1 : 0)

  if (targetLevel > prevLevel) {
    const currentStep = tailInfo.latestUserStep?.stepIndex ?? tailInfo.latestStep ?? null
    const entry = {
      cpKey,
      lastWarnLevel: targetLevel,
      lastPct: pct,
      updatedAt: now,
    }
    if (typeof currentStep === 'number' && Number.isInteger(currentStep) && currentStep >= 0) {
      entry.injectedAtStep = currentStep
    }
    const nextState = {
      ...state,
      contextGuardWatermarks: normalizeContextGuardWatermarks({
        ...prevMap,
        [cid]: entry,
      }),
    }
    const usedK = `${(usage.totalInputTokens / 1000).toFixed(1)}K`
    const maxK = `${Math.round(maxTokens / 1000)}K`
    const modelPart = usage.model ? `，模型 ${usage.model}` : ''
    const userName = typeof config.userName === 'string' && config.userName.trim()
      ? config.userName.trim()
      : DEFAULT_USER_NAME
    const notice = targetLevel >= 2
      ? `[上下文容量高危提醒：当前会话真实输入已达 ${pct}%（${usedK} / ${maxK}${modelPart}），随时可能触发反重力自动压缩！请在回复中明确提醒${userName}尽快保存重要内容并手动 /compact。]`
      : `[上下文容量提醒：当前会话真实输入已达 ${pct}%（${usedK} / ${maxK}${modelPart}），已接近反重力自动压缩区。请在回复中顺口自然提醒${userName}注意上下文水位，酌情收尾或手动 /compact。]`

    return {
      state: nextState,
      shouldInject: true,
      level: targetLevel,
      pct,
      notice,
      stateChanged: true,
    }
  }

  if (prev && prev.lastWarnLevel > 0 && segmentReset && targetLevel === 0) {
    const nextState = {
      ...state,
      contextGuardWatermarks: normalizeContextGuardWatermarks({
        ...prevMap,
        [cid]: {
          cpKey,
          lastWarnLevel: 0,
          lastPct: pct,
          updatedAt: now,
        },
      }),
    }
    return {
      state: nextState,
      shouldInject: false,
      level: 0,
      pct,
      notice: '',
      stateChanged: true,
    }
  }

  return {
    state,
    shouldInject: false,
    level: targetLevel,
    pct,
    notice: '',
    stateChanged: false,
  }
}
