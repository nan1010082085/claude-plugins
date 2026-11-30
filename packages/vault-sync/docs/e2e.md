# vault-sync-relay E2E 手册（真实环境）

自动化测试之外的人工验收 checklist。每项在真实机器上执行并勾选。

- [x] **1. 临时工作区全链路**：造两个项目（其一为无标记手工主页），跑构建产物 `node packages/vault-sync/dist/index.js --check --work-root <tmp>/work --vault-root <tmp>/vault` 与全量同步；二次同步输出 `已应用 0 项`；手工主页逐字节不变、软链接补齐。
- [x] **2. 本机 Vault 只读检查**：`node packages/vault-sync/dist/index.js --check --work-root ~/work --vault-root ~/work/vault --json`，核对 `claude-plugins` 报「手工主页」、`vault/projects/node_modules` 等历史条目未被触碰、退出码 0。
- [x] **3. 与旧脚本对比**：旧 `~/.local/bin/vault-sync --check` 的未同步清单与新 CLI 报告一致；对报错链的项目确认新 CLI 报出「错链/断链」而旧脚本漏报。
- [x] **4. 并发安全**：同时开两个终端跑全量同步，确认无损坏、无报错，主页标记恰一对。
- [x] **5. 切换 PATH**：`npm i -g vault-sync-relay`（或 PATH 指向 dist），`which vault-sync` 指向新版后跑 `vault-sync --check` 正常。
