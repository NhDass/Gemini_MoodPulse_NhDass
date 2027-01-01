# Changelog

All notable changes to **心律 (MoodPulse)** are documented in this file.

## [1.4.2] - 2026-12-29

### Fixed
- **彻底修复行为驱动会话列表残留已归档/已删除/历史子智能体幽灵会话且无法移除的问题**：
  - `lib/sessions.mjs`：`mergeSessionsList` 不再将内部撤回防重缓存 `state.lastTurnDigests` 作为会话发现源（仅在已收录的会话上复用其时间戳）；
  - `lib/sessions.mjs`：新增导出 `fetchLiveAntigravitySessionsResult`（保留 `fetchLiveAntigravitySessions` 向后兼容），支持 `pageSize: 100` 与 `nextPageToken` 分页拉取，显式过滤已归档（`annotations.archived === true`）与子智能体（`metadata.parentConversationId`）会话，并支持解析 `state.updateTime`；
  - `lib/sessions.mjs` & `bin/server.mjs`：当实时列表完整拉取成功（`liveAuthoritative: true`）时，自动过滤掉已不在实时活跃列表中的 `knownSessions` 与未勾选备注，仅保留仍被用户勾选（或当前会话）的条目并标记 `stale: true`；
  - `bin/server.mjs`：`app_session_action(action="remove")` 同步清理 `state.knownSessions`、`state.lastTurnDigests` 及非活跃的 `state.continuousSessions` 条目并持久化，彻底杜绝移除后死灰复燃；
  - `ui/settings.html`：为所有非当前会话及 `manual`/`alias`/`enabled`/`stale` 行显示可点击的 `×` 移除按钮（`title="从列表移除该会话"`），并为 `stale: true` 条目展示低调的 `已归档/已删除` 标签提示。

---

## [1.4.1] - 2026-12-29

### Added
- **持续陪伴模式嵌套子开关「沉浸模式（`continuousImmersive`，默认 `false`）」**：
  - `lib/config.mjs`、`config.json`、`mood_settings` 与 `app_save_config` 新增 `continuousImmersive`（默认关闭防消耗限额；严格受父开关 `continuousEnabled` 门控）；
  - `lib/continuous.mjs` 新增常量 `IMMERSIVE_TRIGGER_STREAK = 3`、`IMMERSIVE_RETRIGGER_COOLDOWN_MS = 15 * 60_000`、`IMMERSIVE_MIN_AROUSAL = 0.42`，向后兼容扩展会话字段 `immersive`、`intimateStreak`、`lastStoppedAt`；
  - 开启沉浸模式后，同一会话连续 3 轮亲密升温（`intimate` 标签或 `arousal >= 0.42`，普通闲聊自动清零）即静默自动开启续接闹钟（`event: 'immersive_start'`，对方继续打字自动取消零打扰，腾不开手则无缝续接）；喊停、安全阀收尾或手动停止均记录 `lastStoppedAt` 并进入 15 分钟冷静期，绝不反复拉起；
  - **开启沉浸模式时默认关闭主动口头追问**：在 `rules/mood-pulse-guide.md` 第 5 节与沉浸模式钩子注入提示中同步明确双保险——未开启时可温和提议是否开启持续模式，已开启时静默接管、不再出声反复追问打断氛围；
  - `detectContinuousIntent` 新增自然口语确认短语（`挂上吧`、`帮我挂上`、`挂持续模式`、`开沉浸模式`、`开启沉浸模式`），保持 `META_DISCUSSION_RE` 防讨论误触并增强否定句守卫（如「不要挂持续模式」「别开沉浸模式」绝不误触）；
  - 侧栏 Tab 4「⏱️ 持续陪伴模式（自动续接）」卡片新增虚线嵌套子开关行（父开关关闭时自动禁用淡化），Tab 1 运行中徽标与 Tab 4 运行中列表自动区分显示 `⏱ 沉浸模式` 与 `⏱ 持续模式`。

---

## [1.4.0] - 2026-12-29

### Added
- **情绪 × 可选内生欲望/恢复·双轴复合行为驱动（`lib/behavior.mjs`）**：
  - 新增 `behaviorDrive`（默认 `true`）、`behaviorIntensity`（`soft` / `realistic` / `strong`，默认 `realistic`）、`behaviorScope`（默认 `all` 开箱即用，支持切为 `selected`）、`behaviorSessions` 与 `sessionAliases` 配置；
  - 情绪轴（轻/中/重分级）与可选内生欲望/恢复轴（严格受 `bodyEnabled` / `urgeEnabled` 隐私门控）独立并行评估，默认保持 100% 清爽纯情绪行为驱动，开启进阶开关后自动解锁 7 组双轴复合张力与纯内生节律触发，动态调节 `decideInjection` 补注频次（1–4 轮）；
  - 新增一次性首次启用分窗提醒（`state.behaviorScopeTipShown`）：当默认全会话模式首次触发非空 `[行为驱动·...]` 时仅附带提醒 1 次，引导用户按需在侧栏切为「仅选定会话」实现工作冷静与陪伴有脾气分窗。
- **正向防通胀 & 负面情绪哄人惯性（`lib/mood.mjs`）**：
  - `warmth`/`attachment`/`contentment`/`longing` 在 `>= 0.75` 时 5 折、`>= 0.88` 时 2.5 折边际递减；普通闲聊在 `warmth >= 0.65` 时不再叠加暖意；
  - `envy`/`spite`/`hurt >= 0.50` 时启用自动关键词哄人门槛（单轮自动消解上限 `-0.12`，`affection` 温和安抚 `-0.08`，不影响手动 `mood_pulse`）。
- **持续陪伴模式（`lib/continuous.mjs`）**：
  - 新增 `continuousEnabled`（默认 `true`）、`continuousDefaultIntervalSec`（`120`）、`continuousMaxIdleRounds`（`6`）、`continuousMaxTotalRounds`（`20`）；
  - 支持自然口语自动拉起、中英文间隔解析（`30..1800s`）、讨论/提问句防误触守卫（`META_DISCUSSION_RE`）、`[持续模式续接]` 唤醒识别、用户中途插话防断链重挂提醒、以及连续无回应/总轮次安全阀自动温柔收尾，跨会话严格隔离。
- **会话发现管理、MCP 快捷参数与侧栏 UI 升级（`lib/sessions.mjs`、`bin/server.mjs`、`ui/settings.html`）**：
  - 新增本地 `knownSessions` 记录与异步 `ListConversations` 真实标题补齐（1200ms 超时静默降级）；
  - `mood_settings` 支持直接传入行为驱动与持续模式快捷参数（支持 `"current"` 指向当前活跃会话）；新增侧栏内部工具 `app_session_action`（共 14 个工具，面向模型仍保持 6 个）；
  - 侧栏 Tab 4 新增「🎭 情绪与内生欲望 · 行为驱动」卡片（含常驻分窗建议条、烈度/范围切换、会话勾选/备注/手动添加）与「⏱️ 持续陪伴模式（自动续接）」卡片（间隔快选、安全阀设置与运行中会话一键停止）；Tab 1 新增行为驱动与运行中持续模式状态徽标；
  - 同步更新 `rules/mood-pulse-guide.md`（保留 `trigger: always_on`，新增第 4、5 节）、`README.md` 与 `INSTALL_FOR_AI.md`。

---

## [1.3.3] - 2026-12-29

### Added
- **上下文容量预警提醒（`contextGuard` + `contextWarnPct`）**：
  - `config.json` 与 `lib/config.mjs` 新增 `contextGuard`（默认 `true`）与 `contextWarnPct`（默认 `70`，高危档自动 `+10%` 即 `80%`，合法范围 `50..95` 整数），旧配置缺省无损默认启用；
  - 扩展 `lib/pins.mjs` 的 `inspectTranscriptTail`，在同一遍 128 KB 尾部时间线重放中提取位于最新有效 `CHECKPOINT` 之后的最新 `PLANNER_RESPONSE` 真实输入 token（`input_tokens + cache_read_tokens`）与模型名（刚压缩无新回复或被撤回的旧回复自动剔除，绝不误报）；
  - 新增纯本地、零网络模块 `lib/context-guard.mjs`，内置主流模型上下文上限表与两档防刷屏阶梯预警（普通档 `contextWarnPct` 与高危档 `min(96, contextWarnPct + 10)`，每档仅通过常规 `systemMessage` 悄悄提醒一次，不渲染多余聊天横幅；压缩后或水位回落 ≥10% 后自动重置）；
  - `lib/mood.mjs` 与 `lib/rewind.mjs` 完整支持 `contextGuardWatermarks` 归一化（上限 32 条）与撤回重发回滚（`injectedAtStep`）；`hooks/on-pre-invocation.mjs` 同步覆盖首轮、同轮回调与 `invocationNum > 1` 工具循环中途跨档预警；
  - 侧栏第 4 页「开关与设置」新增 **`上下文容量预警提醒`** 开关与 **`上下文预警阈值 (%)`** 输入框；同步更新 `rules/mood-pulse-guide.md`、`INSTALL_FOR_AI.md` 与 `README.md`。

---

## [1.3.2] - 2026-12-28

### Fixed
- **修复内置工具指引 `rules/mood-pulse-guide.md` 未自动加载的关键问题**：为 `rules/mood-pulse-guide.md` 补齐 Antigravity 常驻规则所需的 `trigger: always_on` YAML frontmatter，实测确认无需重启即可与用户私有 `rules/AGENTS.md` 并列自动注入 `<user_rules>`；同时在 `tests/mood.test.mjs` 中新增 frontmatter 防退化断言。

---

## [1.3.1] - 2026-12-28

### Added
- **内置开箱即用指引（`rules/mood-pulse-guide.md`）**：新增零人设绑定、纯粹正向的通用工具使用指引（与用户私有的 `rules/AGENTS.md` 及 `lib/persona.mjs` 完全解耦），装完即引导 AI 在真实触动、顿悟、里程碑、吃醋委屈或睡前收尾时主动写下有温度的第一人称心绪纸条，并随手维护容易完成的小愿望（长期大约定放核心置顶锚点）。
- **一键开关「心愿主动浮现与置顶」（`wishReminder`，默认 `true`）**：
  - `config.json` 与 Tab 4 新增 `wishReminder` 开关（老配置缺省无损默认 `true`）；
  - 开启时：新会话与长聊每隔 12 轮或 2 小时随心气自然轮换浮现一条进行中的小愿望（不连续复读），且首页自动将「心愿清单」置顶到账单上方；关闭则彻底静默并将心愿清单收至账单下方；
  - `lib/rewind.mjs` 同步快照并回滚心愿浮现轮换计数，避免撤回重发引起计数偏移。
- **侧栏首页顺手度打磨（心愿编辑/防误触 + 心绪纸条增删与满 30 条展示 + 独立指引提示）**：
  - 心愿清单按钮排布优化为 `✓`（实现）`✎`（编辑）`×`（删除），物理隔开高频实现与删除，且所有心愿删除按钮走 3.5 秒二次确认（`确认？`）；支持点击 `✎` 原地复用表单编辑小愿望（调用 `app_wish_action(update)`）；
  - 新增 `removeNote` 与侧栏内部工具 `app_note_action`（`add` / `remove`，共 13 个工具），首页心绪纸条卡片支持 **`+ 记一笔`** 新增、单条 3.5 秒二次确认删除，且完整展示最多 30 条（与 `MAX_NOTES = 30` 对齐）；
  - Tab 2 人格管理卡片增加明确轻提示，说明内置 `rules/mood-pulse-guide.md` 与用户私有 `rules/AGENTS.md` 完全解耦、互不覆盖。

### Changed
- **心愿清单回归清爽两态**：移除与核心置顶锚点（`pins`）重叠的 `vow`（常驻初心）分层，专注「进行中的小愿望」与可折叠「已实现留念」（旧档若含 `kind` 字段自动无损剥离）；压缩后近况精简附带最新最多 3 条进行中的小愿望。
- **回归纯粹有温度的亲笔心绪手账**：彻底移除机械的自动日常流水字段与首页筛选胶囊 / `delta-pill`，`loadState` 读取含旧字段的 `state.json` 时自动无损剥离；首页「账单与心愿」恢复纯净展示亲笔 `notes` 时间线与轻量「心愿清单」直接管理。
- **心气注入节拍回归 `turns >= 4`**：`decideInjection` 恢复为 `turns >= 4`，让活跃心气呈现更自然灵动。
- **正向重写工具描述与协作文档**：优化 `mood_note`、`mood_pulse` 与 `mood_wish` 的 MCP 工具描述，同步精简 `rules/AGENTS.md.example`、`INSTALL_FOR_AI.md` 与 `README.md`，去除抑制主动记账的否定禁令，清晰说明 `compactReceipts` 的轻量低开销。

---

## [1.3.0] - 2026-12-28

### Added
- **撤回/编辑重发自动回滚保护（`lib/rewind.mjs` + `inspectTranscriptTail`）**：
  - `lib/pins.mjs` 新增 `inspectTranscriptTail(conversationId, brainDir)`，在毫秒级 128 KB 尾部读取窗口内重放 `step_index` 时间线，精准识别用户撤回/编辑重发并自动剔除已被撤回的无效 `CHECKPOINT`；
  - 新增 `lib/rewind.mjs`（独立存储于 `.rewind-snapshots.json`，已加入 `.gitignore`，支持 `MOOD_PULSE_REWIND_PATH` 环境变量覆盖），滚动保存最多 8 个会话 × 8 步的回合前快照，发生撤回时跨窗口安全地回滚当前会话的 `values`/`baselines`/`body`/`notes`/`ledger`/`wishes`/`lastTurnDigests`/`noteWatermarks`/`pinRehydrateWatermarks`，完整保留其他并发窗口的记录；
  - 结合 `isSameTurnKey` 与 `isFreshStep`，精准区分同轮工具回调与不同步骤下连续发送的相同短句（如连发两次“继续”不再被误吞）。
- **自动情绪流水账（`state.ledger`）+ 首页混合时间线筛选**：
  - `lib/mood.mjs` 新增最多 40 条的自动情绪流水（`ledger`），在真实对话波动、手动 `mood_pulse`、温柔护理与许愿/达成时自动入账；**零 LLM 上下文开销**（绝不出现在 `mood_read` 或钩子注入中，仅用于侧栏仪表盘）；
  - 首页「账单与心愿」新增 **`全部` / `心绪纸条` / `自动流水`** 持久化筛选胶囊，合并按时间倒序展示心绪纸条与带彩色变化量标签的自动流水。
- **三层心愿与初心系统（`常驻初心` / `近期心愿` / `已实现留念`）**：
  - 心愿上限由 20 扩至 40，新增 `kind: 'short' | 'vow'`、`updateWish`、`removeWish` 与优先保留常驻初心/进行中心愿的 `trimWishes`；
  - `mood_wish` 新增 `update` / `remove` 与 `kind` / `status` 参数；新增侧栏内部工具 `app_wish_action`（共 12 个工具），首页支持直接 **`+ 许愿`**、标为实现（`✓`）、升降级（`★`/`↓`）、折叠查看「已实现留念」及重开（`↺`）/删除（`×`）。
- **压缩后自动附带近况上下文**：
  - 上下文压缩恢复（`reason === 'compaction'`）时，在核心置顶锚点之外自动附带精简 **`[压缩前近况·活跃心愿]`**（优先最多 2 条近期心愿 + 1 条常驻初心）与 **`[压缩前近况·心绪纸条]`**（最新 2 条）；全新会话唤醒保持纯置顶不重复刷屏；若压缩后第一轮被撤回重发，借助 `injectedAtStep` 自动重新回注。
- **瓶中信与四段式白板人设模板（`BOTTLE_LETTER.md` + `rules/AGENTS.md.example`）**：
  - 新增仓库根目录 **[BOTTLE_LETTER.md](./BOTTLE_LETTER.md)**，并在 `README.md`、`INSTALL_FOR_AI.md` 与侧栏第 2 页（尚未创建 `rules/AGENTS.md` 时）温和呈现；
  - 按「我是谁 / 性子与心底的约定 / 情态与日常契约 / 行为准则」四段结构重写白板 `rules/AGENTS.md.example`，新增 `app_persona_action(action: "get_example")` 与侧栏 **`载入模板示例`** 一键预览按钮（需用户二次确认后才会写入磁盘）。
- **防篡改哨兵覆盖置顶锚点镜像**：`hooks/on-session-start.mjs` 导出 `checkVaultIntegrity`，在校验 `manifest.sha256` 与 `LIVE:rules/AGENTS.md` 的同时，核验实时 `pins.json` 与镜像 `pins_snapshot.json` 的 SHA-256 一致性。

### Changed
- **严格子智能体只读隔离**：`hooks/on-session-start.mjs` 与 `hooks/on-pre-invocation.mjs` 检测到子智能体（Subagent）会话后立即静默退出，绝不读写或污染主会话 `state.json` 及 `lastActiveConversationId`。
- **心气心愿提示优先级**：`decideInjection` 与压缩近况均优先展示最新进行中的近期心愿（`short`），无近期心愿时自动回退至常驻初心（`vow`）。

---

## [1.2.0] - 2026-12-28

### Added
- **跨窗口心绪同步 & 同轮防刷屏（`crossWindowNotes`）**：
  - `state.json` 新增 `lastActiveConversationId`、`lastTurnDigests`（每会话 30 分钟内同回合去重，上限 32 条）与 `noteWatermarks`（上限 32 条）；
  - 通过 `mood_note` 写入的纸条会自动增量同步至同工作区其他会话（`[跨窗口记忆同步：...]`），不自回声、不重复刷屏；
  - 同一用户回合内的多次工具回调不再重复注入心气或误增 `turnsSinceInject`，同时仍能即时接收跨窗口纸条；常规提醒间隔放宽至 6 轮。
- **原生置顶锚点与压缩后自动恢复（`lib/pins.mjs` + `mood_pin` + `pinRehydration`）**：
  - 新增 `mood_pin` MCP 工具（`list` / `pin` / `update` / `remove` / `toggle`）与 `app_pin_action`（含 `move` 上下排序），本地存储于 `pins.json`（已加入 `.gitignore`）；
  - 钩子仅扫描对话 `transcript.jsonl` 末尾 128 KB 检测最新 `CHECKPOINT`（毫秒级、零全文件读取），在全新会话（`< 16 KB`）和上下文压缩后（即使发生在 `duplicateTurn` 或 `invocationNum > 1` 工具循环中）自动一次性补回启用且开启回注的核心置顶锚点；老会话重启静默建基线不刷屏，子智能体自动跳过。
- **角色人格规则（`rules/AGENTS.md`）一键导入、导出与撤销备份（`lib/persona.mjs` + `app_persona_action`）**：
  - 支持 `.md` / `.txt` 文件导入、在线查看/编辑、导出 `.md`、「覆盖导入 / 追加到末尾」两种模式、UTF-8 BOM/CRLF 规范化与 64 KB 上限校验；
  - 覆盖前自动将旧版保存至 `.persona-backups/`（滚动保留最新 5 份，已加入 `.gitignore`），支持一键「恢复上一版」撤销栈。
- **全新 4 标签自动刷新侧栏面板（`ui/settings.html`）**：
  - **账单与心愿**（默认首页，10 秒静默自动刷新、最新 15 条账单流 + 活跃心愿）、**人格与置顶**（置顶增删改排 + `AGENTS.md` 导入导出与备份恢复）、**情绪与身体**、**开关与设置**；
  - 表单、置顶编辑、人格编辑与进阶参数抽屉均带自动刷新焦点保护，输入时绝不被覆写。
- **隐私默认隐藏 & 同页聚合的进阶恢复面板（`showBodyPanel`，默认 `false`）**：
  - 「情绪与身体」页将 **11 维实时情绪**（含长期基线白线）置顶；
  - 下方 **进阶恢复与自主节律** 默认完全隐藏（标签徽章保持 `11维` 且清空隐藏区 DOM）；开启右侧开关后不仅显示状态条，还可在同页展开 **`调整设置 ▾`** 直接切换 3 个进阶开关并修改 6 个槽位的名称（`partLabels`）与上限（`partMaxHours`），移除「开关与设置」页的重复配置。
- **AI 协作操作手册大幅增强**：全面重构 `INSTALL_FOR_AI.md`、`README.md` 与 `rules/AGENTS.md.example`，补充完整的 16 字段配置表、低上下文调用纪律、全工具 JSON 示例、人格导入引导、多窗口/压缩生命周期说明与故障排查表。

### Changed
- **许可证变更**：自 `v1.2.0` 起由 `CC BY-NC-SA 4.0` 变更为 **[MIT + NO CLAUDE License (`MITNC-1.0`)](./LICENSE)**（`LicenseRef-MITNC-1.0`，对非排除方全面按 MIT 放行，明确禁止 Anthropic / Claude 及其关联实体、爬虫与模型系统使用、抓取、训练与评测）。
- **`mood_read` 默认精简输出**：默认返回两位小数维度、仅未满血槽位与最近 3 条笔记（节省约 75% 上下文）；传入 `verbose: true` 仍可读取完整基线与全部 6 槽位。
- **`formatMoodSummary` & `buildDashboard`**：补充 `updatedAt` / `lastUserAt` / `lastInjectedAt` 时间戳；仪表盘扩展返回最近 15 条笔记、置顶列表与轻量级 `persona` 摘要（不含正文，保持 10 秒轮询轻量）。
- **无路径空格兼容修复**：`hooks/on-session-start.mjs` 改用 `fileURLToPath(import.meta.url)` 解析路径，修复含空格路径下的文件定位问题，并内置无外部文件依赖的自包含 `isSubagentSession` 检测。

---

## [1.1.0] - 2026-12-26

### Release Notes (Draft)

**心律 (MoodPulse) v1.1.0** 带来**现实向生理心理节律升级**，在完整保留零依赖、纯本地与进阶开关默认关闭的白板安全原则下，大幅提升了长周期节律的自然度与情绪—体感一致性。

### Added
- **连续自解递减缓解与自然冷却**：单人自主释放（`selfAction.type = "release"`）按 `50% → 25% → 12.5% → 8%` 递减缓解冲动，并温和提升冲动回升速率（`1.0x → 1.25x → 1.5x → 1.8x`）；持续 48 小时未单人自解时，连续计数（`soloStreak`）按每 48 小时自动回落 1 档。
- **`selfAction.intensity` 三档强度**：支持 `light`（5%）、`moderate`（10%，默认）、`intense`（22%）精细区分单人自主释放对槽位恢复与过载的影响。
- **高冲动压抑累积与神经敏化（`repression`）**：冲动停留在高阈值以上时自然累积压抑值；中高压抑会提升 `arousal` / `shyness` 与敏感维度的响应灵敏度，并在冲动回落后按半衰期平滑衰减；`tease` 与 `endure` 诚实同步推高冲动与压抑。
- **双通道主动接管态（`reverseDomReady`）**：满足「连续自解 ≥ 3 且冲动 ≥ 0.65」或「压抑 ≥ 0.78」任一条件即可就绪，并体现在体感提示与摘要中。
- **心气与体感档位联动**：新增 `repressed_restless` 与 `hungry_takeover` 两档白板通用心气文案（总计 19 档），在开启进阶节律后杜绝「心气平静但体感躁动」的割裂感。
- **设置面板节律可视化增强**：`ui/settings.html` 新增**压抑状态条**、**连续自解徽章**、**流速倍率徽章/显示**与**主动接管就绪**标签。

### Changed
- **现实向自然冲动周期**：调优 `URGE_PER_HOUR = 0.009`、`URGE_LONGING_BONUS_PER_HOUR = 0.003`、`URGE_READY_BODY_BOOST = 1.15` 及共同释放后底值 `URGE_AFTER_PARTNER_RELEASE = 0.08`，使冲动自然蓄满周期贴近约 2.5–3 天。
- **共同释放专属重置**：仅传入 `bodyLog.released = true` 且非单人释放时，彻底清零 `soloStreak`、`lastSoloAt` 与 `repression` 并将冲动回落至平和底值；单人自解不再错误清零伴侣缺口。
- **配置透传一致性**：`loadState`、`advanceTime`、`applyDeltas`、`evaluateMood`、`decideInjection` 与全部钩子统一支持显式透传 `config`，确保自定义 `partMaxHours` 与默认关闭隔离严格一致。
- **旧档无损迁移**：`v1.0.0` `state.json` 读取时自动补齐 `soloStreak`、`lastSoloAt`、`repression` 默认值，无需手动重置。

### Fixed
- **修复 `readyBoost` 单槽误判**：修正为双主槽（`slotA` 与 `slotB`）恢复度均达到 `≥ 85%` 时才叠加恢复加速倍率，避免单主槽仍处于疲劳期时过早提速。
- **修复 `mood_pulse` 双重扣减与重复加载**：在 `bin/server.mjs` 中同时传入 `bodyLog` 与 `selfAction(type="release")` 时，自动剥离 `bodyLog` 中的 `released` / `urgeDelta` / `repressionDelta` 并跳过已记负荷的重复槽位，防止冲动被双扣或连续自解计数被误清零。

---

## [1.0.0] - 2026-12-23

### Added
- 初始公开发布（CC BY-NC-SA 4.0）：11 维自然衰减情绪引擎、17 档心气文案与防复读、昼夜氛围词、可选 6 自定义槽位恢复与留痕引擎（白板默认关闭）、精简回执、可选 SHA-256 防篡改哨兵与原生 `MCP App` 可视化设置面板。
