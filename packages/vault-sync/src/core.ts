import { link, lstat, mkdir, readdir, readFile, readlink, realpath, rename, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import lockfile from 'proper-lockfile'
import { InputError, directoryName, errorCode, message, validateConfig, type Config, type Scope } from './config.js'
import { ENTRIES, newHomepage, readmeTitle, updateHomepage, type Entry } from './homepage.js'

export { configPath, loadConfig, parseScope, validateConfig, InputError, message, type Config, type Scope } from './config.js'

export type ItemKind = 'project' | 'link' | 'homepage'
export type ItemStatus = 'ok' | 'todo' | 'conflict' | 'manual' | 'deprecated'
export type ItemAction = 'create-link' | 'create-homepage' | 'update-homepage'

export interface PlanItem {
  /** vaultRoot 相对路径，POSIX 分隔符 */
  path: string
  kind: ItemKind
  status: ItemStatus
  /** 仅 status==='todo' 时存在 */
  action?: ItemAction
  /** 中文原因/实际状态 */
  detail: string
  /** 链接类条目的源绝对路径 */
  source?: string
}

export interface ProjectPlan {
  project: string
  title: string
  items: PlanItem[]
  blocked: boolean
}

export interface Counts {
  ok: number
  todo: number
  conflict: number
  manual: number
  deprecated: number
}

export interface Plan {
  scope: Scope
  workRoot: string
  vaultRoot: string
  projects: ProjectPlan[]
  counts: Counts
}

export interface SyncResult {
  /** 应用后的最终状态 */
  plan: Plan
  /** 本次执行成功的条目 path */
  applied: string[]
  failed: { path: string; error: string }[]
}

/** 路径同一性：真实路径；不存在时取最近存在祖先的真实路径并接回余下段（拼写无关），避免符号链接拼写把同一物理目录当成两个 */
async function real(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    const parent = dirname(path)
    if (parent === path) return resolve(path)
    return join(await real(parent), basename(path))
  }
}

export async function discoverProjects(config: Config): Promise<string[]> {
  const vault = await real(config.vaultRoot)
  const entries = await readdir(config.workRoot, { withFileTypes: true })
  const excluded = new Set(config.exclude ?? [])
  const projects: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const name = entry.name
    if (name.startsWith('.') || name === 'node_modules' || excluded.has(name) || !directoryName(name)) continue
    const child = await real(join(config.workRoot, name))
    // 跳过 Vault 自身、包含 Vault 的容器目录与 Vault 内部目录
    if (child === vault || inside(vault, child) || inside(child, vault)) continue
    projects.push(name)
  }
  return projects.sort()
}

const expectedType = (entry: Entry) => (entry === 'docs' ? '目录' : '普通文件')

function inside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent + sep)
}

type SourceCheck =
  | { state: 'ok' }
  | { state: 'missing' }
  | { state: 'wrong-type' }
  | { state: 'outside'; resolved: string }
  | { state: 'broken'; link: string }

async function checkSource(projectDir: string, entry: Entry): Promise<SourceCheck> {
  const source = join(projectDir, entry)
  try {
    const l = await lstat(source)
    if (l.isSymbolicLink()) {
      let resolved: string
      try {
        resolved = await realpath(source)
      } catch {
        return { state: 'broken', link: await readlink(source).catch(() => '?') }
      }
      const projectReal = await realpath(projectDir).catch(() => resolve(projectDir))
      if (!inside(resolved, projectReal)) return { state: 'outside', resolved }
    }
    const s = await stat(source)
    const typeOk = entry === 'docs' ? s.isDirectory() : s.isFile()
    return typeOk ? { state: 'ok' } : { state: 'wrong-type' }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { state: 'missing' }
    throw error
  }
}

async function analyzeEntry(project: string, projectDir: string, vaultProjectDir: string, entry: Entry): Promise<PlanItem | undefined> {
  const source = join(projectDir, entry)
  const path = 'projects/' + project + '/' + entry
  const base: Omit<PlanItem, 'status' | 'detail'> = { path, kind: 'link', source }
  const check = await checkSource(projectDir, entry)
  if (check.state === 'missing') {
    try {
      await lstat(join(vaultProjectDir, entry))
    } catch (targetError) {
      if (errorCode(targetError) === 'ENOENT') return undefined
      throw targetError
    }
    return { ...base, status: 'deprecated', detail: '源已移除，标记废弃（不删除）' }
  }
  if (check.state === 'wrong-type') {
    return { ...base, status: 'conflict', detail: '源类型不符（期望' + expectedType(entry) + '）' }
  }
  if (check.state === 'outside') {
    return { ...base, status: 'conflict', detail: '源链接指向项目外：' + check.resolved }
  }
  if (check.state === 'broken') {
    return { ...base, status: 'conflict', detail: '源链接失效（' + check.link + '）' }
  }
  const target = join(vaultProjectDir, entry)
  let targetL
  try {
    targetL = await lstat(target)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { ...base, status: 'todo', action: 'create-link', detail: '创建链接' }
    throw error
  }
  if (!targetL.isSymbolicLink()) {
    return { ...base, status: 'conflict', detail: targetL.isDirectory() ? '同名目录' : targetL.isFile() ? '同名普通文件' : '同名其他类型' }
  }
  let resolvedTarget: string
  try {
    resolvedTarget = await realpath(target)
  } catch {
    return { ...base, status: 'conflict', detail: '断链（' + (await readlink(target).catch(() => '?')) + '）' }
  }
  const resolvedSource = await realpath(source)
  if (resolvedTarget !== resolvedSource) {
    return { ...base, status: 'conflict', detail: '错链（实际指向 ' + resolvedTarget + '，预期 ' + resolvedSource + '）' }
  }
  return { ...base, status: 'ok', detail: '链接已存在' }
}

async function analyzeLinks(config: Config, project: string): Promise<PlanItem[]> {
  const projectDir = resolve(config.workRoot, project)
  const vaultProjectDir = resolve(config.vaultRoot, 'projects', project)
  const projectPath = 'projects/' + project
  try {
    const l = await lstat(vaultProjectDir)
    if (l.isSymbolicLink()) {
      return [{ path: projectPath, kind: 'project', status: 'conflict', detail: '项目目录为符号链接（' + (await readlink(vaultProjectDir).catch(() => '?')) + '）' }]
    }
    if (!l.isDirectory()) {
      return [{ path: projectPath, kind: 'project', status: 'conflict', detail: '项目路径不是目录' }]
    }
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  const items: PlanItem[] = []
  for (const entry of ENTRIES) {
    const item = await analyzeEntry(project, projectDir, vaultProjectDir, entry)
    if (item) items.push(item)
  }
  return items
}

/** 主页清单：有效入口 + 源已移除但 vault 仍有条目的废弃入口（只标记不删除） */
async function homepageEntries(projectDir: string, vaultProjectDir: string): Promise<{ entries: Entry[]; deprecated: Entry[] }> {
  const entries: Entry[] = []
  const deprecated: Entry[] = []
  for (const entry of ENTRIES) {
    const check = await checkSource(projectDir, entry)
    if (check.state === 'ok') {
      entries.push(entry)
    } else if (check.state === 'missing') {
      try {
        await lstat(join(vaultProjectDir, entry))
        deprecated.push(entry)
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error
      }
    }
  }
  return { entries, deprecated }
}

async function displayName(projectDir: string): Promise<string> {
  let readme: string | undefined
  try {
    readme = await readFile(join(projectDir, 'README.md'), 'utf8')
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  if (readme !== undefined) {
    const title = readmeTitle(readme)
    if (title) return title
  }
  let pkg: string | undefined
  try {
    pkg = await readFile(join(projectDir, 'package.json'), 'utf8')
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  if (pkg !== undefined) {
    try {
      const parsed: unknown = JSON.parse(pkg.replace(/^\uFEFF/, ''))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const name = (parsed as Record<string, unknown>).name
        if (typeof name === 'string' && name.trim()) return name.trim()
      }
    } catch {}
  }
  return basename(projectDir)
}

async function analyzeHomepage(config: Config, project: string): Promise<{ title: string; item: PlanItem }> {
  const projectDir = resolve(config.workRoot, project)
  const vaultProjectDir = resolve(config.vaultRoot, 'projects', project)
  const title = await displayName(projectDir)
  const path = 'projects/' + project + '/index.md'
  const base = { path, kind: 'homepage' as const }
  const target = join(vaultProjectDir, 'index.md')
  let targetL
  try {
    targetL = await lstat(target)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { title, item: { ...base, status: 'todo', action: 'create-homepage', detail: '创建主页' } }
    }
    throw error
  }
  if (targetL.isSymbolicLink()) {
    return { title, item: { ...base, status: 'conflict', detail: '主页为符号链接' } }
  }
  if (!targetL.isFile()) {
    return { title, item: { ...base, status: 'conflict', detail: targetL.isDirectory() ? '主页为目录' : '主页不是普通文件' } }
  }
  const original = await readFile(target)
  const { entries, deprecated } = await homepageEntries(projectDir, vaultProjectDir)
  let next: Buffer | undefined
  try {
    next = updateHomepage(original, project, entries, deprecated)
  } catch (error) {
    if (error instanceof InputError) {
      return { title, item: { ...base, status: 'conflict', detail: '托管标记无效：' + message(error) } }
    }
    throw error
  }
  if (next === undefined) {
    return { title, item: { ...base, status: 'manual', detail: '手工主页，保留全文' } }
  }
  if (next.equals(original)) {
    return { title, item: { ...base, status: 'ok', detail: '主页已是最新' } }
  }
  return { title, item: { ...base, status: 'todo', action: 'update-homepage', detail: '更新托管段' } }
}

export async function plan(config: Config, scope: Scope): Promise<Plan> {
  config = validateConfig(config)
  const projects = await discoverProjects(config)
  if ('project' in scope && !projects.includes(scope.project)) {
    throw new InputError('未知项目: ' + scope.project)
  }
  const selected = 'project' in scope ? [scope.project] : projects
  const plans: ProjectPlan[] = []
  for (const project of selected) {
    try {
      const linkItems = await analyzeLinks(config, project)
      if (linkItems.some(i => i.kind === 'project')) {
        // 项目目录本身异常：只报告该冲突，不再分析主页与入口
        plans.push({ project, title: await displayName(resolve(config.workRoot, project)).catch(() => project), items: linkItems, blocked: true })
        continue
      }
      const home = await analyzeHomepage(config, project)
      const items = [home.item, ...linkItems]
      plans.push({ project, title: home.title, items, blocked: items.some(i => i.status === 'conflict') })
    } catch (error) {
      // 单项目分析失败（I/O 等）报告为冲突并继续，不拖垮其他项目
      plans.push({
        project,
        title: project,
        items: [{ path: 'projects/' + project, kind: 'project', status: 'conflict', detail: '项目分析失败：' + message(error) }],
        blocked: true,
      })
    }
  }
  const counts: Counts = { ok: 0, todo: 0, conflict: 0, manual: 0, deprecated: 0 }
  for (const p of plans) {
    for (const item of p.items) counts[item.status] += 1
  }
  return {
    scope,
    workRoot: resolve(config.workRoot),
    vaultRoot: resolve(config.vaultRoot),
    projects: plans,
    counts,
  }
}

/** 同目录临时文件 + 原子落盘；创建用 link 不覆盖已有目标，替换前复核目标内容与分析时一致 */
async function writeHomepage(target: string, previous: Buffer | null, next: Buffer): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const tmp = join(dirname(target), '.' + basename(target) + '.' + randomBytes(6).toString('hex') + '.tmp')
  try {
    // 持锁期间清扫崩溃残留的同类临时文件（锁保证无并发写者）
    const stale = new RegExp('^\\.' + basename(target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.[0-9a-f]+\\.tmp$')
    for (const name of await readdir(dirname(target))) {
      if (stale.test(name) && name !== basename(tmp)) await unlink(join(dirname(target), name)).catch(() => {})
    }
    await writeFile(tmp, next)
    if (previous === null) {
      // 原子创建：目标已存在时 link 报 EEXIST，避免 rename 静默覆盖并发写入的手工主页
      try {
        await link(tmp, target)
      } catch (error) {
        if (errorCode(error) === 'EEXIST') throw new Error('主页已存在，放弃创建')
        throw error
      }
      await unlink(tmp)
    } else {
      const current = await readFile(target)
      if (!current.equals(previous)) throw new Error('主页已被并发修改，放弃替换')
      await rename(tmp, target)
    }
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

async function applyItem(config: Config, project: string, item: PlanItem): Promise<void> {
  const target = resolve(config.vaultRoot, ...item.path.split('/'))
  const projectDir = resolve(config.workRoot, project)
  if (item.action === 'create-homepage') {
    const { entries, deprecated } = await homepageEntries(projectDir, dirname(target))
    await writeHomepage(target, null, newHomepage(project, await displayName(projectDir), entries, deprecated))
    return
  }
  if (item.action === 'update-homepage') {
    const previous = await readFile(target)
    const { entries, deprecated } = await homepageEntries(projectDir, dirname(target))
    const next = updateHomepage(previous, project, entries, deprecated)
    if (!next) throw new Error('托管段缺失，放弃更新')
    await writeHomepage(target, previous, next)
    return
  }
  if (item.action === 'create-link') {
    if (!item.source) throw new Error('缺少源路径')
    await mkdir(dirname(target), { recursive: true })
    // 相对链接内容按两侧真实路径计算：符号链接拼写与真实路径深度不一致时也能落对位置
    await symlink(relative(await real(dirname(target)), await real(item.source)), target)
    return
  }
  throw new Error('未知动作: ' + String(item.action))
}

/** 跨进程锁目标：按 Vault 真实路径散列，CLI 与 DSH 不同拼写也锁同一把；位置固定在用户缓存目录，不受 TMPDIR 拼写影响 */
export async function lockTarget(vaultRoot: string): Promise<string> {
  const cache = process.env.XDG_CACHE_HOME && isAbsolute(process.env.XDG_CACHE_HOME) ? process.env.XDG_CACHE_HOME : join(homedir(), '.cache')
  return join(cache, 'vault-sync', 'vault-sync-' + createHash('sha256').update(await real(vaultRoot)).digest('hex').slice(0, 16) + '.lock')
}

/** 有界重试：总等待 < 2 分钟，防止锁被长期持有时永久挂起 */
export const LOCK_RETRY_OPTIONS = Object.freeze({ factor: 1.2, minTimeout: 50, retries: 40, maxTimeout: 5_000 })

export async function sync(config: Config, scope: Scope): Promise<SyncResult> {
  config = validateConfig(config)
  const lockPath = await lockTarget(config.vaultRoot)
  await mkdir(dirname(lockPath), { recursive: true })
  const release = await lockfile.lock(lockPath, {
    realpath: false,
    retries: LOCK_RETRY_OPTIONS,
    stale: 30_000,
    onCompromised: (error: Error) => {
      // 锁被外部清除/抢占：不走默认的定时器抛异常（会中断半截写入），记录后完成本次操作
      process.stderr.write('vault-sync: 跨进程锁失效（' + message(error) + '），继续完成本次操作\n')
    },
  })
  try {
    const pre = await plan(config, scope)
    const applied: string[] = []
    const failed: { path: string; error: string }[] = []
    for (const project of pre.projects) {
      if (project.blocked) continue
      for (const item of project.items) {
        if (item.status !== 'todo' || !item.action) continue
        try {
          await applyItem(config, project.project, item)
          applied.push(item.path)
        } catch (error) {
          failed.push({ path: item.path, error: message(error) })
        }
      }
    }
    return { plan: await plan(config, scope), applied, failed }
  } finally {
    await release().catch(() => {})
  }
}
