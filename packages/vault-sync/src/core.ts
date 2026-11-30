import { readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { InputError, type Config, type Scope } from './config.js'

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

export async function plan(config: Config, scope: Scope): Promise<Plan> {
  const projects = await discoverProjects(config)
  if ('project' in scope && !projects.includes(scope.project)) {
    throw new InputError('未知项目: ' + scope.project)
  }
  const selected = 'project' in scope ? [scope.project] : projects
  return {
    scope,
    workRoot: resolve(config.workRoot),
    vaultRoot: resolve(config.vaultRoot),
    projects: selected.map(project => ({ project, title: project, items: [], blocked: false })),
    counts: { ok: 0, todo: 0, conflict: 0, manual: 0 },
  }
}

export async function sync(_config: Config, _scope: Scope): Promise<SyncResult> {
  throw new Error('not implemented')
}
