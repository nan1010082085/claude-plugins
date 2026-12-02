# vault-sync-relay

把本地项目文档软链接进 Obsidian Vault：项目目录保存文档原件，Vault 在 `projects/<项目名>/` 下保存项目主页和指向源文件的软链接。`docs/` 链好之后项目里新写的文档立即可见；需要再次同步的时机是新增项目、增减顶层入口或修正索引。

当前版本：**0.2.0**

## 安装

```bash
npm install -g vault-sync-relay
```

## 用法

```bash
vault-sync init                    # 问答式生成配置文件（@clack/prompts）
vault-sync doctor                  # 环境与配置自检（Node/路径/权限/锁/PATH 残留/项目扫描）
vault-sync setup                   # 接线宿主：Claude Code / Codex 的 MCP 与 skill（幂等）
vault-sync mcp                     # stdio MCP server（宿主拉起用，工具 vault_sync_check/apply）
vault-sync                         # 同步所有符合条件的项目
vault-sync claude-plugins          # 只同步这个项目
vault-sync --check                 # 只读，列出所有项目的状态和待执行动作
vault-sync --check claude-plugins --json
```

可选参数：

| 参数 | 说明 |
|------|------|
| `-c, --check` | 只读检查（不创建目录、锁、配置） |
| `init` | 问答式生成 config.json（非交互终端会拒绝并指引） |
| `doctor` | 自检：Node ≥20、workRoot/vaultRoot 可读写、锁目录、PATH 入口（旧脚本残留检测）、项目扫描汇总；有 ❌ 项退出 1 |
| `setup` | 一键接线 Claude Code / Codex：写入 MCP 配置与 `$vault-sync` skill，只补缺失项、幂等 |
| `mcp` | stdio MCP server：`vault_sync_check`（只读计划）/ `vault_sync_apply`（须显式 project 或 all:true） |
| `vsr` | 快捷别名，等价 `vault-sync` |
| `--json` | 结构化报告写入 stdout，诊断走 stderr |
| `--work-root <path>` | 工作区根目录（绝对路径，覆盖配置） |
| `--vault-root <path>` | Vault 根目录（绝对路径，覆盖配置） |

## 配置

`$XDG_CONFIG_HOME/vault-sync/config.json`（默认 `~/.config/vault-sync/config.json`）：

```json
{
  "workRoot": "/Users/you/work",
  "vaultRoot": "/Users/you/work/vault",
  "exclude": ["scratch"]
}
```

- `workRoot` 默认 `~/work`；`vaultRoot` 默认 `<workRoot>/vault`；根目录必须是绝对路径。
- `exclude` 为一级目录名数组；隐藏目录、`node_modules` 与 Vault 自身始终排除。
- 管理的入口固定四个：`docs`（目录）、`README.md`、`CLAUDE.md`、`AGENTS.md`。

## 行为要点

- **链接等价**：旧绝对链接与新相对链接只要解析到同一源即视为正确，不会重复创建。
- **主页**：新项目生成 `index.md`（标题取 README 前五行一级标题 → `package.json` name → 目录名）；`<!-- vault-sync:start -->` / `<!-- vault-sync:end -->` 之间为托管段，只替换该段。无标记的「手工主页」保留全文。
- **冲突**：同名普通文件/目录、错链、断链、残缺标记等保留现场并报告；有冲突的项目整体跳过，其他项目照常。vault 中已有条目（含历史残留）从不删除。
- **废弃标记**：源项目已移除的条目自动标 `deprecated`——文档与链接永不删除（仅清理自身崩溃残留的 `.tmp` 临时文件），主页托管段生成「废弃（N）」删除线清单，`counts.deprecated` 直接统计；源恢复后自动回到正常清单。
- **并发**：按 Vault 跨进程加锁；主页写入用同目录临时文件 + 原子替换，写前复核内容。
- **入口**：CLI 之外，同一核心还提供 `vault-sync-relay/core` 的 `plan(config, scope)` / `sync(config, scope)`，供对话工具与 Web 设置页复用同一报告格式。

## 退出码

| 场景 | 码 |
|------|----|
| `--check` 产出报告（含待同步项或冲突） | 0 |
| 同步无冲突、无失败 | 0 |
| 同步遇未解决冲突、写失败、参数或 I/O 错误 | 1 |

## 报告字段

`--json` 输出 `Plan`（`--check`）或 `SyncResult`（同步）：

- `Plan`：`scope`、`workRoot`、`vaultRoot`、`projects[]`（`project`、`title`、`items[]`、`blocked`）、`counts`
- `PlanItem`：`path`（Vault 相对路径）、`kind`（`project`/`link`/`homepage`）、`status`（`ok`/`todo`/`conflict`/`manual`/`deprecated`）、`action`、`detail`、`source`
- `SyncResult`：`plan`（应用后最终状态）、`applied[]`、`failed[]`
- `counts`：`ok`/`todo`/`conflict`/`manual`/`deprecated` 五态计数，废弃条目可直接统计

## 从旧脚本迁移

旧版 `~/.local/bin/vault-sync`（bash）由本 CLI 取代：

1. 用构建产物的明确路径在临时工作区验证：`node <pkg>/dist/index.js --check --work-root ... --vault-root ...`
2. 对本机 Vault 运行只读检查：`vault-sync --check`，选一个已有手工主页的项目核对报告
3. 确认无误后切换 PATH 中的 `vault-sync`（如 `npm i -g vault-sync-relay` 后移走旧脚本）
