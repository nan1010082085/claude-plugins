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

### 注入通道

| 通道 | 终端 | 机制 | 触发 |
|------|------|------|------|
| **命令** | Claude Code / Codex / opencode | `/vision` → `describe` 优先，备选 MCP | 用户显式（推荐） |
| MCP | 全端含 **Cursor** | `vision_describe`（path/url/clipboard/recent/#N/image_data + question） | agent 按需 |
| 会话包装 | **仅 Claude Code CLI** | `--settings` 覆盖 BASE_URL → 本机改写 | `vision-relay claude` |
| hook | Claude Code（Codex 亦可） | UserPromptSubmit → `vision-relay hook` | 路径/URL/`[Image #N]` |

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

Codex：客户端常在出站前拦截「不支持图像」，包装命令尚未提供。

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
| Codex | `~/.codex/config.toml` `[mcp_servers.vision-relay]`；`~/.codex/prompts/vision.md` |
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
