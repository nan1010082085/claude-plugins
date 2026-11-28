# vision-relay E2E 测试记录

> 日期：2026-08-20 | 环境：macOS (Darwin) | Node v24.15.0 | Claude Code (glm-5.2 / volces)
> 视觉模型：mimo-v2.6-flash（token-plan / xiaomimimo，openai + anthropic 双协议）

## 会话代理压缩头归一（2026-11-28，ZstdDecompressionError 修复）

- [x] 本地集成：上游返回 gzip/zstd 压缩体 + 客户端声明 `gzip, deflate, zstd` → 客户端不再二次解压报错（tests/session-proxy.test.ts 3 例）
- [x] 本地集成：出站 `Accept-Encoding` 固定 `gzip, deflate, br`，不泄漏 zstd
- [ ] 真实环境：`vision-relay claude` 包裹会话，跑此前报 ZstdDecompressionError 的模型（压缩上游），确认可正常对话

## 视觉模型替换（`vision-relay model`，2026-09-23）

- [ ] `vision-relay model` 启动后展示当前摘要（协议/URL/模型，apiKey 打码）
- [ ] 只换模型名：改 `model` 后 diff 只列该字段，保存成功
- [ ] 全部回车跳过：提示"无变更，未保存"，config.json 不被改写
- [ ] 换供应商：换协议后 URL/模型默认给出新协议推荐值，整组保存成功
- [ ] 密钥回车跳过：保存后 apiKey 保持原值
- [ ] 变更预览后拒绝保存：config.json 不被改写
- [ ] 首步选"退出"：直接取消，无后续询问
- [ ] 保存后选"立即测试"：真模型连通（或跳过测试后 `vision-relay test` 通过）
- [ ] 替换后 `/vision` / hook 链路仍正常（换模型不影响接线）

## 环境验证

- [x] `vision-relay init` 问答式配置 + 测试连接通过
- [x] `vision-relay setup --all` 检测到 Claude Code，接线成功
- [x] `vision-relay doctor` 全绿（配置完整、Claude Code 已接线）
- [x] `vision-relay test` openai 协议通过（"这张测试图是红色的"）
- [x] `vision-relay test` anthropic 协议通过（"这张测试图是红色"）

## Hook 链路

- [x] 模拟 Claude Code stdin JSON 格式，真实截图（Figma 官网 452KB）→ 结构化描述注入（1400+ 字符，页面文案全文转录）
- [x] 无图片 prompt → 静默返回，无副作用
- [x] 损坏配置 → 静默跳过，不阻塞会话
- [x] 多图并行识别（2 张 800ms 假图总耗时 0.92s）
- [x] stdin 含 inline base64 图片（images 字段）→ 直接识别
- [x] stdin 含 data URI 图片（content 字段）→ 直接识别
- [x] stdin 有 inline 图片时优先于路径扫描

- [x] `[Image #N]` + 真实路径 -> 一起识别
- [x] `[Pasted text #N]` 也触发提示
- [x] **粘贴图片直读**：stdin `session_id` + `[Image #1]` -> 读 `~/.claude/image-cache/<session_id>/1.png` 识别注入（2026-08-21 真模型验证，返回完整结构化描述）
- [x] **粘贴图片直读（CC ≥2.1.x 布局）**：stdin `session_id` + `[Image #N]` -> 读 `<tmp>/claude-<uid>/<cwd 编码>/<session>/images/N.png` 识别注入（2026-10-27 真模型验证：模拟 hook 时刻 transcript 无图、image-cache 缺失，从落盘路径命中 20.png 返回完整描述。背景：CC 2.1.x 不再写 image-cache，且 transcript 晚于 hook 落库，粘贴当轮必挂「未能读取内联图片」）
- [x] 粘贴图片与路径引用混合 -> 并行识别
- [x] 缓存缺失（session 不存在）-> 降级提示，不再要求另存文件

## MCP 工具链路

- [x] `tools/list` 返回 vision_describe 工具
- [x] `tools/call` + 本地图片 + question → 识别成功（openai 协议）
- [x] `tools/call` + 本地图片 + question → 识别成功（anthropic 协议）
- [x] `tools/call` 缺参数 → isError
- [x] `tools/call` 未知工具名 → JSON-RPC 错误
- [x] 7.7MB 大图（5000x3200）→ 自动压缩后识别成功
- [x] `tools/call` + image_data（base64）→ 识别成功（自动推断 MIME）
- [x] `tools/call` + image_data + media_type → 识别成功

## 真端到端（Claude Code 无头会话）

- [x] `claude -p "用 vision_describe 工具看看 xxx.png" --allowedTools mcp__vision-relay__vision_describe`
  - 编码模型 glm-5.2 自主调用 vision_describe 工具
  - 正确回答："Figma 官网，Cookie 弹窗在右下角黑色圆角区域"

## 会话包装（vision-relay claude）

- [x] `vision-relay claude -p "hello"` → 正常启动，输出诊断信息
- [x] `vision-relay claude -q -p "hello"` → 静默模式，无诊断信息输出
- [x] `vision-relay claude -q -c` → 静默模式 + 继续上一个会话

## 斜杠命令

- [x] `/vision` 无参数 → 提醒提供图片路径
- [x] `/vision-config` → 引导运行 vision-relay init
- [x] `/vision-doctor` → 引导运行 vision-relay doctor
- [x] **v0.9.0** `/vision` 模板两段式：优先 `vision-relay describe`，再据描述回答（Claude / Codex / opencode 已 setup 覆盖）

## CLI describe（v0.9.0 真模型）

- [x] `vision-relay describe <图>` → 结构化描述（mimo-v2.6-flash）
- [x] `vision-relay describe <图> -q "..."` → 按问题简答
- [x] 缺参 / 路径不存在 → exit 1
- [x] `vision-relay test` openai 连通 ✓

## 安全

- [x] `.env.local`（测试凭证）未入 npm 包（npm pack 验证）
- [x] 配置文件权限 0600
- [x] API Key 不出现在日志/输出

## Codex 接线

- [x] MCP server 配置 → `~/.codex/config.toml` `[mcp_servers.vision-relay]`
- [x] UserPromptSubmit hook → `~/.codex/hooks.json`
- [x] /vision 命令 → `~/.codex/prompts/vision.md`
- [x] `setupCodex()` 自动添加 hook 配置
- [x] `doctor` 检查 Codex hook 接线状态

## 版本发布

| 版本 | 变更 |
|------|------|
| 0.1.0 | 初始实现：配置 + 视觉客户端 + hook + MCP + TUI |
| 0.1.1 | Claude Code plugin 打包 + 防抢跑文案 + 函数式重构 |
| 0.1.2 | 代码审查修复：hook 并行 / 配置损坏不崩 / MCP 工具名校验 / 图片大小上限 |
| 0.1.3 | 大图自动压缩（替换一刀切限制） |
| 0.1.4 | 新增 /vision-config 斜杠命令 |
| 0.1.5 | 新增 /vision-doctor 斜杠命令 + 重写 README |
| 0.2.1 | Codex 接线：setupCodex() 添加 UserPromptSubmit hook + MCP server + /vision 命令 |
| 0.3.0 | 粘贴图片直读：`[Image #N]` 映射 image-cache/<session_id>/N.png，用户粘贴即用 |
| 0.4.0 | Cursor 接线：setupCursor() 写 ~/.cursor/mcp.json（MCP 通道，无 hook） |
| 0.5.0 | test/doctor 诊断输出增强 |
| 0.9.0 | **命令优先**：`describe` CLI + `/vision` 两段式；删除出口劫持代理；setup 覆盖更新命令模板；npm 发布 |
| 0.9.1 | 文档同步：README / design / e2e 与命令优先架构对齐 |
| 0.10.0 | **`vision-relay claude` 会话包装**：临时本机改写粘贴 Image→文字；不写 settings；doctor 会话检查；SSRF/环路加固 |
| 0.10.1 | 修复：用 `claude --settings` 覆盖 BASE_URL（settings.env 会盖掉进程环境）；拖图/粘贴同为 Image block |
| 0.10.2 | 优化 `/vision` + MCP：支持 clipboard / recent / #N；命令模板强调勿附图、两段式更可执行 |
| 0.10.2-docs | README / design 用法重写：场景对照表、双模型说明、Codex/Claude 边界 |
| 0.10.3 | 修复 setup 多选：默认全选 + required；空选回退；Windows/Git Bash 终端检测增强 |
| 0.10.4 | 修复 `vision-relay claude`：Windows 上改用临时 settings 文件，避免 Invalid JSON provided to --settings |
| 0.10.5 | Windows/mac 双端接线：USERPROFILE 主目录、hook 用 cmd /c、直写 ~/.claude.json MCP、Windows 跳过多选改一键确认 |
| 0.10.6 | 识别完成时用户可见简报：hook `systemMessage`、MCP/describe 结果头、会话改写 stderr、/vision 要求先告知用户 |
| 0.13.0 | 新增 `--quiet` 选项：静默模式不输出启动诊断信息，减少终端缓冲区占用 |

## 用法验收清单（0.10.2）

- [ ] `vision-relay doctor` 配置 + 接线 + 会话包装节可读
- [ ] `/vision ./x.png …` 走 describe / MCP，不附图
- [ ] `/vision clipboard …`（先截图到剪贴板）
- [ ] MCP `path=recent` / `path=#1`（有缓存时）
- [ ] `vision-relay claude` 后粘贴不再 400（Claude CLI）；退出后 settings 未改
- [ ] Codex：确认用 `/prompts:vision` + 路径/clipboard，不在输入框附图
