import { lstat, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { InputError, errorCode, type Config, type Scope } from './config.js'
import { ENTRIES, type Entry } from './homepage.js'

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

export async function discoverProjects(config: Config): Promise<string[]> {
  const vault = resolve(config.vaultRoot)
  const entries = await readdir(config.workRoot, { withFileTypes: true })
  const excluded = new Set(config.exclude ?? [])
  const projects: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const name = entry.name
    if (name.startsWith('.') || name === 'node_modules' || excluded.has(name)) continue
    if (resolve(config.workRoot, name) === vault) continue
    projects.push(name)
  }
  return projects.sort()
}

const expectedType = (entry: Entry) => (entry === 'docs' ? '目录' : '普通文件')

function inside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent + sep)
}

async function analyzeEntry(project: string, projectDir: string, vaultProjectDir: string, entry: Entry): Promise<PlanItem | undefined> {
  const source = join(projectDir, entry)
  const path = 'projects/' + project + '/' + entry
  const base: Omit<PlanItem, 'status' | 'detail'> = { path, kind: 'link', source }
  let sourceStat
  try {
    const l = await lstat(source)
    if (l.isSymbolicLink()) {
      let resolved: string
      try {
        resolved = await realpath(source)
      } catch {
        return { ...base, status: 'conflict', detail: '源链接失效（' + await readlink(source).catch(() => '?') + '）' }
      }
      let projectReal: string
      try {
        projectReal = await realpath(projectDir)
      } catch {
        projectReal = resolve(projectDir)
      }
      if (!inside(resolved, projectReal)) {
        return { ...base, status: 'conflict', detail: '源链接指向项目外：' + resolved }
      }
    }
    sourceStat = await stat(source)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
    // 源已移除
    try {
      await lstat(join(vaultProjectDir, entry))
    } catch (targetError) {
      if (errorCode(targetError) === 'ENOENT') return undefined
      throw targetError
    }
    return { ...base, status: 'manual', detail: '源已移除，待人工处理' }
  }
  const typeOk = entry === 'docs' ? sourceStat.isDirectory() : sourceStat.isFile()
  if (!typeOk) {
    return { ...base, status: 'conflict', detail: '源类型不符（期望' + expectedType(entry) + '）' }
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

export async function plan(config: Config, scope: Scope): Promise<Plan> {
  const projects = await discoverProjects(config)
  if ('project' in scope && !projects.includes(scope.project)) {
    throw new InputError('未知项目: ' + scope.project)
  }
  const selected = 'project' in scope ? [scope.project] : projects
  const plans: ProjectPlan[] = []
  for (const project of selected) {
    const items = await analyzeLinks(config, project)
    plans.push({ project, title: project, items, blocked: items.some(i => i.status === 'conflict') })
  }
  return {
    scope,
    workRoot: resolve(config.workRoot),
    vaultRoot: resolve(config.vaultRoot),
    projects: plans,
    counts: { ok: 0, todo: 0, conflict: 0, manual: 0 },
  }
}

export async function sync(_config: Config, _scope: Scope): Promise<SyncResult> {
  throw new Error('not implemented')
}
