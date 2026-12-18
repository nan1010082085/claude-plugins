# vision-relay

**为无视觉能力的编码模型中转图片理解。**
当前版本：**0.15.1**（[npm](https://www.npmjs.com/package/vision-relay)）

编码模型（DeepSeek、GLM、Qwen 等）看不了图时，先用你配置的**视觉模型**出文字，再交给编码模型改代码。

支持 **Claude Code / Codex / Pi / Gemini CLI / opencode / Cursor / Antigravity**，各端机制不同（先装 CLI，`setup` 只接线已安装终端，每条写入都是宿主真实读取的位置）：

| 通道 | Claude Code | Codex | Pi | Gemini CLI | opencode | Cursor | Antigravity |
|------|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| 命令/skill | ✓ `/vision` | ✓ `$vision`（skill） | ✓ `/skill:vision` | ✓ skill | ✓ `/vision` | ✗ 无斜杠命令 | — 原生多模态无需中转 |
| MCP `vision_describe` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ 唯一通道 | — |
| UserPromptSubmit hook | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | — |
| 会话包装（贴图改写） | ✓ `vision-relay claude` | ✓ `vision-relay codex` | ✓ 通用 `wrap` | ✓ 通用 `wrap` | ✓ 通用 `wrap` | ✓ 通用 `wrap` | — |

任意 agent（Pi / Gemini CLI / opencode / 自研等）没有专属快捷命令时，直接 `vision-relay <agent> [args...]`
（如 `vr opencode`）即可包裹启动：自动解析已配置上游并注入 `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`
指向本机改写代理；也可用 `vision-relay wrap --upstream <编码上游URL> -- <command>` 显式指定（详见下文「通用包裹」）。

Antigravity（`agy`）宿主侧是 Gemini 4 **原生多模态，不需要 vision 中转**；真实关系是反向的——登录后的 `agy` 可以当**免费视觉引擎**（市场同款用法）。`setup` 对它只检测、不写配置。

---

## 快速开始

```bash
npm install -g vision-relay
vision-relay init          # 配置视觉模型（协议 / URL / Key / 模型名）
vision-relay model         # 替换视觉模型（只换模型名 / 换供应商，每步可跳过）
vision-relay setup         # 接线（一键确认；只接线本地 CLI 真实安装的终端）
vision-relay setup --all   # 不询问，配置所有已检测到的终端（CLI 不存在则不写配置）
vision-relay doctor        # 检查配置与接线状态
```

Claude Code 也可通过插件市场安装：

```
/plugin marketplace add nan1010082085/claude-plugins
/plugin install vision-relay@claude-plugins
```

然后仍建议跑一次 `vision-relay init` + `setup`。

---

## 用法怎么选

| 场景 | 怎么做 | 终端 |
|------|--------|------|
| **推荐** 有文件路径 | `/vision ./a.png 报错怎么修` | Claude / Codex / opencode |
| 图在系统剪贴板（截图后） | `/vision clipboard 屏幕上写了什么` | 同上；**不要**把图贴进对话框 |
| 最近落盘的附件 | `/vision recent …` | Claude image-cache / Codex attachments |
| Cursor / 无斜杠命令 | 让 Agent 调 MCP `vision_describe` | Cursor 等 |
| Claude **对话里粘贴/拖图** | `vision-relay claude` 再开对话 | **仅 Claude Code CLI** |
| Codex **对话里粘贴/拖图** | `vision-relay codex` 再开对话（或 `codex -i 图片`） | Codex CLI |
| 其他 agent 对话里贴图 | `vision-relay <agent>` 直接启动（如 `vr opencode`）；或 `vr wrap --upstream <URL> -- <agent...>` | Pi / Gemini / opencode / 自研等 |

**硬限制：** 无包装时，禁止在对话里粘贴/拖图（Claude → 400；Codex 视客户端/模型而定，不带包装仍建议走路径）。不走包装时一律用 `/vision` + 路径 / `clipboard` / `recent` 纯文本参数。

---

## 各 CLI 里怎么用我们的 vision

| CLI | 装到哪（setup 自动写入） | 会话里怎么用 |
|-----|--------------------------|--------------|
| **Claude Code** | `~/.claude/commands/vision.md` + settings hook + `~/.claude.json` MCP | `/vision ./a.png 报错怎么修`；贴图请走 `vision-relay claude` 包装 |
| **Codex** | `~/.codex/skills/vision/SKILL.md` + `config.toml [mcp_servers.*]` + `hooks.json` | `$vision ./a.png 报错怎么修`（skill 语法 `$name`）；贴图请走 `vision-relay codex` 包装 |
| **Pi** | `~/.pi/agent/mcp.json` + 共享 skill `~/.agents/skills/vision/` | `/skill:vision ./a.png 报错怎么修`；或让模型调 MCP `vision_describe` |
| **Gemini CLI** | `~/.gemini/settings.json` mcpServers + `~/.gemini/skills/vision/` | 描述触发 skill（activate_skill）/ 手动给整段指令；或 MCP `vision_describe` |
| **opencode** | `~/.config/opencode/command/vision.md` + `opencode.json` mcp + 共享 skill | `/vision ./a.png 报错怎么修` |
| **Cursor** | `~/.cursor/mcp.json`（唯一通道，无斜杠命令） | 让 Agent 调 MCP `vision_describe` |
| **Copilot CLI 等** | 共享 skill `~/.agents/skills/vision/`（`~/.agents/skills` 为跨运行时目录，写一次多端生效） | `/vision` / 对应 skill 调用 |
| **Antigravity (`agy`)** | 不写入（Gemini 4 原生多模态） | 不需要中转；反过来 `agy` 登录后可当免费视觉引擎 |

## 推荐：`/vision` 两段式

```
/vision ./screenshots/error.png 这个报错是什么原因
/vision clipboard 屏幕上的错误是什么
/vision recent 最近一张图里有什么
/vision "#1" 图片内容          # 仅 Claude：读 image-cache，勿再附图
```

Agent 必须：

1. 跑 `vision-relay describe "<图>" -q "<问题>"`（或 MCP `vision_describe`）
2. **只根据返回文字**回答 / 改代码，禁止猜图

Codex 侧以 **skill** 形式安装（`~/.codex/skills/vision/SKILL.md`），**调用语法是 `$vision`**（Codex skill 用 `$name`，`/` 弹窗里选 skill 亦可），参数写法相同。旧版写入的 `~/.codex/prompts/vision.md` 已失效，`setup` 会自动清理。

### 终端 CLI

```bash
vision-relay describe ./a.png -q "逐字转录报错"
vision-relay describe clipboard -q "报错全文"
vision-relay describe recent -q "这张图是什么"
vision-relay describe "#1" -q "图片内容"
```

`<图>`：`路径` | `URL` | `clipboard` | `recent` | `#N` / `[Image #N]`

---

## Claude 对话内粘贴：`vision-relay claude`

仅当你必须在 Claude Code **输入框里粘贴/拖图**，且编码上游是纯文本模型：

```bash
vision-relay claude          # 可跟原有参数，如 -c
vision-relay claude -q       # 静默模式：不输出启动诊断信息
vision-relay claude -q -c    # 静默 + 继续上一个会话
```

- 用 `--settings` 固定路径文件（`~/.config/vision-relay/session-settings.json`）覆盖 `ANTHROPIC_BASE_URL` → 本机代理
- **不碰** `~/.claude/settings.json`，与 cc-switch 互不干扰
- 编码上游支持本机地址：cc-switch 聚合模式（`127.0.0.1:15721` 等本地代理）直接兼容；启动前探测上游可达性，旧代理残留/代理未启动会快速报错
- 固定路径只需信任一次（首次弹确认，后续不再提示）
- 有图：视觉模型识别 → 文字再转发编码上游
- 无图：原样透传编码上游
- Hook / MCP / 记忆等本地能力不受影响
- 退出 Claude 后改写停止
- `-q, --quiet`：静默模式，不输出启动诊断信息（减少终端缓冲区占用）

`vision-relay doctor` 里有「会话包装」检查项。

---

## Codex 对话内粘贴：`vision-relay codex`

```bash
vision-relay codex            # 交互式 Codex（可跟原有参数，如 exec / -i 图片）
vision-relay codex -q         # 静默模式：不输出启动诊断信息
vision-relay codex exec -i ./a.png "这个报错怎么修"
vision-relay codex --upstream http://127.0.0.1:15721/v1   # 显式指定编码上游
```

- 用一组临时 `-c` 覆盖把 Codex 的 `model_provider` 指到本机会话代理：`base_url=代理`、`supports_websockets=false`（避免默认 7 次 WebSocket 退避 ~7.5s）、认证沿用原 provider
- **不写** `~/.codex/config.toml`，退出 Codex 后改写停止
- 编码上游解析顺序：`--upstream` → `OPENAI_BASE_URL` → `~/.codex/config.toml` 的 `openai_base_url` 或 `[model_providers.<id>].base_url` → `https://api.openai.com/v1`；支持 cc-switch 聚合模式本机地址
- 代理拦截 `POST /responses`（Responses API）：剥离 `input_image` 图片块（含 zstd/gzip 压缩请求体）→ 视觉模型识别 → 描述注入 `instructions` → 转发原上游；无图请求原样透传
- 退出 Codex 后改写停止

---

## 通用包裹：`vision-relay <agent>` / `vision-relay wrap`（无快捷命令时）

**直接包裹任意已配置 agent（推荐）**：所有非内置子命令都会按 `<agent>` 处理：

```bash
vision-relay opencode            # = 包装启动 opencode（自动解析其编码上游）
vision-relay pi
vision-relay gemini --sandbox
vision-relay my-agent --flag     # 任何可执行命令/路径
```

自动解析编码上游的顺序：
1. agent 专属环境变量（gemini → `GOOGLE_GEMINI_BASE_URL`）
2. agent 配置文件（opencode → `~/.config/opencode/opencode.json[c]` 里 `provider.*.options.baseURL`）
3. 通用环境变量：`OPENAI_BASE_URL` → `ANTHROPIC_BASE_URL` → `OPENAI_API_BASE` → `ANTHROPIC_API_BASE`
4. 找不到则报错并提示改用显式 `wrap`

启动时给子进程注入 `ANTHROPIC_BASE_URL`、`OPENAI_BASE_URL`（gemini 另加 `GOOGLE_GEMINI_BASE_URL`）指向本机代理；不写任何磁盘配置，退出即停。
注意：这要求 agent 读取上述环境变量作为编码上游；若 agent 只认配置文件或 `--base-url` 参数，用下面显式 `wrap`。

**显式包裹（自定上游 / 端口 / 环境变量）**：

```bash
vision-relay wrap --upstream http://127.0.0.1:15721 -- opencode
vision-relay wrap --upstream https://api.example.com --env GEMINI_API_BASE -- gemini
vision-relay wrap --upstream <编码上游URL> --port 18080 -q -- <agent> --base-url http://127.0.0.1:18080
```

- 启动本机会话代理（同一套改写：Anthropic `/messages`、OpenAI `/chat/completions`、Responses `/responses` 都支持）
- 默认注入 `ANTHROPIC_BASE_URL`、`OPENAI_BASE_URL` = 代理根 URL；`--env VAR` 可追加其它环境变量名（逗号分隔可多个）
- 若 agent 不读环境变量、只能传 `--base-url` 参数：加 `--port 18080` 固定代理端口，再把参数指向 `http://127.0.0.1:18080`
- `--upstream` 是编码上游 base（代理按原请求路径转发，自动避免与上游 `/v1` 前缀重复拼接）
- 不写任何磁盘配置；被包裹进程退出即停
- `-q, --quiet` 静默诊断信息

---

## MCP `vision_describe`

| 参数 | 说明 |
|------|------|
| `path` | 本地路径，或 `clipboard` / `recent` / `#1` |
| `url` | 图片 URL |
| `source` | 可选，同 path 别名 |
| `question` | 强烈建议：针对图的问题 |
| `image_data` | base64（一般不推荐） |

必须先调工具再回答。Cursor 主通道。

---

## CLI 一览

| 命令 | 说明 |
|------|------|
| `init` | 配置视觉模型并测连通 |
| `model` | 引导替换视觉模型（只换模型名 / 换供应商），每步可跳过 |
| `setup` | 接线已安装终端（先查 CLI）；**覆盖更新** `/vision` 模板；Codex 装 skill 并清理失效 prompts 残留 |
| `describe <图> [-q 问题]` | 同步识别，stdout 输出描述 |
| `claude` | 会话包装启动 Claude（粘贴改写，不写 settings） |
| `codex` | 会话包装启动 Codex（粘贴改写，不写 config.toml；`-q` / `--upstream <url>`） |
| `wrap` | 显式通用包裹：`--upstream <url> [--port N] [--env VAR]... -- <command> [args...]` |
| `<agent>`（任意非内置命令） | 自动包裹启动已配置 agent（如 `vr opencode`）：解析上游 → 会话改写 → 直接启动 |
| `test` | 1×1 测试图验证视觉 API |
| `doctor` | 三层诊断：CLI 是否安装 → 是否接线 → 通道是否有效 |
| `cleanup [--dry-run]` | 清理**未安装宿主**上的 vision-relay 残留（混合配置只摘条目，宿主自有内容不动） |

斜杠命令：`/vision` · `/vision-config` · `/vision-doctor`
别名：`vr`（等同 `vision-relay`）

---

## 工作原理

```
推荐：
  /vision ./x.png 问题
    → describe / MCP → 视觉模型 → 文字
    → 编码模型只读文字 → 回答

可选（对话内贴图，仅 CLI）：
  vision-relay claude            # Claude Code：本机改写 Image→文字 → 原编码上游
  vision-relay codex             # Codex：本机改写 input_image→文字 → 原编码上游
  vision-relay wrap --upstream <URL> -- <agent...>   # 任意 agent：注入 BASE_URL 环境变量
    → 本机改写 → 原编码上游（透传无图请求）
```

视觉与编码是两条线：视觉读 `~/.config/vision-relay/config.json`；编码仍走你原来的上游（如 cc-switch / Ark）。

### 内联图片查找流程（Hook）

当 Claude Code 的 hook 收到 `[Image #N]` 引用时，按以下顺序查找：

1. **粘贴图落盘（CC ≥2.1.x）**：`<tmp>/claude-<uid>/<cwd 编码>/<session>/images/<N>.png`——提交瞬间写盘，是粘贴当轮唯一可用图源（transcript 要等 hook 结束后才落库）
2. **image-cache 文件（CC ≤2.0.x）**：`~/.claude/image-cache/<session>/<N>.png`（旧版布局，Claude 常清理）
3. **跨 session 缓存**：扫描所有 session 的缓存目录（v0.12.5+）
4. **当前会话 transcript**：从会话 jsonl 中提取 base64 图片数据（hook 结束后落库，供后续轮引用）
5. **全局 transcript 搜索**：扫描所有会话的 transcript（v0.12.5+，支持跨会话引用历史图片）

---

## 配置

`~/.config/vision-relay/config.json`（0600）：

```json
{
  "vision": {
    "type": "openai",
    "baseUrl": "https://your-vision-endpoint/v1",
    "apiKey": "sk-...",
    "model": "your-vision-model",
    "maxTokens": 4096,
    "targetImageBytes": 5242880,
    "maxImageEdge": 8000,
    "maxImageBytes": 104857600
  },
  "hook": { "enabled": true, "maxImages": 4 }
}
```

协议：`openai` 或 `anthropic`，不绑定厂商。

图片：超约 5MB 或长边 8000px 自动压缩；100MB 硬上限。

---

## 边界

| 能力 | 说明 |
|------|------|
| Codex 对话贴图 | 用 `vision-relay codex` 包裹启动即可直接贴图；未包裹时用 `/vision` + 路径/clipboard |
| 无包装时 Claude 贴图 | 仍会 400；请用 `/vision` 或 `vision-relay claude` |
| 无快捷命令的 agent 贴图 | `vision-relay <agent>` 直接包裹（如 `vr opencode`）；只认 `--base-url` 的用 `vr wrap --port N -- ... --base-url http://127.0.0.1:N` |
| hook | 可辅助路径 / image-cache / transcript；**不能单独**破硬 400 |
| 常驻代理 | 已移除；只有会话包装，退出即停 |

## 更新日志

| 版本 | 变更 |
|------|------|
| **0.15.1** | 修复版本探测被 commander 全局 `--version` 截获：`vr codex --version` / `vr claude --version` 之前输出 vision-relay 自己的版本号（如 0.15.0），导致 Orca 等宿主误判 Codex CLI 过旧拒绝启动聊天；现改为直透底层 CLI 版本（不启动会话代理、不探测上游），动态 `vr <agent> --version` 同样透传 |
| **0.15.0** | 会话包装扩展：新增 `vr codex`（临时 `-c` provider 指向本机代理，不写 config.toml；改写 `/responses` 的 `input_image` → 注入 `instructions`；支持 zstd/gzip 请求体；`supports_websockets=false` 避开 7.5s WebSocket 退避）；新增通用 `vr wrap --upstream <URL> -- <cmd>`（注入 `ANTHROPIC_BASE_URL`/`OPENAI_BASE_URL`）；新增 `vr <agent>` 动态分派（任意已配置 agent 直接包裹启动，自动解析 opencode 配置 / gemini 环境变量 / 通用 BASE_URL）；`doctor` 增加 codex 包装与通用包裹检查 |
| **0.14.2** | 兼容 cc-switch 聚合模式：编码上游接受本机地址（此前「本机一票否决」导致 `vr claude` 无法启动）；环路防护收窄为「上游=代理自身端口」精确拦截；启动前新增上游可达性探测（`probeUpstream`），旧代理残留/聚合代理未启动快速报错 |
| **0.13.2** | 修复会话代理 ZstdDecompressionError：`Accept-Encoding` 不再透传客户端声明（固定 `gzip, deflate, br`），回程剥离 `Content-Encoding`/`Content-Length`（fetch 已透明解压，头体错配导致客户端二次解压报错）；gzip 同类崩溃一并修复 |
| **0.13.1** | 修复粘贴图片当轮「未能读取内联图片」：新增 CC ≥2.1.x 粘贴图落盘路径 `<tmp>/claude-<uid>/<cwd 编码>/<session>/images/N.png` 作为查找链第 1 级（CC 2.1.x 不再写 image-cache，且 transcript 晚于 hook 落库） |
| 0.13.0 | 新增 `model` 命令引导替换视觉模型 |
| 0.12.13–0.12.15 | npm README 版本号同步重发（无功能变更；由此确立「先更新 README 再 publish」流程） |
| **0.12.12** | 启动日志增加视觉模型地址和模型名 |
| 0.12.11 | 去除 proxy stderr 回显 |
| 0.12.10 | 图片描述注入 system 字段，避免 UI 回显改写文本 |
| 0.12.9 | 修复 `vr claude` 代理被绕过：用固定路径 `--settings` 文件覆盖，不碰 settings.json，与 cc-switch 互不干扰 |
| 0.12.5 | 跨会话内联图片搜索：image-cache 和 transcript 均支持全局回退 |
| 0.12.4 | Windows spawn .cmd ENOENT 修复 |
| 0.12.3 | Windows spawn 修复 + `vr` 别名 |
| 0.12.2 | 移除 `--settings` 避免启动信任对话框 |
| 0.12.1 | stdin 已关闭时 readStdin 不阻塞 |
| 0.12.0 | Claude Code 版本检测 + hook matcher 自动修复 |
| 0.11.0 | transcript 兜底读取粘贴图，hook 优先本地命令 |
| 0.10.6 | 用户可见识别状态简报 |
| 0.10.2 | 优化 /vision 与 MCP 图源解析 |
| 0.10.1 | 会话包装粘贴改写（claude --settings） |
| 0.9.0 | 命令优先两段式（describe + /vision） |

## 许可

MIT
