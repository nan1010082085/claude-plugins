import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export interface Config {
  workRoot: string
  vaultRoot: string
  exclude?: readonly string[]
}

export type Scope = { project: string } | { all: true }

export class InputError extends Error {}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function directoryName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' && !/[\/\\:\x00-\x1f\x7f]/u.test(value)
}

export function parseScope(input: unknown = {}, { requireExplicit = false } = {}): Scope {
  if (!record(input) || Object.keys(input).some(key => key !== 'project' && key !== 'all')) {
    throw new InputError('范围只能包含 project 或 all')
  }
  const { project, all } = input
  if (project !== undefined) {
    // all:false 与 project 同现表意明确（就是单项目），只有 all:true 才算冲突
    if (!directoryName(project) || project.startsWith('.') || all === true) {
      throw new InputError('project 必须为单个项目目录名，且不能同时指定 all')
    }
    return { project }
  }
  if (all === true || (all === undefined && !requireExplicit)) return { all: true }
  throw new InputError('请指定 project 或显式传入 all: true')
}

function root(value: unknown, field: string): string {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) {
    throw new InputError(field + ' 必须为绝对路径')
  }
  return resolve(value)
}

function exclusions(value: unknown): readonly string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(directoryName)) throw new InputError('exclude 必须为一级目录名数组')
  return value
}

export function validateConfig(config: Config): Config {
  return { workRoot: root(config.workRoot, 'workRoot'), vaultRoot: root(config.vaultRoot, 'vaultRoot'), exclude: exclusions(config.exclude) }
}

export function configPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.config'), 'vault-sync', 'config.json')
}

export async function saveConfig(config: Config, file: string = configPath()): Promise<string> {
  const validated = validateConfig(config)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(validated, null, 2) + '\n')
  return file
}

export async function loadConfig(overrides: Partial<Config> = {}): Promise<Config> {
  const file = configPath()
  let saved: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    if (!record(parsed)) throw new InputError('配置必须为 JSON 对象')
    saved = parsed
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw new InputError(file + ': ' + message(error))
  }
  const workRoot = root(overrides.workRoot ?? (saved.workRoot === undefined ? join(homedir(), 'work') : saved.workRoot), 'workRoot')
  const vaultRoot = root(overrides.vaultRoot ?? (saved.vaultRoot === undefined ? join(workRoot, 'vault') : saved.vaultRoot), 'vaultRoot')
  return { workRoot, vaultRoot, exclude: exclusions(overrides.exclude ?? saved.exclude) }
}
