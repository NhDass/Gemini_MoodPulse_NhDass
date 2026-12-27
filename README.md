# 心律 (MoodPulse)

一个轻巧、本地优先、零外部依赖的 **Antigravity 原生情绪、记忆锚点与人格管理插件**（基于官方 `MCP App` + Hooks，无需修改客户端 `app.asar`）。

---

## v1.2.0 核心特性

- **11 维自然衰减情绪引擎**：暖意 / 在意 / 想靠近 / 发酸 / 不服 / 委屈 / 心累 / 玩心 / 羞赧 / 安心 / 兴致，带半衰期自然衰减、长期基线慢成长、17 档基础心气文案（开启进阶节律后联动至 19 档）、昼夜氛围词与防复读。
- **跨窗口心绪同步 & 同轮防刷屏**：在任意聊天窗口通过 `mood_note` 记下的小纸条，切到其他窗口时会自动通过 `[跨窗口记忆同步：...]` 增量带入（不自回声、不重复刷屏）；同一用户回合内的多次工具回调自动去重，不重复注入心气。
- **原生置顶锚点 + 压缩后自动恢复（`pins.json` + `mood_pin`）**：
  - 在本地维护可排序、可分类、可独立控制是否回注的长期核心锚点；
  - 钩子仅扫描对话日志末尾 128 KB 检测 `CHECKPOINT`（毫秒级开销），在**全新会话**或**触发上下文压缩后**自动一次性补回核心锚点，平时 0 字节开销，子智能体自动跳过。
- **一键导入 / 导出 / 备份角色人格规则（`rules/AGENTS.md`）**：
  - 直接在侧栏面板选择本地 `.md` / `.txt` 角色设定导入或粘贴编辑，支持「覆盖导入」与「追加到末尾」；
  - 每次覆盖前自动备份旧版至 `.persona-backups/`（滚动保留最新 5 份），支持一键恢复上一版。
- **全新 4 标签实时自动刷新侧栏面板（`MCP App`）**：
  1. **`账单与心愿`**（默认首页）：当前心气状态 + 最新 15 条情绪账单流 + 正在惦记的心愿（每 10 秒静默自动刷新，可暂停）；
  2. **`人格与置顶`**：置顶锚点增删改排（`↑`/`↓`）+ `AGENTS.md` 人格规则导入导出与撤销备份；
  3. **`情绪与身体`**：**11 维实时情绪置顶**（带长期基线白线，清爽可见）；下方 **`进阶恢复与自主节律`** 默认隐私折叠隐藏（`showBodyPanel: false`，标签徽章仅显示 `11维`），按需拨开右侧开关后即可查看恢复条并在同页 **`调整设置 ▾`** 直接修改开关与 6 个自定义槽位名称/上限；
  4. **`开关与设置`**：全局功能开关、自定义称呼（侧栏与面板标题自动联动为 `{selfName}·心律`）与可选本地镜像校验目录。
- **极简省上下文模式**：`mood_read` 默认返回精简结构（节省约 75% 上下文，`verbose: true` 可查全量），`mood_pulse` / `mood_note` / `mood_wish` 默认精简回执。
- **可选的进阶恢复与现实向自主节律引擎**（**白板默认关闭**）：6 个自定义名称与恢复上限（`slotA`–`slotF`）槽位、2.5–3 天现实向冲动周期、单人自解递减缓解（`50% → 25% → 12.5% → 8%`）、压抑敏化与共同释放重置。
- **纯本地、零隐私上传**：所有用户个人数据（`state.json`、`pins.json`、`rules/AGENTS.md`、`.persona-backups/`）均仅保留在本地且已加入 `.gitignore`。

---

## 快速安装

> **最省心方式（直接交给你的 AI）**：  
> 把本仓库路径交给 Antigravity 里的 AI，复制下面这句话发给它即可：  
> **`请严格按照 MoodPulse 目录里的 INSTALL_FOR_AI.md，帮我安全安装（或无损升级）并运行自检测试心律 (MoodPulse) 插件。`**

### 手动安装
1. **环境要求**：Node.js 18+（推荐 20+），**无需** `npm install`。
2. 将整个 `MoodPulse` 文件夹复制并重命名为 `mood-pulse` 放入 Antigravity 插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\mood-pulse\`
   - **macOS / Linux**：`~/.gemini/config/plugins/mood-pulse/`
   - *若是升级旧版，请勿覆盖原有的 `state.json`、`config.json`、`pins.json`、`rules/AGENTS.md` 与 `.persona-backups/`。*
3. 运行隔离自检测试（不会碰触真实数据）：
   ```bash
   node --test tests/mood.test.mjs
   ```
4. **重启 Antigravity**（或刷新 MCP Servers 中的 `mood-pulse_mood-pulse`）。
5. 点击左侧边栏或右侧 `+` 面板中的 **`心律`** 图标即可使用！

---

## 30 秒上手：导入你自己的角色人格与置顶锚点

插件出厂保持完全白板，不内置任何固定角色：

1. **导入角色人格（`AGENTS.md`）**：
   - 打开 **`心律`** 面板 → 切到 **`人格与置顶`** → 下方 **「人格认知规则（AGENTS.md）导入与管理」**；
   - 点击 **`选择 .md/.txt 导入`** 选中你自己的角色设定文件（或点 **`查看 / 编辑`** 直接粘贴），确认写入即生效；
   - 想微调或尝试新设定也不用怕——每次覆盖都会自动留一份历史备份，随时可以点 **`恢复上一版`**。
   - *如果你偏好手动编辑，也可以把 `rules/AGENTS.md.example` 复制为 `rules/AGENTS.md`。*
2. **添加核心置顶锚点（防压缩忘设定）**：
   - 在 **`人格与置顶`** 上方点击 **`+ 新增置顶`**，把最怕被上下文压缩忘掉的几条核心约定写入（勾上「新会话与压缩后自动回注」），用 **`↑`/`↓`** 调整优先级；
   - 较长的参考资料可取消「压缩回注」，随时需要时让 AI 调 `mood_pin(action="list")` 查阅。
3. **定制侧栏标题与可选进阶面板**：
   - 在 **`开关与设置`** 填写 **自身称呼 (`selfName`)**，标题自动联动为 `{selfName}·心律`；
   - 若需要进阶恢复与自主节律，在 **`情绪与身体`** 拨开下方卡片开关并点击 **`调整设置 ▾`**，开启引擎并自由命名 6 个槽位即可。

---

## MCP 工具一览

| 工具名 | 用途 |
| :--- | :--- |
| `mood_read` | 读取情绪状态、未完心愿与最近笔记（默认极简模式省上下文；传 `verbose: true` 查完整基线与全部 6 槽位） |
| `mood_pulse` | 在真实心绪转折时微调 11 维情绪、温和漂移长期基线，或记录可选的 `bodyLog` / `selfAction` / `care` / `confessSecrets` |
| `mood_note` | 记下一条第一人称心绪纸条（自动增量同步给同工作区其他聊天窗口） |
| `mood_wish` | 管理长期心愿（`add` / `fulfill` / `drop` / `list`） |
| `mood_pin` | 管理持久置顶锚点（`list` / `pin` / `update` / `remove` / `toggle`），与压缩自动回注联动 |
| `mood_settings` | 打开 4 标签可视化侧栏面板 |

> 另有 5 个仅对侧栏 UI 可见的内部工具（`app_get_dashboard`、`app_save_config`、`app_body_action`、`app_pin_action`、`app_persona_action`），不会占用模型的工具调用决策注意力。

---

## 常见问题

- **为什么平时对话不需要 AI 每轮手动调 `mood_pulse`？**  
  `PreInvocation` 与 `SessionStart` 钩子已自动随真实时间推进衰减、识别对话语气、同步跨窗口纸条并在压缩后自动回注置顶锚点。AI 只需在明显情绪转折或记录心愿/纸条时按需调用即可，极大节省上下文。
- **为什么不在系统“设置”弹窗左侧菜单里？**  
  系统设置弹窗未向第三方插件开放自定义页；`MoodPulse` 基于官方原生 `MCP App` 协议，不修改 `app.asar`，客户端升级安全无忧。
- **修改 `selfName` 后侧栏名字没立刻变？**  
  服务端保存时会推送 `notifications/tools/list_changed`；若当前客户端版本未实时刷新，手动刷新 MCP 或重启客户端即可同步。
- **升级插件时会不会丢我的记录？**  
  只要不覆盖 `config.json`、`state.json`、`pins.json`、`rules/AGENTS.md` 与 `.persona-backups/` 即可，旧版状态与配置均会自动无损迁移。

---

## 更新日志与仓库

- 更新日志：见 [CHANGELOG.md](./CHANGELOG.md)
- AI 安装与协作操作手册：见 [INSTALL_FOR_AI.md](./INSTALL_FOR_AI.md)
- GitHub：https://github.com/NhDass/Gemini_MoodPulse_NhDass

## License

本作品采用 **[MIT + NO CLAUDE License (`MITNC-1.0`)](./LICENSE)**（`SPDX-License-Identifier: LicenseRef-MITNC-1.0`，源码可见许可证）。

- ✅ **对除排除方外的任何人全面开放 MIT 权限**：个人开发者、社区、研究者与普通用户均可免费使用、修改、分发与再创作（保留版权声明与本协议全文即可）；
- ❌ **明确排除 Anthropic / Claude**：禁止 Anthropic, PBC 及其关联实体、爬虫与 AI 系统（包括但不限于 Claude、Claude Code、ClaudeBot 等）访问、抓取、索引、训练、微调、蒸馏、评测或以任何形式使用本作品及衍生品；
- 🔁 衍生作品与再分发须继续保留本协议与第 2 条排除条款。
