# vault-sync CLI 与 DSH 插件设计（评审稿）

用户已确认本轮交付设计，首版 DSH 同时支持对话工具与 Web 设置页。下列包名、接口和默认策略均为提案。

## 同步什么

项目目录保存文档原件。Vault 在 `projects/<项目名>/` 下保存项目主页和指向源文件的软链接。已有 `docs/` 链接后，项目里新写的文档立即可见。需要再次同步的时机是新增项目、增减顶层入口或修正索引。首版采用按需同步。

本机的 `~/.local/bin/vault-sync` 已支持全量、单项目和只读检查。它管理 `docs/`、`README.md`、`CLAUDE.md`、`AGENTS.md`。旧检查把已有目标目录视为已同步，指错的链接也能通过。现有 `claude-plugins/index.md` 同时包含手写说明、深层文档链接和旧脚本追加的链接，因此新版要分别判断软链接是否正确、主页哪些内容允许生成。

## 两个包与一份同步逻辑

- `claude-plugins/packages/vault-sync` 提供 TypeScript 同步逻辑、Node 命令 `vault-sync` 和库入口 `vault-sync/core`。沿用 vision-relay 独立安装 CLI 的方式。CLI 用 Commander 解析参数。
- `dsh-plugins/packages/vault-sync` 提供 Cordis 插件 `dsh-vault-sync`，依赖前一个包的兼容版本。宿主直接导入库入口，安装插件即可使用。Web 客户端只引用宿主 API。
- 核心提供 `plan(config, scope)` 和 `sync(config, scope)`。前者读取目录并列出逐项差异。后者在锁内重新检查，再应用允许的动作。CLI、对话和 Web 共享结果格式，包含范围、各项目的相对路径、动作、原因和计数。例：源项目新增 AGENTS.md 后，三个入口都应报告该链接待创建。

## 用户入口

### 终端

```sh
vault-sync                         # 同步所有符合条件的项目，兼容旧调用
vault-sync claude-plugins          # 只同步这个项目
vault-sync --check                 # 只读，列出所有项目的状态和待执行动作
vault-sync --check claude-plugins --json
```

配置文件为 `$XDG_CONFIG_HOME/vault-sync/config.json`（默认在 `~/.config` 下）。`workRoot` 默认 `~/work`，`vaultRoot` 默认取所选工作区下的 `vault/`，支持配置排除的一级目录名。CLI 可用 `--work-root`、`--vault-root` 单次覆盖，DSH 默认读取同一配置，profile 可显式覆盖。配置中的根目录使用绝对路径。

检查完成返回 0，包括发现待同步项或冲突的情况，延续旧 `--check` 的调用习惯。同步遇到未解决冲突、参数错误或 I/O 错误返回非零。`--json` 将结构化报告写入 stdout，诊断信息走 stderr。

### DSH 对话与 Web 设置页

- **对话**注册 `vault_sync_check` 和 `vault_sync_apply`。例如“检查 claude-plugins 缺哪些文档入口”调用前者，“把这个项目同步到 Vault”调用后者。读操作可省略项目查看全部，写操作须给出项目名或显式 `all: true`，并沿用宿主的写操作权限策略。模型参数仅表达同步范围，根目录由宿主配置决定。
- **设置 → Vault Sync** 显示生效的工作区与 Vault 路径、逐项目状态和冲突原因。打开页面时执行检查，用户可刷新、同步单个项目，或查看全量计划后点击“同步全部”。操作后展示创建、跳过和失败的条目，再刷新状态。
- **接入**沿用现有 DSH 包的 `cordis.patch.yml`、`dsh.bundle.patch` 与 `./client` 导出。对话工具通过 `ctx.tools.register` 注册。Web profile 通过 `ctx.webServer.register` 提供 `GET /api/dsh-vault-sync/status` 和 `POST /api/dsh-vault-sync/sync`，在 `settings.section` 注册页面。两个服务分别按可用性挂载，无 Web 的 profile 仍可用对话工具。卸载时释放注册项。
- HTTP 写入要求本机同源 JSON 请求，路由校验连接地址、Host 和 Origin，拒绝跨站请求。浏览器与模型共用项目名校验和显式全量规则。插件加载时只注册入口。

## 文件与冲突规则

1. **发现项目。** 枚举工作区的一级真实目录，默认排除隐藏目录、配置的 Vault、`node_modules` 和用户排除项。目录名就是稳定的项目 ID，无需 Git 或 package.json。旧脚本扫描到的 `vault/projects/node_modules` 等历史条目保留。输入必须是发现结果中的单个目录名。解析源入口和目标父目录后验证边界，遇到通向项目外的源链接、目标项目目录链接或主页链接时报告冲突。
2. **管理文档链接。** 源入口存在且类型符合预期时创建缺失的链接。旧绝对链接与新相对链接只要解析到同一源就视为正确。遇到同名普通文件、目录、错链或断链时保留现场，报告实际状态与预期目标。源项目已移除的条目自动标记废弃（2026-12-01 用户定：删除只标记不落地）：文件永不删除，状态记 `deprecated`，主页托管段生成「废弃（N）」删除线清单，`counts.deprecated` 供直接统计。每个项目先检查全部入口，有阻塞冲突则跳过该项目，继续处理其他项目。
3. **管理主页。** 新项目创建 `index.md`。标题依次取 README 前五行的一级标题、package.json 的 name、目录名。生成链接时用项目限定的路径，避免多个 README 指向同一笔记。用一对 HTML 注释 `<!-- vault-sync:start -->` 与 `<!-- vault-sync:end -->` 标记生成的链接段。后续只替换这两行之间的内容。已有普通主页缺少标记时报告“手工主页”，允许补齐软链接，保留全文。用户可手动选择一个链接段并加上标记以启用维护。重复或残缺的标记视为冲突。
4. **重复和并发执行。** CLI 与 DSH 按同一 Vault 使用跨进程写锁。持锁后重新计算计划。主页写入采用同目录临时文件和原子替换，写前复核读入的内容。中断后重跑可补齐已完成动作之后的缺项。已一致时返回零变更。只读检查不创建目录、锁或配置。

## 迁移与验收

开发完成后，先用构建产物的明确路径在临时工作区验证独立 CLI，再对本机 Vault 运行只读检查。选择一个已有手工主页的项目核对报告，之后切换 PATH 中的 `vault-sync`。这样可以区分旧脚本与新版命令，也可以在切换前发现旧错链。

- 核心单测覆盖目录筛选、显示名回退、链接等价、同名文件、断链和托管标记。临时目录集成测试验证二次同步零变更、手工主页逐字节保留、并发执行和失败重试。
- CLI 验证旧三种调用、JSON 输出、退出码及检查前后的目录树一致。
- DSH 端到端验收使用临时 profile 与 Vault。通过对话工具和设置页对同一项目执行检查和同步，比较三入口的报告，确认全量预览、冲突展示、插件重载与无 Web profile 的行为。

## 附：0.2.0 扩展（2026-12-02 用户令补齐）

- **对话工具（三入口同构）**：`vault_sync_check`（只读，可省略项目）/ `vault_sync_apply`（写，必须显式 project 或 all:true）。形态两套：stdio MCP server（`vault-sync mcp`，Claude Code / Codex 挂载）与 DSH 插件 `dsh-vault-sync`（`ctx.tools.register` + Web 设置页 `GET /api/dsh-vault-sync/status`、`POST /api/dsh-vault-sync/sync`）。三入口共用同一 `plan`/`sync` 报告格式，验收断言深相等。
- **`vault-sync setup`**：幂等接线宿主——写 `~/.claude.json` mcpServers、`~/.codex/config.toml` `[mcp_servers.vault-sync]`、双宿主 `$vault-sync` skill；只补缺失项，宿主自有配置零触碰。
- **`vsr`**：npm bin 快捷别名，等价 `vault-sync`。
- **MCP 入口加固**：畸形输入（null 行、非字符串 method、非 JSON 行）不得杀进程。
- **DSH 侧实现**：`dsh-plugins/packages/vault-sync`（包名 `dsh-vault-sync`），引擎层 `lib/engine.js` 零宿主依赖可独立测试；路由沿用本机同源围栏；设置页走 `settings.section` 槽位 + 中英词典，配置经 API 读写。
