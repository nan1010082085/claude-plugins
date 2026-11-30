# vault-sync-relay 核心与 CLI 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补完 `packages/vault-sync`（npm 包名 `vault-sync-relay`）的同步核心 `plan`/`sync` 与 `vault-sync` CLI，配三层测试，达到设计稿「迁移与验收」中可切换 PATH 的程度。

**Architecture:** 已有 `src/config.ts`（配置/scope）与 `src/homepage.ts`（主页生成与托管段更新）。新增 `src/core.ts` 作为库入口（`vault-sync-relay/core`）：项目发现 → 逐入口分析链接/主页 → 汇总为共享报告格式；`sync` 在跨进程锁内重算计划后应用允许的动作（原子写主页、建软链接）。`src/index.ts` 用 Commander 包装成 CLI，兼容旧三种调用。

**Tech Stack:** TypeScript（ESM/NodeNext，Node >= 20）、commander、proper-lockfile、vitest。零其他运行时依赖。

**Spec:** `packages/vault-sync/docs/design.md`（评审稿已确认，本计划只覆盖 claude-plugins 仓库的 CLI 包；DSH 插件在 CLI 验证通过后另立计划）

## Global Constraints

- 管理入口固定四个：`docs`（源为目录）、`README.md`、`CLAUDE.md`、`AGENTS.md`（源为普通文件）；主页托管标记 `<!-- vault-sync:start -->` / `<!-- vault-sync:end -->`。
- 配置文件 `$XDG_CONFIG_HOME/vault-sync/config.json`（默认 `~/.config` 下）；`workRoot` 默认 `~/work`，`vaultRoot` 默认 `<workRoot>/vault`；根目录必须绝对路径。
- 报告格式 CLI/对话/Web 共享：`Plan`/`SyncResult`（见 Task 2 接口），路径为 vaultRoot 相对路径、POSIX 分隔符；用户可见文案用中文。
- 退出码：`--check` 只要产出报告一律 0（含待同步项与冲突）；同步遇未解决冲突、写失败、参数错误或 I/O 错误为 1。`--json` 报告走 stdout，诊断走 stderr。
- `plan`（含 `--check`）严格只读：不创建目录、锁、配置文件。
- 链接等价：旧绝对链接与新相对链接只要 realpath 解析到同一源即为正确；新建链接用 `path.relative` 相对目标。永不删除 vault 中的任何条目（含 `vault/projects/node_modules` 等历史残留）。
- 主页写入：同目录临时文件 + `rename` 原子替换，替换前复核目标内容与分析时读入的一致，不一致判失败。
- 冲突（`status='conflict'`）保留现场并阻塞本项目全部写入，但不阻塞其他项目。
- 版本发布不在本计划内（发布需用户明确指令）。

## Review Focus

1. **既有绝对软链接必须判 ok**——否则首次运行会把整个 vault 重写一遍。→ Task 3 测试 `绝对链接与相对链接等价`。
2. **手工主页（含非 UTF-8、CRLF）必须逐字节保留**——只有标记段可被替换。→ Task 1 `updateHomepage` 字节保真测试 + Task 6 集成测试。
3. **`--check`/`plan` 不得留下任何痕迹**——脚本/cron 会反复跑。→ Task 6 `检查不改动目录树`。
4. **CLI 与并发 sync 不得写坏主页**——锁 + 写前复核 + 原子替换三层缺一不可。→ Task 6 `并发 sync 收敛且不损坏主页`。
5. **一个入口冲突不得拖垮别的项目**——跳过本项目、继续其他项目。→ Task 6 `冲突项目跳过、干净项目照常同步`。
6. **scope 注入**（`..`、路径分隔符、未知项目名）必须在任何写入前拒绝。→ Task 1 `parseScope` 测试 + Task 5 未知项目测试。

---

### Task 1: 配置与主页单测补齐（验证既有实现）

**Files:**
- Test: `packages/vault-sync/tests/config.test.ts`
- Test: `packages/vault-sync/tests/homepage.test.ts`
- Modify（仅当测试失败时）: `packages/vault-sync/src/config.ts`、`packages/vault-sync/src/homepage.ts`

**Interfaces:**
- Consumes: 既有 `config.ts` 导出 `Config`、`Scope`、`InputError`、`parseScope`、`directoryName`、`loadConfig`、`validateConfig`、`configPath`；既有 `homepage.ts` 导出 `START`、`END`、`ENTRIES`、`readmeTitle`、`newHomepage`、`updateHomepage`。
- Produces: 测试基线；后续任务沿用上述签名不变。

- [ ] **Step 1: 写 `tests/config.test.ts`**（vitest，`import ... from '../src/config.js'`；通过 `process.env.XDG_CONFIG_HOME = mkdtempSync(...)` 隔离配置路径，用例间恢复）。断言：
  - `loadConfig({ workRoot })`：无配置文件时 `vaultRoot === join(workRoot, 'vault')`；`exclude` 默认 `[]`。
  - `loadConfig` 读取配置文件字段；`overrides` 优先于文件。
  - 相对路径 `workRoot`/`vaultRoot` 抛 `InputError`（消息含 `必须为绝对路径`）。
  - `parseScope({})` → `{ all: true }`；`parseScope({}, { requireExplicit: true })` 抛 `InputError`；`parseScope({ project: 'claude-plugins' })` → `{ project: 'claude-plugins' }`。
  - `parseScope({ project: '..' })`、`parseScope({ project: 'a/b' })`、`parseScope({ project: '.hidden' })`、`parseScope({ project: 'a', all: true })`、`parseScope({ other: 1 })` 均抛 `InputError`。
- [ ] **Step 2: 写 `tests/homepage.test.ts`**（`import ... from '../src/homepage.js'`）。断言：
  - `readmeTitle`：`# 标题`（含前导 BOM、CRLF、`#\t标题`）取到标题；第 6 行起的 `#` 不算；`## 副标题` 不算；无标题返回 `undefined`。
  - `newHomepage('proj', 'A*B', ['README.md'])`：含 `START`/`END` 各一次、标题中 `*` 被转义、链接为 `/projects/proj/README.md`。
  - `updateHomepage`：仅替换标记间内容，标记外字节（含非 UTF-8 的 `0x80` 字节、CRLF 行尾）逐字节不变；段内链接按 `ENTRIES` 重生成。
  - `updateHomepage` 无标记返回 `undefined`；标记重复、标记不独占一行、start 在 end 之后均抛 `InputError`。
- [ ] **Step 3: 运行 `cd packages/vault-sync && pnpm vitest run tests/config.test.ts tests/homepage.test.ts`**

期望：全部 PASS。若失败，按设计稿修正 `src/config.ts`/`src/homepage.ts`（这两文件的行为以设计稿为准），复跑至绿。既有实现原则上不动。

- [ ] **Step 4: Commit**

```bash
git add packages/vault-sync/tests packages/vault-sync/src
git commit -m "test(vault-sync): 补齐 config 与 homepage 单元测试"
```

### Task 2: 核心类型与项目发现

**Files:**
- Create: `packages/vault-sync/src/core.ts`
- Test: `packages/vault-sync/tests/discover.test.ts`

**Interfaces:**
- Consumes: `Config`、`Scope`、`InputError`（`./config.js`）。
- Produces（后续任务与 CLI 依赖，签名锁定）:

```ts
export type ItemKind = 'project' | 'link' | 'homepage'
export type ItemStatus = 'ok' | 'todo' | 'conflict' | 'manual'
export type ItemAction = 'create-link' | 'create-homepage' | 'update-homepage'
export interface PlanItem {
  path: string            // vaultRoot 相对路径，POSIX 分隔符，如 'projects/foo/README.md'
  kind: ItemKind
  status: ItemStatus
  action?: ItemAction     // 仅 status==='todo' 时存在
  detail: string          // 中文原因/实际状态
  source?: string         // 链接类条目的源绝对路径
}
export interface ProjectPlan {
  project: string
  title: string           // 显示名：README 前五行一级标题 → package.json name → 目录名
  items: PlanItem[]
  blocked: boolean        // 任一 item.status==='conflict'
}
export interface Counts { ok: number; todo: number; conflict: number; manual: number }
export interface Plan {
  scope: Scope
  workRoot: string
  vaultRoot: string
  projects: ProjectPlan[]
  counts: Counts
}
export interface SyncResult {
  plan: Plan              // 应用后的最终状态
  applied: string[]       // 本次执行成功的条目 path
  failed: { path: string; error: string }[]
}
export function discoverProjects(config: Config): Promise<string[]>
export function plan(config: Config, scope: Scope): Promise<Plan>
export function sync(config: Config, scope: Scope): Promise<SyncResult>
```

- [ ] **Step 1: 写 `tests/discover.test.ts`**（tmp 目录造 `workRoot`/`vaultRoot` 夹具）。断言 `discoverProjects`：
  - 保留一级**真实目录**（普通目录）；跳过一级普通文件。
  - 默认排除：隐藏目录（`.git` 等）、`node_modules`、`resolve 后等于 vaultRoot 的目录`、`config.exclude` 中的名字。
  - 结果按目录名升序。
  - `plan` 传 `scope={project:'不存在'}` 抛 `InputError`；`workRoot` 不存在时 `plan` 抛 I/O 错误（`code==='ENOENT'`）。
- [ ] **Step 2: 运行确认失败**：`pnpm vitest run tests/discover.test.ts` → FAIL（找不到 `../src/core.js`）。
- [ ] **Step 3: 在 `src/core.ts` 实现类型 + `discoverProjects`**（`readdir(dir, { withFileTypes: true })`，`isDirectory() && !isSymbolicLink()` 才算真实目录）。`plan`/`sync` 先给最小抛错桩（后续任务替换），保证模块可编译。
- [ ] **Step 4: 运行 `pnpm vitest run tests/discover.test.ts` → PASS；`pnpm build` 成功。**
- [ ] **Step 5: Commit**：`git add packages/vault-sync/src/core.ts packages/vault-sync/tests/discover.test.ts && git commit -m "feat(vault-sync): 核心报告类型与项目发现"`

### Task 3: 链接分析

**Files:**
- Modify: `packages/vault-sync/src/core.ts`
- Test: `packages/vault-sync/tests/links.test.ts`

**Interfaces:**
- Consumes: Task 2 类型；`ENTRIES`/`Entry`（`./homepage.js`）。
- Produces: 内部函数 `analyzeLinks(projectDir, vaultProjectDir): Promise<PlanItem[]>`（不导出，经 `plan` 检验）。每个入口一条 item，`kind:'link'`，`path='projects/<project>/<entry>'`，`source` 为源绝对路径。

- [ ] **Step 1: 写 `tests/links.test.ts`**，全部经 `plan(config, { project })` 断言对应 `PlanItem`（用 `items.find(i => i.path.endsWith('README.md'))` 之类定位）。夹具与断言：
  - 源存在、目标不存在 → `status:'todo'`、`action:'create-link'`。
  - 目标为指向同一源的**绝对**软链接 → `ok`；为相对软链接（`../../../<project>/README.md` 形式）→ `ok`（链接等价）。
  - 目标为同名普通文件 → `conflict`，`detail` 含 `同名普通文件`；同名目录 → `conflict`，含 `同名目录`。
  - 目标软链接指向别处 → `conflict`，含 `错链`；目标软链接悬空 → `conflict`，含 `断链`。
  - 源已移除、目标仍在 → `manual`，含 `待人工处理`；源缺、目标也缺 → 不产出该 item。
  - `docs` 源为文件（类型不符）→ `conflict`，含 `源类型`。
  - 源本身是软链接且 realpath 逃出项目目录 → `conflict`，含 `项目外`。
  - `vault/projects/<project>` 本身是软链接 → 产出 `kind:'project'` 的 `conflict` item，`path='projects/<project>'`，且该项目 `blocked===true`。
- [ ] **Step 2: 运行确认失败** → FAIL。
- [ ] **Step 3: 实现 `analyzeLinks`**：对 `ENTRIES` 逐个 `lstat(source)`/`lstat(target)`，按设计稿「文件与冲突规则 §2」分类；等价判定 `await realpath(source) === await realpath(target)`（`realpath` 抛 ENOENT 即断链）。`plan` 临时把各项目 items 接上（主页条目下个任务补）。
- [ ] **Step 4: 运行 `pnpm vitest run tests/links.test.ts` → PASS；`pnpm build` 成功。**
- [ ] **Step 5: Commit**：`git commit -m "feat(vault-sync): 链接状态与冲突分析"`

### Task 4: 主页分析与显示名

**Files:**
- Modify: `packages/vault-sync/src/core.ts`
- Test: `packages/vault-sync/tests/homepage-plan.test.ts`

**Interfaces:**
- Consumes: `newHomepage`/`updateHomepage`/`readmeTitle`（`./homepage.js`）、Task 2 类型。
- Produces: 内部 `analyzeHomepage(...)` 与 `displayName(projectDir): Promise<string>`（不导出）；主页 item：`kind:'homepage'`、`path='projects/<project>/index.md'`，`todo` 时 action 为 `create-homepage`/`update-homepage`。

- [ ] **Step 1: 写 `tests/homepage-plan.test.ts`**。断言：
  - 全新项目（vault 侧无目录）→ `create-homepage` todo；`ProjectPlan.title` 回退链：README `# 一级标题` 优先；无 README 取 `package.json` 的 `name`；都没有取目录名；`package.json` 解析失败按目录名。
  - 无标记手工主页 → `manual`，`detail` 含 `手工主页`；且不产生 `update-homepage`。
  - 有标记但段内链接过时（如源新增 `AGENTS.md`）→ `update-homepage` todo；段内已是最新 → `ok`。
  - 标记重复/残缺 → `conflict`，`detail` 含 `托管标记`。
  - `index.md` 是软链接 → `conflict`，含 `主页`；`index.md` 是目录 → `conflict`。
- [ ] **Step 2: 运行确认失败** → FAIL。
- [ ] **Step 3: 实现 `displayName` 与 `analyzeHomepage`**：读 README 前 5 行给 `readmeTitle`，再试 `package.json` 的 `name`，再回退目录名（读文件失败一律落到下一档）。`updateHomepage` 抛 `InputError` 捕获后转 `conflict` item。主页的托管链接列表 = 源存在且类型/边界正确的入口集合（与链接状态解耦）。
- [ ] **Step 4: 运行 `pnpm vitest run tests/homepage-plan.test.ts` → PASS；`pnpm build` 成功。**
- [ ] **Step 5: Commit**：`git commit -m "feat(vault-sync): 主页分析与显示名回退"`

### Task 5: `plan` 组装与计数

**Files:**
- Modify: `packages/vault-sync/src/core.ts`
- Test: `packages/vault-sync/tests/plan.test.ts`

**Interfaces:**
- Consumes: Task 2–4 的发现与分析。
- Produces: 完整 `plan(config, scope)`：按 scope 过滤项目（`{project}` 校验在发现结果内），逐项目组装 `ProjectPlan`（`blocked = items.some(i => i.status==='conflict')`），汇总 `counts`。

- [ ] **Step 1: 写 `tests/plan.test.ts`**。断言：
  - 多项目夹具下 `{ all: true }` 覆盖全部项目；`{ project: 'x' }` 只含 x。
  - `counts` 等于各项目 items 的分类计数（含 `manual`）。
  - 某项目有冲突时 `blocked===true`，其他项目不受影响。
  - 同一项目二次 `plan` 结果稳定（深相等）。
  - `plan` 前后目录树字节级一致（用 `readdir` 递归快照对比）——只读约束。
- [ ] **Step 2: 运行确认失败** → FAIL。
- [ ] **Step 3: 完成 `plan` 组装**（替换 Task 2/3 的临时桩接线）。
- [ ] **Step 4: 运行 `pnpm vitest run tests/plan.test.ts` → PASS；全量 `pnpm vitest run` 绿。**
- [ ] **Step 5: Commit**：`git commit -m "feat(vault-sync): plan 组装、计数与只读保证"`

### Task 6: `sync` 执行（锁 + 原子写 + 集成测试）

**Files:**
- Modify: `packages/vault-sync/src/core.ts`
- Test: `packages/vault-sync/tests/sync.test.ts`

**Interfaces:**
- Consumes: `plan`、Task 2 类型、`proper-lockfile`。
- Produces: `sync(config, scope): Promise<SyncResult>`。

- [ ] **Step 1: 写 `tests/sync.test.ts`**（tmp 夹具全链路）。断言：
  - `sync` 后再 `plan`：todo/conflict 清零或只剩原本的 conflict/manual（**二次同步零变更**：再 `sync` 一次 `applied` 为空）。
  - 手工主页 `index.md` 在 sync 后**逐字节**不变；软链接仍被补齐。
  - 标记段过时 → sync 后段内更新、段外字节不变。
  - **并发**：`Promise.all([sync(a), sync(a)])` 均成功，最终 `plan` 全 ok，主页内容合法（恰一对标记）。
  - **冲突项目跳过、干净项目照常同步**：项目 A 有错链冲突 → A 无任何写入（快照不变），项目 B 正常补齐；`SyncResult.plan.projects.find(A).blocked===true`。
  - **失败重试**：预先手工建好一个正确链接（模拟中断现场）→ sync 只补齐缺项，`applied` 不含已存在项。
  - 写失败计入 `failed`（夹具：把目标 `index.md` 换成只读目录使 `rename` 失败），其他条目继续。
  - `sync` 对 `{ project }` 之外的项目零写入。
- [ ] **Step 2: 运行确认失败** → FAIL。
- [ ] **Step 3: 实现 `sync`**：
  1. 加锁：`proper-lockfile` 锁 `join(tmpdir(), 'vault-sync-' + sha256(vaultRoot).slice(0, 16) + '.lock')`，选项 `{ retries: { factor: 1.2, minTimeout: 50, retries: 100 }, stale: 30_000 }`；`finally` 中 release。
  2. 持锁后重新 `plan(config, scope)`。
  3. 对 `!blocked` 项目按序应用 todo：先 `mkdir -p dirname`，`create-homepage`/`update-homepage` 用 `writeHomepage(target, previous, next)`（算法如下），`create-link` 用 `symlink(path.relative(dirname(target), source), target)`；单项抛错记 `failed`，继续下一项/下一项目。
  4. `writeHomepage` 算法：`previous` 为分析时读入的 Buffer（创建时为 `null`）；写同目录临时文件 `<target>.<random>.tmp` → 复核目标（`null` 时须仍不存在，否则 `readFile` 结果须与 `previous` 相等）→ `rename` 到目标；复核不过则删临时文件并抛错。
  5. 应用完成后再次 `plan` 作为 `SyncResult.plan`，`applied` 为成功项 path 列表。
- [ ] **Step 4: 运行 `pnpm vitest run tests/sync.test.ts` → PASS；全量 `pnpm vitest run` 绿。**
- [ ] **Step 5: Commit**：`git commit -m "feat(vault-sync): sync 加锁执行与原子主页写入"`

### Task 7: CLI 入口

**Files:**
- Create: `packages/vault-sync/src/index.ts`
- Test: `packages/vault-sync/tests/cli.test.ts`

**Interfaces:**
- Consumes: `loadConfig`/`parseScope`/`InputError`（`./config.js`）、`plan`/`sync`（`./core.js`）。
- Produces: bin `vault-sync`（`dist/index.js`）。

- [ ] **Step 1: 写 `tests/cli.test.ts`**：`execFile(process.execPath, ['dist/index.js', ...], { cwd: packageDir, env: { ...process.env, XDG_CONFIG_HOME: tmpXdg } })`，夹具用 `--work-root`/`--vault-root` 指向 tmp。断言：
  - 旧三种调用：`vault-sync`（全量同步）、`vault-sync <project>`（单项目）、`vault-sync --check`（只读）均可运行。
  - `--check --json`：stdout 是合法 JSON 且含 `projects`/`counts`；有待同步项时退出码仍 **0**；检查前后目录树一致。
  - 同步含冲突项 → 退出码 **1**，且已应用项仍生效；未知项目 → 退出码 **1**，stderr 含 `InputError` 文案；`--json` 同步结果含 `applied`/`failed`。
  - `--help`/`--version` 正常。
- [ ] **Step 2: 运行确认失败** → FAIL。
- [ ] **Step 3: 实现 `src/index.ts`**：Commander 程序 `vault-sync`，参数 `[project]`，选项 `-c/--check`、`--json`、`--work-root <path>`、`--vault-root <path>`；`loadConfig({ workRoot, vaultRoot })` 后 `parseScope(project ? { project } : { all: true })`；`--check` 调 `plan`，否则调 `sync`。文本渲染：每项一行（状态符 `✓`/`+`/`⚠`/`·` + path + detail），末行汇总 `ok/todo/conflict/manual` 计数；`--json` 输出 `JSON.stringify(报告, null, 2)` 到 stdout。捕获 `InputError` 与 I/O 错误 → stderr 打印消息，退出 1。无 `--check` 且最终 `plan.counts.conflict>0` 或 `failed` 非空 → 退出 1。版本号用 `createRequire(import.meta.url)('../package.json').version`。
- [ ] **Step 4: 运行 `pnpm build && pnpm vitest run tests/cli.test.ts` → PASS；全量测试绿。**
- [ ] **Step 5: Commit**：`git commit -m "feat(vault-sync): vault-sync CLI 入口与退出码"`

### Task 8: README、E2E 手册与收尾验证

**Files:**
- Create: `packages/vault-sync/README.md`
- Create: `packages/vault-sync/docs/e2e.md`

**Interfaces:** 无（文档任务）。

- [ ] **Step 1: 写 `README.md`**：包名 `vault-sync-relay`、安装（`npm i -g vault-sync-relay`）、三种调用 + `--json`/覆盖参数示例、配置文件格式、退出码约定、报告字段说明、与旧 `~/.local/bin/vault-sync` 的迁移步骤（先临时路径验证 → 对本机 vault 只读检查 → 切 PATH）。版本号与 `package.json` 一致（0.1.0）。
- [ ] **Step 2: 写 `docs/e2e.md`** 真实环境 checklist（可勾选）：
  1. 临时工作区（两项目：其一为手工主页）跑构建产物 `node packages/vault-sync/dist/index.js --check` 与全量同步，二次同步 `applied` 为空。
  2. 对本机 `~/work` 跑 `--check --json`，核对 `claude-plugins` 报「手工主页」、`vault/projects/node_modules` 历史条目未被触碰。
  3. 与旧脚本 `--check` 输出对比，确认未同步清单一致。
  4. 同时开两个终端跑全量同步，确认无损坏、无报错。
  5. 验证通过后切换 PATH 中的 `vault-sync`。
- [ ] **Step 3: 全量验证**：`cd packages/vault-sync && pnpm test`（build + vitest 全绿）；`node dist/index.js --check --work-root <临时夹具>` 人工冒烟。
- [ ] **Step 4: Commit**：`git commit -m "docs(vault-sync): README 与 E2E 手册"`

---

## 自检记录

- 设计稿逐节对应：发现/边界（Task 2–3）、链接规则（Task 3）、主页规则（Task 4）、锁与原子写（Task 6）、CLI 与退出码（Task 7）、迁移验收（Task 8）；「两个包」中的 DSH 半边已声明为非本计划范围。
- 类型与签名在 Task 2 一次锁定，Task 3–7 均引用同一组名字（`PlanItem`/`ProjectPlan`/`Plan`/`SyncResult`/`plan`/`sync`）。
- Review Focus 六条均已挂到具体任务的具体测试。
