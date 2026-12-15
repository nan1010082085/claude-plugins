import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import pc from 'picocolors'
import { opencodeConfigDir } from './paths.js'
import { DEFAULT_WRAP_ENV, runWrappedAgent } from './wrap.js'

/** vision-relay 自己的子命令（不会被当成要包裹的 agent） */
export const BUILTIN_COMMANDS = new Set([
  'init',
  'model',
  'setup',
  'describe',
  'test',
  'doctor',
  'cleanup',
  'claude',
  'codex',
  'wrap',
  'mcp',
  'hook',
  'help',
])

/** `vr <agent>` 分派判定：非内置命令且不是选项/子命令帮助时，走动态包裹 */
export function isWrappedAgentInvocation(argv: string[]): { agent: string; args: string[] } | null {
  const first = argv[2]
  if (!first || first.startsWith('-')) return null
  if (BUILTIN_COMMANDS.has(first)) return null
  return { agent: first, args: argv.slice(3) }
}

/** agent 名归一：路径取 basename、去 .cmd/.exe/.bat 后缀 */
export function agentEnvKey(agent: string): string {
  return basename(agent)
    .replace(/\.(cmd|exe|bat)$/i, '')
    .toLowerCase()
}

/**
 * 各 agent 额外注入的环境变量（默认还会注入 ANTHROPIC_BASE_URL / OPENAI_BASE_URL）。
 * 只收录确认读取该变量的 CLI。
 */
const AGENT_EXTRA_ENV: Record<string, string[]> = {
  gemini: ['GOOGLE_GEMINI_BASE_URL'],
  'gemini-cli': ['GOOGLE_GEMINI_BASE_URL'],
}

/** 各 agent 解析原始上游时的专属环境变量优先级（先于通用变量） */
const AGENT_ENV_PRIORITY: Record<string, string[]> = {
  gemini: ['GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_BASE'],
  'gemini-cli': ['GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_BASE'],
}

const GENERIC_ENV_ORDER = [
  'OPENAI_BASE_URL',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_BASE',
  'ANTHROPIC_API_BASE',
]

/** 该 agent 需要注入的全部 base URL 类环境变量名（默认两个 + agent 专属） */
export function agentEnvNames(agent: string): string[] {
  const key = agentEnvKey(agent)
  const extras = AGENT_EXTRA_ENV[key] ?? []
  return [...new Set([...DEFAULT_WRAP_ENV, ...extras])]
}

function isValidHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const s = v.trim()
  if (!/^https?:\/\//i.test(s)) return false
  try {
    new URL(s)
    return true
  } catch {
    return false
  }
}

/** 去掉 JSONC 的 // 与 /* *\/ 注释（不破坏字符串内的内容） */
export function stripJsonComments(text: string): string {
  let out = ''
  let inString = false
  let esc = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
      if (i < text.length) out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++ // skip '/'
      continue
    }
    out += ch
  }
  return out
}

function findBaseUrlInProvider(obj: unknown, depth = 0): string | undefined {
  if (!obj || typeof obj !== 'object' || depth > 6) return undefined
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = findBaseUrlInProvider(item, depth + 1)
      if (hit) return hit
    }
    return undefined
  }
  const rec = obj as Record<string, unknown>
  for (const [k, v] of Object.entries(rec)) {
    const lk = k.toLowerCase()
    if ((lk === 'baseurl' || lk === 'base_url' || lk === 'base-url') && isValidHttpUrl(v)) {
      return v.trim()
    }
  }
  for (const v of Object.values(rec)) {
    if (v && typeof v === 'object') {
      const hit = findBaseUrlInProvider(v, depth + 1)
      if (hit) return hit
    }
  }
  return undefined
}

/** 读 opencode 配置里 provider 的 baseURL（options.baseURL 等），支持 json/jsonc 与 OPENCODE_CONFIG */
export function resolveOpencodeConfigBaseUrl(env: NodeJS.ProcessEnv = process.env): {
  upstream: string
  source: string
} | null {
  const candidates = [
    env.OPENCODE_CONFIG?.trim(),
    join(opencodeConfigDir(), 'opencode.json'),
    join(opencodeConfigDir(), 'opencode.jsonc'),
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const parsed = JSON.parse(stripJsonComments(readFileSync(p, 'utf8'))) as Record<string, unknown>
      const provider = parsed.provider
      if (provider && typeof provider === 'object') {
        const hit = findBaseUrlInProvider(provider)
        if (hit) return { upstream: hit.replace(/\/+$/, ''), source: `config(${p})` }
      }
    } catch {}
  }
  return null
}

export interface ResolvedAgentUpstream {
  upstream: string
  source: string
}

/**
 * 为 `vr <agent>` 自动解析编码上游：
 * 1. agent 专属环境变量（如 gemini 的 GOOGLE_GEMINI_BASE_URL）
 * 2. agent 自己的配置文件（opencode 的 provider.options.baseURL —— 已配置 agent 的真相源）
 * 3. 通用环境变量 OPENAI_BASE_URL / ANTHROPIC_BASE_URL / OPENAI_API_BASE / ANTHROPIC_API_BASE
 * 找不到则抛错，提示改用 `vr wrap --upstream <URL> -- <agent>`。
 */
export function resolveAgentUpstream(
  agent: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedAgentUpstream {
  const key = agentEnvKey(agent)
  for (const name of AGENT_ENV_PRIORITY[key] ?? []) {
    const v = env[name]?.trim()
    if (isValidHttpUrl(v)) return { upstream: v.replace(/\/+$/, ''), source: `env:${name}` }
  }
  if (key === 'opencode') {
    const fromConfig = resolveOpencodeConfigBaseUrl(env)
    if (fromConfig) return fromConfig
  }
  for (const name of GENERIC_ENV_ORDER) {
    const v = env[name]?.trim()
    if (isValidHttpUrl(v)) return { upstream: v.replace(/\/+$/, ''), source: `env:${name}` }
  }
  throw new Error(
    `无法自动推断 ${agent} 的编码上游：未找到可用配置/环境变量。` +
      `请设置 OPENAI_BASE_URL 或 ANTHROPIC_BASE_URL，或改用：vision-relay wrap --upstream <编码上游URL> -- ${agent} [args...]`,
  )
}

/** 动态包裹启动：`vr <agent> [args...]`（自动解析上游并注入 base URL 环境变量） */
export async function runAgentWrapped(agent: string, args: string[]): Promise<number> {
  let resolved: ResolvedAgentUpstream
  try {
    resolved = resolveAgentUpstream(agent, process.env)
  } catch (e) {
    console.error(pc.red((e as Error).message))
    return 1
  }
  const key = agentEnvKey(agent)
  const extras = (AGENT_EXTRA_ENV[key] ?? []).filter(
    (v) => !(DEFAULT_WRAP_ENV as readonly string[]).includes(v),
  )
  return runWrappedAgent({
    upstream: resolved.upstream,
    env: extras,
    command: [agent, ...args],
  })
}
