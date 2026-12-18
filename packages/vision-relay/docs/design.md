# vision-relay 设计与测试方案

> 状态：**v0.11.0** = `/vision` + MCP（path / clipboard / recent / #N）+ hook + 可选 **`vision-relay claude`** 会话粘贴改写。
>
> 2026-08-20 从零开发；常驻代理已删除；会话包装用 `--settings` 覆盖 BASE_URL（不写盘）。

## 1. 问题

在 Claude Code / Codex / opencode 等编码 CLI 中使用无视觉能力的编码模型时，用户提供的图片（截图、设计稿、报错图）模型无法理解。

## 2. 架构

```
用户看图
   │
   ├─ /vision <图> <问题>     【推荐主路径】图 = 路径|URL|clipboard|recent|#N
   │     describe CLI 或 MCP → 视觉文字 → 编码模型只读文字
   │
   ├─ MCP vision_describe     【Cursor / 无 Bash】
   │
   ├─ vision-relay claude     【可选】Claude 对话内粘贴/拖图：会话改写，不写 settings
   │
   └─ UserPromptSubmit hook   【辅助】路径/URL/image-cache；不能单独破硬 400
```

### 注入通道（2026-11-30 全宿主矩阵，唯一真相源，禁止再写“四端等价接线”）

| 宿主 | 调用形态 | 命令/skill（真实读取位置） | MCP | hook | 会话包装 |
|------|----------|---------------------------|-----|------|----------|
| Claude Code | `/vision` | `~/.claude/commands/vision.md` | ✓ `~/.claude.json` | ✓ settings.json | ✓ `vision-relay claude`（`--settings` 覆盖） |
| Codex | **`$vision`**（skill 语法 `$name`） | skill `~/.codex/skills/vision/SKILL.md`（见下方 Codex skill 机制） | ✓ `config.toml [mcp_servers.*]` | ✓ `~/.codex/hooks.json` | ✓ `vision-relay codex`（`-c` 临时 provider 覆盖，不写 config） |
| 其他无快捷命令的 agent | — | — | — | — | ✓ `vision-relay wrap --upstream <url> -- <agent...>`（注入 `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`） |
| Pi | `/skill:vision` | 共享 skill `~/.agents/skills/vision/SKILL.md` | ✓ `~/.pi/agent/mcp.json`（mcpServers 同构） | ✗ | ✗ |
| Gemini CLI | skill 触发（activate_skill） | `~/.gemini/skills/vision/SKILL.md` | ✓ `~/.gemini/settings.json` mcpServers | ✗ | ✗ |
| opencode | `/vision` | `~/.config/opencode/command/vision.md` + 共享 skill | ✓ `opencode.json` `mcp` | ✗ | ✗ |
| Cursor | 无斜杠命令 | — | ✓ `~/.cursor/mcp.json`（**唯一通道**） | ✗ | ✗ |
| Antigravity (`agy`) | — | **不写入**：Gemini 4 原生多模态无需中转 | — | — | ✗（agy 反向可作免费视觉引擎） |

`~/.agents/skills/` 是跨运行时共享目录（Pi / OpenCode / Copilot CLI / Gemini 别名），写一次多端生效。

### Codex skill 机制（2026-11-30，/vision 装不上修复）

Codex 0.172+ **不再从 `~/.codex/prompts/*.md` 注册斜杠命令**（二进制内无该加载器；旧写法是死位置，
文件写了 /vision 也不会出现）。现行自定义命令机制是 **skills**：

- 落盘 `~/.codex/skills/vision/SKILL.md`，frontmatter 必须含 `name: vision`、`description`、
  `argument-hint`、`user-invocable: true`，正文沿用 `commands/vision.md`（`$ARGUMENTS` 传参）
- `setupCodex()` 同时清理失效残留 `~/.codex/prompts/vision.md`
- hook / MCP 两条通道不受影响（Codex `hooks` feature=stable；`[mcp_servers.*]` 官方机制）

### 宿主扩展调研（2026-11-30，Antigravity/Pi/市场对齐）

市场同赛道参照：`@liustack/modlens`（外挂视觉给纯文本模型）、`keli-wen/agy-staff`（跨宿主插件分发）、
Pi 官方文档（earendil-works/pi）。三方互证的结论已并入上方「注入通道」矩阵，要点：

- **Codex 调用形态**：skill 用 `$name` 语法（市场实证：agy-staff 冒烟 `$agy:ask`），skill 拷贝里
  示例 `/vision` 一律改写为 `$vision`；旧口径 `/prompts:vision` 已删除
- **共享 skill**：`~/.agents/skills/vision/SKILL.md`（Agent Skills 规范）一份覆盖 Pi / OpenCode /
  Copilot CLI；Codex 读 `~/.codex/skills/`，Gemini 读 `~/.gemini/skills/`，各自独立落盘
- **Pi 扩展面**：skills + MCP（`~/.pi/agent/mcp.json`）+ 包管理 `pi install git:/npm:`（可后续把
  vision-relay 发成 Pi 包）；`/skill:vision` 显式调用，`disable-model-invocation` 可控
- **Antigravity（agy）**：Gemini 4 原生多模态宿主侧无需中转；市场主流把 agy 当免费视觉引擎
  （modlens 默认引擎 `antigravity-cli`：`curl -fsSL https://antigravity.google/cli/install.sh | bash`
  + 浏览器登录）。vision-relay 未来可把 agy 接成 `describe` 的免费引擎后端
- 所有 skill/MCP 落盘位置均经市场产品（modlens skill 表）与官方文档核实，无猜测路径

### cleanup 命令（2026-11-30，残留清理）

`vision-relay cleanup [--dry-run]`——清理**未安装宿主**上的 vision-relay 残留：

- **整文件**（commands/vision.md、skills/vision/SKILL.md 等 vision 专属文件）→ 删除文件及空目录
- **混合配置**（opencode.json / mcp.json / settings.json / hooks.json / config.toml）→ **外科手术式**
  只摘除 vision-relay 条目（JSON 删 `mcpServers| mcp` 下的 `vision-relay` 键；hooks.json 逐事件剔除
  command 含 vision-relay 的 hook；TOML 删 `[mcp_servers.vision-relay]` 段），其余内容一字不动
- **宿主自有配置不含 vision-relay 痕迹的，绝不触碰**（doctor 的「宿主自有配置」行就是这类）
- 失效机制文件 `~/.codex/prompts/vision.md` 无论宿主是否安装都清理（死位置）
- 共享 skill `~/.agents/skills/vision/` 仅当 Pi 与 opencode 均未安装时才删
- `--dry-run` 只列出将清理什么不落盘；已安装宿主的接线不动（要断线是另一个命令，暂不提供）

### 终端检测策略（2026-11-30，假绿灯修复）

**先查本地 CLI/App，再查配置。配置文件存在 ≠ 终端存在。**

- `detectTerminals` 只按安装判定：`claude` / `codex` / `opencode` 二进制，Cursor 为
  `cursor` / `cursor-agent` / `/Applications/Cursor.app`；**不再**用 `hasDir('.codex') || existsSync(configDir)`
  兜底（历史 bug：setup 自己创建这些目录 → 检测自证循环，opencode/Cursor 未安装也报「已接线」）
- **禁止**「未检测到就写入常见路径」的默认接线：setup 只接线已安装终端，未检测到时提示先安装 CLI，不盲写
- doctor 对四个目标终端全列出，状态三层：`未安装（可含 setup 遗留配置）` → `已安装未接线` → `已安装且通道有效`
- 通道行标注机制有效性（如 Codex /vision 查 skill 文件而非 prompts 死文件），遗留死文件单独报警

### 图源解析（v0.10.2，`resolve-source`）

`describe` / MCP / `/vision` 共用：

| 值 | 含义 |
|----|------|
| 本地路径 | 读文件 |
| http(s) URL | 下载（禁私网 SSRF） |
| `clipboard` | 系统剪贴板（macOS osascript/pngpaste；Linux wl-paste/xclip） |
| `recent` | Claude `image-cache`/粘贴图落盘 或 Codex `attachments` 最近一张 |
| `#N` / `[Image #N]` | Claude 粘贴图落盘（CC ≥2.1.x `<tmp>/claude-*/…/images/N.png`）或旧 image-cache 对应序号 |

**产品约定：** 无会话包装时，引导用户**不要**把图贴进对话框；截图后用 `clipboard` 或存文件再 `/vision`。

### 粘贴 Image block（Claude）

粘贴/拖图 → messages 含 Image block → 纯文本上游 400。  
Hook 只能追加上下文，删不掉 Image block。  
破 400 的唯一产品路径：`vision-relay claude`（`--settings` 指到本机改写；settings.env 会覆盖普通环境变量）。

Codex：Codex CLI（0.177 实测）支持 `-i/--image` 与 TUI 贴图，请求发往 `POST {openai_base_url}/responses`（Responses API，content 为 `input_image` 块），且实测请求体常为 zstd 压缩。包装路径：`vision-relay codex`（见下节）；无包装时仍用路径 / clipboard / `recent` 纯文本参数。

### 编码上游解析兼容 cc-switch 聚合模式（2026-12-11）

背景：cc-switch 由「直连」（settings 写真实远端上游）改为「聚合模式」（本机聚合代理
`127.0.0.1:15721`，settings/env 的 `ANTHROPIC_BASE_URL` 指向本机）。旧实现把**一切本机
地址**当「vr 自身改写环路」拒绝 → `vr claude` 启动检查不过。

契约（`wrap-claude.ts` / `session-proxy.ts`）：

- 上游解析（进程环境 → settings.env）**接受本机地址**：cc-switch 聚合、其它本地代理都是合法上游
- 环路防护精确化：只拦「上游 = 会话代理自身端口」（本机 + 绑定端口相同），绑定后判定
- 启动前可达性探测（`probeUpstream`）：任意 HTTP 响应即算可达；连接被拒/超时快速失败，
  覆盖旧代理残留地址、聚合代理未启动（替代旧的「本机一票否决」）
- 链路：Claude Code → vr 会话代理（贴图改写）→ 本地/远端编码上游，多级代理可叠加（改写幂等）

### 会话包装扩展：`vr codex` 与通用 `vr wrap`（2026-12-15）

背景：用户要求「包裹启动」通用化——任何编码 CLI 启动时经由 vr 本机代理，对话内贴图先被视觉模型
识别成文字再传给编码模型；Codex 之前因「客户端拦截」未做包装（2026-11-30 结论），0.177 实测
Codex CLI 已把图片以 `input_image` 发到 `/responses`，可代理拦截。

**`vision-relay codex`（`wrap-codex.ts`）**
- 上游解析：`--upstream` 参数 → `OPENAI_BASE_URL` 环境变量 → `~/.codex/config.toml`
  `openai_base_url`（默认 provider=openai）或 `[model_providers.<id>].base_url`（自定义 provider）→ 默认 `https://api.openai.com/v1`；接受本机地址（cc-switch 聚合），启动前 `probeUpstream` 可达性检查
- 启动方式：`spawn codex` 前置一组临时 `-c` 覆盖（**不写 config.toml**）：
  - `model_provider="vision_relay"` + `model_providers.vision_relay.*`：`base_url=<代理根 URL>`、
    `wire_api` 沿用原 provider（默认 responses）、`supports_websockets=false`（Codex 默认先试
    7 次 WebSocket 握手退避约 7.5s 才回落 HTTP，关掉直接 HTTPS POST）、认证沿用原 provider
    （`env_key` / `experimental_bearer_token` / 默认 `requires_openai_auth=true` 读 auth.json）
  - 原有 `-c` 之外的用户参数原样透传；`-q/--quiet` 静默诊断，`--upstream` 可覆盖上游
- 代理改写（`session-proxy.ts` + `rewrite.ts`）：
  - 请求体按 `Content-Encoding` 解压（zstd/gzip/deflate/br，`node:zlib`；Node 无 zstd 时报清晰错误）后再解析；改写后转发明文 JSON 并移除 `content-encoding`
  - `/responses` 走 `rewriteResponsesBody`：递归剥离 `input` 内容中的 `input_image`/`image_url`
    块（含 data URI / http URL，解析失败也剥离并占位），描述注入顶层 `instructions` 字段
    （cc-switch 实测透传并生效）；无图请求原样透传（保留压缩流）
  - `/chat/completions` 走 `rewriteOpenAIChatBody`（描述并入首条 system/developer 消息，无则头部插入）；`/messages` 仍走 Anthropic 路径
  - 代理路径拼接去重：上游 base 带 `/v1` 且请求路径也以 `/v1/` 开头时不重复拼成 `/v1/v1/...`

**`vision-relay wrap`（`wrap.ts`）——无快捷命令时的通用包裹**
- `vision-relay wrap --upstream <BASE_URL> [--port N] [--env VAR]... -q -- <command> [args...]`
- 启动会话代理（同一套改写，Anthropic / OpenAI chat / Responses 全覆盖），spawn 子进程前注入
  `ANTHROPIC_BASE_URL`、`OPENAI_BASE_URL` = 代理根 URL；`--env` 可追加其它环境变量名
  （如 `GEMINI_API_BASE`）；`--port` 固定端口便于命令行参数型 agent 手动指 `--base-url`
- 子进程退出/信号即关闭代理；不写任何磁盘配置。适用于 opencode / Pi / Gemini CLI / 自研 agent 等
- README 同步给出手动等价做法（用 `--port` 固定端口后把 agent 的 base URL 指向本机代理）

**`vr <agent>` 动态分派（`wrap-agent.ts`，2026-12-15）**
- `index.ts` 在 commander 解析前判定：`argv[2]` 非内置子命令且不以 `-` 开头 → `runAgentWrapped(agent, args)`；内置命令集合 `BUILTIN_COMMANDS`（init/model/setup/describe/test/doctor/cleanup/claude/codex/wrap/mcp/hook/help）
- 用途：任何**已配置**的 agent 直接 `vr <agent> [args...]` 包装启动（如 `vr opencode`、`vr gemini`、`vr pi`），无需手写 `wrap --upstream`
- 上游解析顺序：agent 专属环境变量（gemini → `GOOGLE_GEMINI_BASE_URL`/`GEMINI_API_BASE`）→ agent 配置文件（opencode：`OPENCODE_CONFIG` 或 `~/.config/opencode/opencode.json[c]` 的 `provider.*.options.baseURL`，JSONC 注释剥离）→ 通用环境变量 `OPENAI_BASE_URL` → `ANTHROPIC_BASE_URL` → `OPENAI_API_BASE` → `ANTHROPIC_API_BASE`；全无则报错提示用 `wrap --upstream`
- 注入环境变量：默认 `ANTHROPIC_BASE_URL`/`OPENAI_BASE_URL` + agent 专属（gemini 加 `GOOGLE_GEMINI_BASE_URL`），复用 `runWrappedAgent` 会话代理与退出清理
- 边界：要求 agent 读取上述环境变量作为编码上游；只读配置文件或只认 `--base-url` 的 agent 走 `vr wrap --port N -- <agent> --base-url http://127.0.0.1:N`

**版本探测透传（`version-passthrough.ts`，2026-12-18）**
- 问题：commander 全局 `.version()` 会截获子命令后的 `--version`，导致 `vr codex --version` / `vr claude --version` 输出 vision-relay 自己的版本号（如 `0.15.0`）；Orca 用它探测 agent CLI 最低版本（Codex ≥ 0.136.0），误判 CLI 过旧拒绝启动聊天
- `index.ts` 在 commander 解析前用 `detectVersionPassthrough` 判定：`vr codex [包装器选项] (--version|-V)` → 直接 spawn 真实 codex；`vr claude ... (--version|-v|-V)` → 真实 claude；动态 `vr <agent> --version|-V` → 直接 spawn `<agent>`；`vr --version` 仍输出 vr 自身版本
- 透传不启动会话代理、不探测编码上游、不输出包装诊断（宿主版本探测超时仅 5s）；仅当参数**全是**版本 flag 才算探测，`vr codex exec --version` 仍走正常包装

### 会话代理压缩头归一（2026-11-28，ZstdDecompressionError 修复）

问题：代理原样转发客户端 `Accept-Encoding: gzip, deflate, zstd`，部分上游返回压缩体；
代理的 `fetch` 会**透明解压 body 却保留 `Content-Encoding` 头**，客户端拿到明文又按
压缩头二次解压 → `ZstdDecompressionError`（gzip 同理报 incorrect header check）。

契约（`session-proxy.ts`）：

- 出站请求 `Accept-Encoding` 固定改写为 `gzip, deflate, br`，**不透传客户端声明**（zstd 不上行）
- 回程剥离 `Content-Encoding` / `Content-Length`（fetch 已解压，头与 body 不再匹配）
- 兜底：首块带 gzip/zstd 魔数（fetch 未解压的罕见编码）→ 保留原 `Content-Encoding` 透传
- 客户端始终收到 identity 或真实压缩流，头与 body 永不背离

## 3. 视觉模型调用

两种协议，问答式配置：

- **openai**：`POST {baseUrl}/chat/completions`，messages 含 `image_url`（data URI）。兼容一切 OpenAI 风格端点（不绑定厂商）
- **anthropic**：`POST {baseUrl}/v1/messages`，base64 图片块，`x-api-key` + `anthropic-version` 头

URL 规整：baseUrl 以 `/chat/completions`（或 `/messages`）结尾则原样用；以 `/v1` 结尾则补 `/messages`；否则拼接。maxTokens 默认 4096（描述宁长勿缺）。超时默认 30s。

## 4. 配置

`~/.config/vision-relay/config.json`（XDG，写入 0600；`VISION_RELAY_CONFIG_DIR` 可覆盖用于测试）：

```json
{
  "vision": {
    "type": "openai",
    "baseUrl": "https://your-vision-endpoint/v1",
    "apiKey": "…",
    "model": "your-vision-model",
    "maxTokens": 4096,
    "prompt": "（默认结构化描述：图片类型/核心内容/详细描述/编码助手需关注）",
    "timeoutMs": 30000,
    "targetImageBytes": 5242880,
    "maxImageEdge": 8000,
    "maxImageBytes": 104857600
  },
  "hook": { "enabled": true, "maxImages": 4 }
}
```

`question` 参数（MCP 工具 / 命令传入）优先于默认 prompt。

### 大图自动压缩（不拒绝，先压再送）

真正的瓶颈是视觉 API 自身的限制（Anthropic ~5MB、OpenAI 20MB、多数国产端点 ~10MB，长边像素普遍 ~8000px），一刀切拒绝会把大截图直接挡在门外。策略：

| 配置 | 默认 | 行为 |
|------|------|------|
| `vision.targetImageBytes` | 5MB | 超过则自动压缩（对齐最严格的 API） |
| `vision.maxImageEdge` | 8000px | 长边超限等比缩小（长截图常见超限点），用 IHDR 免解码探测 |
| `vision.maxImageBytes` | 100MB | 硬上限（防 OOM），压缩后仍超才拒绝，报错提示可配置 |

压缩管线（jimp，纯 JS 无原生依赖）：白底合成（防透明区变黑）-> 长边约束 -> JPEG q85；仍超目标则质量阶梯降级（85->60->40->20），最低档仍超则分辨率减半后回升画质重试（下限 128px），尽力而为而非失败。jimp 解不了的格式（svg 等）原样送出由 API 决定。未超限的图片字节级透传，不做任何转码。

### 防"抢跑"设计（避免编码模型不调工具就猜图）

三处文案互相配合，把编码模型的行为约束成"先识别、后回答"：

| 位置 | 约束 |
|------|------|
| MCP 工具描述 | "必须先调用本工具，严禁凭文件名或上下文猜测图片内容" |
| /vision 命令模板 | **先** `vision-relay describe`（或 MCP）→ **再**回答；禁止猜图 |
| hook 注入文案 | 成功时标注"已识别，无需再调用 vision_describe"；失败时提示可用工具重试 |

默认识别 prompt 为结构化输出（图片类型 / 核心内容 / 详细描述 / 编码助手需关注），报错截图要求逐字全文转录含错误码与行号。

## 5. CLI 与斜杠命令

| 命令 | 功能 |
|------|------|
| `vision-relay init` | 问答式 TUI：协议 → baseUrl → 模型 → 密钥 → maxTokens → 立即测试连接 → 保存 → 顺势 setup |
| `vision-relay model` | 引导替换视觉模型：只换模型名 / 换供应商；每步回车跳过保留现值；变更预览后保存，可选测试；不触发接线 |
| `vision-relay setup` | 自动接线 + **覆盖更新** `/vision` 等命令模板 |
| `vision-relay describe <图> [-q 问题]` | 同步识别，stdout 输出描述（`/vision` 优先 Bash 调用） |
| `vision-relay test` | 发 1x1 测试图到视觉模型，验证连通/鉴权/响应非空 |
| `vision-relay doctor` | 配置完整性 + 终端接线状态 |
| `vision-relay mcp` | stdio MCP server（被终端拉起，非守护） |
| `vision-relay hook` | Claude Code UserPromptSubmit 处理器（读 stdin JSON） |
| `vision-relay claude [-q] [-c]` | 会话包装：临时本机改写后启动 Claude；`-q` 静默模式不输出诊断信息；`-c` 继续上一个会话 |

### 替换视觉模型（`model`）

已有配置只想换视觉模型时不重跑 `init`（避免重复接线询问）：

1. 展示当前模型摘要（协议 / Base URL / 模型，apiKey 打码）
2. 三选一：**只换模型名** / **换供应商（协议/URL/密钥/模型整组）** / **退出**
3. 每步默认现值，回车即跳过；换协议时 URL/模型默认给出新协议推荐值（`claude-sonnet-5` / `gpt-4o-mini`）
4. 空白输入在 `applyVisionPatch` 中视为跳过；无变更不写盘
5. 变更预览（`formatVisionDiff`，apiKey 打码）→ 确认保存 → 可选测试连接（可跳过）

纯逻辑（`model-swap.ts`：`applyVisionPatch` / `formatVisionDiff` / `maskApiKey` / `recommendedModel`）与向导流程（`tui.ts` `swapModelWizard`，mock `@clack/prompts` 脚本化交互）均有单测。

### Claude CLI 斜杠命令

| 命令 | 说明 |
|------|------|
| `/vision <图片路径> <问题>` | **两段式**：先 `describe` 识别，再据描述回答 |
| `/vision-config` | 引导配置视觉模型（支持 npx 兜底） |
| `/vision-doctor` | 诊断配置与接线状态 |

### setup 自动接线明细

| 终端 | 写入 |
|------|------|
| Claude Code | `~/.claude/settings.json` hooks.UserPromptSubmit；`claude mcp add -s user`；`~/.claude/commands/vision*.md` |
| Codex | `~/.codex/config.toml` `[mcp_servers.vision-relay]`；`~/.codex/skills/vision/SKILL.md`（skill 机制）；`~/.codex/hooks.json` |
| opencode | `~/.config/opencode/opencode.json` mcp.local；`~/.config/opencode/command/vision.md` |
| Cursor | `~/.cursor/mcp.json` mcpServers（无 hook / 命令，仅 MCP） |

若全局无 `vision-relay` 命令，自动改用 `npx -y vision-relay`。

## 6. 失败策略

- hook：**永不崩溃**——全局 try/catch 兜底，任何内部错误静默降级返回 null
- hook 单图失败不阻塞——注入失败提示 + 可用工具重试，exit 0
- hook 多图**并行**识别（Promise.allSettled），总耗时 = 最慢一张，不超过 hook 超时
- MCP：返回 `isError: true` 的 tool result，由 agent 决定后续
- MCP 工具名校验：未知工具名返回 JSON-RPC 错误
- 多图（hook）：默认上限 4 张，可配 `hook.maxImages`

## 7. 测试

### 单元测试（118 例，Vitest）

| 模块 | 覆盖 |
|------|------|
| images | 图片引用提取、mediaType、pngDimensions |
| config | 默认值合并、校验、读写往返、0600；旧 `proxy` 字段加载时丢弃 |
| vision | URL 规整、请求体、响应提取、HTTP 错误 |
| hook | 正常/无图/失败隔离/并行/损坏配置不崩 |
| mcp | 工具名校验、tools/list、缺参 isError |
| prepare | 压缩/长边/硬上限 |
| describe-cli | stdout 输出、question 透传、缺图 exit 1 |
| setup | Cursor MCP；**命令模板覆盖更新**含 describe 两段式 |
| model-swap | 补丁跳过语义、diff 只列变更且打码、协议推荐模型、不可变性 |
| tui（swapModelWizard） | mock `@clack/prompts` 脚本化：只换模型名 / 跳过不保存 / 换供应商整组 / 密钥跳过 / 拒绝保存 / 首步退出 |

### 集成冒烟

- 本地假视觉服务并行计时
- 损坏配置静默 exit 0
- 错误工具名 JSON-RPC error

### 真模型回归（mimo-v2.5 / token-plan，2026-08-21）

- `vision-relay test` openai ✓
- `vision-relay describe <图>` 结构化描述 ✓
- `vision-relay describe <图> -q` 按问题简答 ✓
- MCP `vision_describe` + question ✓
- hook / 粘贴 image-cache / 大图压缩 ✓（既有记录）

### 安全检查

- `.env.local` 未入 npm 包 ✓
- 配置文件 0600 ✓
- API Key 不出现在日志 ✓

## 8. 里程碑

| 阶段 | 内容 | 状态 |
|------|------|------|
| M1 | 配置 + 视觉客户端（两协议）+ TUI init/test | ✅ 完成 |
| M2 | MCP server + Claude Code hook + 三终端 setup + doctor | ✅ 完成 |
| M3 | 防抢跑文案 + 大图自动压缩 + Claude Code plugin 打包 + 斜杠命令 + 真模型 E2E | ✅ 完成 |
| M4 | 命令优先两段式（`describe` + `/vision`）+ 删除代理 | ✅ 完成 |
| M5 | 会话包装 `vision-relay claude` + `--quiet` 静默模式 | ✅ 完成 |
| 后续 | 多视觉模型路由、Web UI | 按需 |

## 9. 命令优先两段式（主路径）

用户显式 `/vision <图> <问题>` 时，编码模型**不得先猜图**，必须：

1. **先**用视觉模型拿到文字（优先 shell：`vision-relay describe …`；备选 MCP `vision_describe`）
2. **再**仅依据描述回答 / 改代码

```
/vision ./err.png 这个报错怎么修
        │
        ├─ 1) Bash: vision-relay describe ./err.png -q "这个报错怎么修"
        │         → stdout 纯文本描述
        └─ 2) 编码模型读描述 → 回答用户
```

| 能力 | 说明 |
|------|------|
| `vision-relay describe <图> [-q 问题]` | 同步识别，stdout 输出描述；命令模板优先要求跑它 |
| `/vision` 斜杠命令 | 强制两段式；setup 每次覆盖更新模板 |
| MCP `vision_describe` | Cursor / 无 shell 场景备选；工具描述同样禁止抢跑 |
| hook | 仍处理 prompt 中的路径/URL 与 Claude image-cache 粘贴图；与命令互补 |
