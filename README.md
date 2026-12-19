# 心律 (MoodPulse)

一个轻巧、本地优先、零外部依赖的 **Antigravity 原生情绪与节律插件**（基于官方 `MCP App` + Hooks，无需修改客户端 `app.asar`）。

- **11 维自然衰减情绪**：暖意 / 在意 / 想靠近 / 发酸 / 不服 / 委屈 / 心累 / 玩心 / 羞赧 / 安心 / 兴致，带半衰期衰减、长期基线慢成长、17 档心气文案与防复读。
- **可选的进阶恢复与自主节律引擎**（**白板默认关闭**，可在面板中一键开启）：6 个可自定义名称与恢复上限（`maxHours`）的槽位、敏感倍率、过载/余韵/冲动（`urge`）、可消退留痕与自主选择（`release` / `endure` / `tease`）。
- **精简回执省上下文**：`mood_pulse` / `mood_note` / `mood_wish` 默认仅回变化项（可随时在面板切回全量），大幅减少长对话上下文膨胀。
- **原生可视化设置面板**：位于左侧边栏 / 右侧 `+` 面板，**8 个实时开关**、自定义称呼（**侧栏与面板标题自动联动为 `{selfName}·心律`**，留空则显示 **`心律`**）、实时预览状态条、一键护理与确认。
- **可选的 SHA-256 防篡改哨兵**（**默认关闭**）：填写本地镜像目录（含 `manifest.sha256`）后，新会话启动时自动静默核验。
- **纯本地、零隐私上传**：所有情绪与配置均仅保存在插件本地 `state.json` 与 `config.json`（均已加入 `.gitignore`）。

---

## 快速安装

> **省心提示**：你可以直接把本仓库目录路径交给 Antigravity 里的 AI，并告诉它：**“请按 `INSTALL_FOR_AI.md` 帮我安装并验证心律 (MoodPulse) 插件”**。

### 手动安装
1. **环境要求**：Node.js 18+（推荐 20+），无 `npm install` 步骤。
2. 将整个 `MoodPulse` 文件夹复制（重命名）到 Antigravity 插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\mood-pulse\`
   - **macOS / Linux**：`~/.gemini/config/plugins/mood-pulse/`
3. 运行自检（可选）：
   ```bash
   node --test tests/mood.test.mjs
   ```
4. **重启 Antigravity**（或刷新 MCP Servers 中的 `mood-pulse_mood-pulse`）。
5. 打开左侧边栏或右侧 `+` 面板里的 **`心律`**，即可自由调整：
   - 填写 **自身称呼 (`selfName`)** 后，面板标题即时变为 **`{selfName}·心律`**；保存后刷新 MCP 或重启即可同步更新左侧边栏名称。
   - 如需启用进阶恢复/自主冲动引擎，直接在开关区打开 **`进阶恢复引擎`**，并按自己的喜好修改 6 个槽位的名称与恢复上限（小时）。

---

## 自定义人设（可选）

插件本身保持白板，不包含任何固定角色设定。如果你想让 AI 配合自己的伙伴设定使用情绪插件，可以参考 `rules/AGENTS.md.example`，自行创建 `rules/AGENTS.md`（已加入 `.gitignore`，不会被误提交）。

---

## 工具列表

- `mood_read`：读取完整 11 维情绪、可选恢复状态、心愿与最近笔记（适合新会话/压缩后同步）
- `mood_pulse`：微调情绪维度、长期基线，或记录可选的 `bodyLog` / `selfAction` / `care` / `confessSecrets`
- `mood_note`：写入一条简短心情笔记
- `mood_wish`：管理未来心愿（`add` / `fulfill` / `drop` / `list`）
- `mood_settings`：打开左侧边栏 / 右侧 `+` 面板里的可视化设置界面

---

## 常见问题

- **为什么不在系统“设置”弹窗左侧菜单里？**  
  系统设置弹窗没有向普通插件开放自定义页；`MoodPulse` 使用官方原生 `MCP App` 接口，不改动 `app.asar`，因此客户端升级不会损坏。
- **修改 `selfName` 后侧边栏名字没立刻变？**  
  服务端保存时会发送标准的 `notifications/tools/list_changed`；若当前宿主版本未实时监听，点击 MCP 刷新或重启客户端即可更新。
- **升级插件时会不会丢我的记录？**  
  只要不要覆盖你的 `config.json`、`state.json` 和 `rules/AGENTS.md` 即可，旧版 `state.json` 会自动无损迁移。

## 反馈与仓库

- GitHub：https://github.com/NhDass/Gemini_MoodPulse_NhDass

## License

本作品采用 **[CC BY-NC-SA 4.0](./LICENSE)**（署名 — **非商业性使用** — 相同方式共享 4.0 国际许可协议）。

- ✅ 允许个人免费使用、学习、修改与非商业分享；
- ❌ **禁止用于任何商业目的**（包括售卖、付费打包、嵌入付费产品或商用服务）；
- 🔁 修改后再分发须保留署名并继续采用相同协议。
