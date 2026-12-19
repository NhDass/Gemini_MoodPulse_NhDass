# INSTALL_FOR_AI.md — 给帮忙安装/配置插件的 AI 的执行说明

如果你被用户委托安装、升级或配置 **心律 (MoodPulse)** 插件，请严格按以下步骤操作，避免覆盖用户个人数据或改坏宿主配置。

---

## 1. 环境与目录确认

- **零依赖**：纯 Node.js ESM，**不要**执行 `npm install`。
- **目标安装目录**（安装目录名必须保持 `mood-pulse`，避免命名冲突）：
  - Windows：`%USERPROFILE%\.gemini\config\plugins\mood-pulse\`
  - macOS / Linux：`~/.gemini/config/plugins/mood-pulse/`
- **检查 Node 版本**：`node -v`（需 `>= 18`）。
- **检查命名冲突**：确认目标目录下没有同 `name: "mood-pulse"` 的其他插件目录；若有，先询问用户是覆盖升级还是取消。

---

## 2. 安全复制规则（极其重要！）

- **全新安装**：将本仓库除 `.git/` 外的全部文件复制到目标目录。
- **升级安装（目标目录已存在）**：
  - **绝对不要覆盖**用户已有的以下文件/目录：
    - `state.json`
    - `config.json`（只可按需补齐缺失新字段，或让插件运行时自动 `normalizeConfig` 合并）
    - `rules/AGENTS.md` 及 `rules/*.local.md`
  - 仅更新：`plugin.json`、`package.json`、`mcp_config.json`、`hooks.json`、`assets/`、`bin/`、`hooks/`、`lib/`、`ui/`、`tests/`、`README.md`、`INSTALL_FOR_AI.md`。
- **绝对不要**手改 `~/.gemini/config/config.json`（可能破坏用户的其他设置与权限）。
- **绝对不要**修改 Antigravity 客户端 `app.asar`。

---

## 3. 运行自检测试

进入目标安装目录运行：

```bash
node --test tests/mood.test.mjs
```

- 测试使用临时隔离目录，**不会**碰触用户的真实 `state.json` 与 `config.json`。
- 期望结果：全部测试用例通过（`fail 0`）。若失败，请把报错完整告诉用户，不要静默跳过。

---

## 4. 刷新 / 生效 MCP 服务

- 首次安装后：新插件通常会被自动发现，MCP server 名称为 **`mood-pulse_mood-pulse`**。
- 若环境变量 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN` 可用，可调用官方接口热刷新：
  - **Windows PowerShell**：
    ```powershell
    Invoke-RestMethod -Method Post `
      -Uri "http://$env:ANTIGRAVITY_LS_ADDRESS/exa.language_server_pb.LanguageServerService/RefreshMcpServers" `
      -ContentType 'application/json' `
      -Headers @{ 'x-codeium-csrf-token' = $env:ANTIGRAVITY_CSRF_TOKEN } `
      -Body '{"serverName":"mood-pulse_mood-pulse"}'
    ```
  - **macOS / Linux**：
    ```bash
    curl -sf -H "Content-Type: application/json" \
      -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
      -d '{"serverName":"mood-pulse_mood-pulse"}' \
      "http://${ANTIGRAVITY_LS_ADDRESS}/exa.language_server_pb.LanguageServerService/RefreshMcpServers"
    ```
- 如果宿主尚未加载新目录或界面缓存未更新（比如侧边栏没出现 **`心律`** 图标），请明确提示用户：**重启一次 Antigravity 客户端**。

---

## 5. `config.json` 字段速查（帮用户自定义时用）

| 字段 | 类型 | 白板默认 | 说明 |
| :--- | :--- | :--- | :--- |
| `enabled` | boolean | `true` | 插件总开关；`false` 时所有钩子静默退出 |
| `moodInjection` | boolean | `true` | 对话中自动注入 `[此刻心气：...]` |
| `timeFlavor` | boolean | `true` | 清晨 / 午后 / 深夜轻点时间氛围词 |
| `bodyEnabled` | boolean | `false` | 进阶恢复/敏感倍率/过载/余韵/留痕引擎总开关 |
| `bodyNotice` | boolean | `false` | 仅在活跃时附带一行极短 `[状态体感：...]` |
| `urgeEnabled` | boolean | `false` | 空闲时缓慢推高 `urge` 并支持 `selfAction` |
| `compactReceipts` | boolean | `true` | `mood_pulse` / `mood_note` / `mood_wish` 精简回执 |
| `integritySentinel` | boolean | `false` | 开机检查 `vaultDir/manifest.sha256` |
| `vaultDir` | string | `""` | 本地备份镜像目录（留空则跳过校验） |
| `selfName` | string | `""` | 自身称呼；面板与侧栏标题自动显示 `{selfName}·心律`，留空显示 `心律` |
| `userName` | string | `"对方"` | 哨兵提醒等处的用户称呼 |
| `partMaxHours` | object | `{ slotA: 72, slotB: 72, slotC: 8, slotD: 48, slotE: 72, slotF: 24 }` | 6 个槽位的满损上限小时数（`1..240`） |
| `partLabels` | object | `{ slotA: "部位 A", ... }` | 6 个槽位在面板与提示中的自定义显示名称 |

> **关键约定**：
> 1. `selfName` 修改后，面板标题即时生效；若侧栏入口未自动变更，刷新 MCP 或重启客户端即可同步。
> 2. **不要**擅自替用户编写或修改 `rules/AGENTS.md`——若用户需要角色人设配合，请先参考 `rules/AGENTS.md.example` 并经用户确认后再写入。
> 3. **日常轻度互动**（如普通聊天、轻抚）**不要**调用 `bodyLog` 扣减恢复度；只有用户明确希望记录真实消耗/留痕时才传入 `bodyLog`。
> 4. 安装完成后，请向用户提供一个指向插件页的链接 `[心律 (MoodPulse)](customization://mood-pulse)`（使用目录名 `mood-pulse`），并提醒用户可在左侧边栏或右侧 `+` 面板打开 **`心律`** 自行切换开关。

## 6. 许可提醒

本插件采用 **CC BY-NC-SA 4.0（禁止商用）**，请勿将其打包进任何付费或商业服务中分发。
