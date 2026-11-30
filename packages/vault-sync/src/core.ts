import { lstat, mkdir, readdir, readFile, readlink, realpath, rename, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import lockfile from 'proper-lockfile'
import { InputError, errorCode, message, type Config, type Scope } from './config.js'
import { ENTRIES, newHomepage, readmeTitle, updateHomepage, type Entry } from './homepage.js'

export type ItemKind = 'project' | 'link' | 'homepage'
export type ItemStatus = 'ok' | 'todo' | 'conflict' | 'manual'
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

/** 路径同一性：真实路径（不存在时退回词法 resolve），避免符号链接拼写把同一物理目录当成两个 */
async function real(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path))
}

export async function discoverProjects(config: Config): Promise<string[]> {
  const vault = await real(config.vaultRoot)
  const entries = await readdir(config.workRoot, { withFileTypes: true })
  const excluded = new Set(config.exclude ?? [])
  const projects: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const name = entry.name
    if (name.startsWith('.') || name === 'node_modules' || excluded.has(name)) continue
    if (await real(join(config.workRoot, name)) === vault) continue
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
    return { ...base, status: 'manual', detail: '源已移除，待人工处理' }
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
    return { ...base, status: 'conflict', detail: targetL.isDirectory() ? '同名目录' : '同名普通文件' }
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

async function managedEntries(projectDir: string): Promise<Entry[]> {
  const entries: Entry[] = []
  for (const entry of ENTRIES) {
    if ((await checkSource(projectDir, entry)).state === 'ok') entries.push(entry)
  }
  return entries
}

async function displayName(projectDir: string): Promise<string> {
  try {
    const title = readmeTitle(await readFile(join(projectDir, 'README.md'), 'utf8'))
    if (title) return title
  } catch {}
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const name = (parsed as Record<string, unknown>).name
      if (typeof name === 'string' && name.trim()) return name.trim()
    }
  } catch {}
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
  const entries = await managedEntries(projectDir)
  let next: Buffer | undefined
  try {
    next = updateHomepage(original, project, entries)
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
        plans.push({ project, title: await displayName(resolve(config.workRoot, project)), items: linkItems, blocked: true })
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
  const counts: Counts = { ok: 0, todo: 0, conflict: 0, manual: 0 }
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

/** 同目录临时文件 + 原子替换；替换前复核目标内容与分析时一致 */
async function writeHomepage(target: string, previous: Buffer | null, next: Buffer): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const tmp = join(dirname(target), '.' + basename(target) + '.' + randomBytes(6).toString('hex') + '.tmp')
  await writeFile(tmp, next)
  try {
    if (previous === null) {
      try {
        await lstat(target)
        throw new Error('主页已存在，放弃创建')
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error
      }
    } else {
      const current = await readFile(target)
      if (!current.equals(previous)) throw new Error('主页已被并发修改，放弃替换')
    }
    await rename(tmp, target)
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

async function applyItem(config: Config, project: string, item: PlanItem): Promise<void> {
  const target = resolve(config.vaultRoot, ...item.path.split('/'))
  const projectDir = resolve(config.workRoot, project)
  if (item.action === 'create-homepage') {
    await writeHomepage(target, null, newHomepage(project, await displayName(projectDir), await managedEntries(projectDir)))
    return
  }
  if (item.action === 'update-homepage') {
    const previous = await readFile(target)
    const next = updateHomepage(previous, project, await managedEntries(projectDir))
    if (!next) throw new Error('托管段缺失，放弃更新')
    await writeHomepage(target, previous, next)
    return
  }
  if (item.action === 'create-link') {
    if (!item.source) throw new Error('缺少源路径')
    await mkdir(dirname(target), { recursive: true })
    await symlink(relative(dirname(target), item.source), target)
    return
  }
  throw new Error('未知动作: ' + String(item.action))
}

/** 跨进程锁目标：按 Vault 真实路径散列，CLI 与 DSH 不同拼写也锁同一把 */
export async function lockTarget(vaultRoot: string): Promise<string> {
  return join(tmpdir(), 'vault-sync-' + createHash('sha256').update(await real(vaultRoot)).digest('hex').slice(0, 16) + '.lock')
}

/** 有界重试：总等待 < 2 分钟，防止锁被长期持有时永久挂起 */
export const LOCK_RETRY_OPTIONS = { factor: 1.2, minTimeout: 50, retries: 40, maxTimeout: 5_000 } as const

export async function sync(config: Config, scope: Scope): Promise<SyncResult> {
  const release = await lockfile.lock(await lockTarget(config.vaultRoot), {
    realpath: false,
    retries: LOCK_RETRY_OPTIONS,
    stale: 30_000,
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
    await release()
  }
}
