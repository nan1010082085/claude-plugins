# vault-sync-relay E2E 手册（真实环境）

自动化测试之外的人工验收 checklist。每项在真实机器上执行并勾选。

- [x] **1. 临时工作区全链路**：造两个项目（其一为无标记手工主页），跑构建产物 `node packages/vault-sync/dist/index.js --check --work-root <tmp>/work --vault-root <tmp>/vault` 与全量同步；二次同步输出 `已应用 0 项`；手工主页逐字节不变、软链接补齐。
- [x] **2. 本机 Vault 只读检查**：`node packages/vault-sync/dist/index.js --check --work-root ~/work --vault-root ~/work/vault --json`，核对 `claude-plugins` 报「手工主页」、`vault/projects/node_modules` 等历史条目未被触碰、退出码 0。
- [x] **3. 与旧脚本对比**：旧 `~/.local/bin/vault-sync --check` 的未同步清单与新 CLI 报告一致；对报错链的项目确认新 CLI 报出「错链/断链」而旧脚本漏报。
- [x] **4. 并发安全**：同时开两个终端跑全量同步，确认无损坏、无报错，主页标记恰一对。
- [x] **5. 切换 PATH**：`npm i -g vault-sync-relay`（或 PATH 指向 dist），`which vault-sync` 指向新版后跑 `vault-sync --check` 正常。

## 接入验收（2026-12-02 追加）

- [x] **6. MCP 三入口同构**：同一夹具下 `vault-sync --check --json`、MCP `vault_sync_check`、DSH 引擎 `status().report` 三份报告深相等（自动化断言 + 实机对比）。
- [x] **7. 宿主接线**：`vault-sync setup` 在真实机器幂等（四项全部 skipped）；`claude mcp list` 显示 `vault-sync ✔ Connected`；Codex `config.toml` 含 `[mcp_servers.vault-sync]`；双宿主 skill 就位。
- [x] **8. 畸形输入不杀进程**：MCP 入口对 null 行/非字符串 method/非 JSON 行免疫，后续请求正常应答。
- [x] **9. DSH 插件**：`dsh-vault-sync` 11 项 node --test 全绿，`dsh plugin --profile web ls` 可见 0.1.0。
