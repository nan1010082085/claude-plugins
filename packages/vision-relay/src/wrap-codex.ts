import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import pc from 'picocolors'
import { loadConfig, validateConfig } from './config.js'
import { codexHome, isWindows } from './paths.js'
import { startSessionProxy } from './session-proxy.js'
import { probeUpstream } from './wrap-claude.js'

/** 包装启动时注入 Codex 的临时 provider id（只走 -c，不写 config.toml） */
export const CODEX_WRAP_PROVIDER_ID = 'vision_relay'

export interface CodexProviderConfig {
  name?: string
  baseUrl?: string
  envKey?: string
  wireApi?: string
  requiresOpenaiAuth?: boolean
  supportsWebsockets?: boolean
  experimentalBearerToken?: string
}

export interface CodexConfig {
  modelProvider?: string
  openaiBaseUrl?: string
  providers: Record<string, CodexProviderConfig>
}

/** 去掉 TOML 行内注释（不处理引号内 #） */
function stripTomlComment(line: string): string {
  let inDouble = false
  let inSingle = false
  let esc = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (inDouble) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') inDouble = true
    else if (ch === "'") inSingle = true
    else if (ch === '#') return line.slice(0, i)
  }
  return line
}

function parseTomlScalar(raw: string): unknown {
  const v = raw.trim()
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v)
    } catch {
      return v.endsWith('"') ? v.slice(1, -1) : v
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1)
  if (v === 'true') return true
  if (v === 'false') return false
  return v
}

/** 轻量 TOML 解析：只提取 Codex 包装需要的 model_provider / openai_base_url / [model_providers.<id>] 字段 */
export function parseCodexConfig(text: string): CodexConfig {
  const cfg: CodexConfig = { providers: {} }
  let section: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim()
    if (!line) continue
    if (line.startsWith('[')) {
      const m = line.match(/^\[+([^\]]+)\]+$/)
      if (m) {
        section = m[1]!
          .split('.')
          .map((s) => s.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean)
      }
      continue
    }
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim().replace(/^["']|["']$/g, '')
    const value = parseTomlScalar(line.slice(eq + 1))
    if (section.length === 0) {
      if (key === 'model_provider' && typeof value === 'string') cfg.modelProvider = value
      else if (key === 'openai_base_url' && typeof value === 'string') cfg.openaiBaseUrl = value
      continue
    }
    if (section[0] === 'model_providers' && section.length >= 2) {
      const id = section[1]!
      const provider = (cfg.providers[id] ??= {})
      if (key === 'name' && typeof value === 'string') provider.name = value
      else if (key === 'base_url' && typeof value === 'string') provider.baseUrl = value
      else if (key === 'env_key' && typeof value === 'string') provider.envKey = value
      else if (key === 'wire_api' && typeof value === 'string') provider.wireApi = value
      else if (key === 'requires_openai_auth' && typeof value === 'boolean') provider.requiresOpenaiAuth = value
      else if (key === 'supports_websockets' && typeof value === 'boolean') provider.supportsWebsockets = value
      else if (key === 'experimental_bearer_token' && typeof value === 'string') {
        provider.experimentalBearerToken = value
      }
    }
  }
  return cfg
}

export interface ResolvedCodexUpstream {
  upstream: string
  providerId: string
  provider?: CodexProviderConfig
  source: 'flag' | 'env' | 'config' | 'provider' | 'default'
  configPath: string
  configReadable: boolean
}

function normalizeUpstream(url: string): string {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) throw new Error(`无效的 Codex 上游地址: ${url}`)
  return trimmed.replace(/\/+$/, '')
}

/**
 * 解析 Codex 编码上游：
 * --upstream → OPENAI_BASE_URL → ~/.codex/config.toml（openai_base_url / 自定义 [model_providers.<id>].base_url）
 * → 默认 https://api.openai.com/v1。接受本机地址（cc-switch 聚合模式）。
 */
export function resolveCodexUpstream(
  env: NodeJS.ProcessEnv = process.env,
  opts: { configPath?: string; upstreamOverride?: string } = {},
): ResolvedCodexUpstream {
  const configPath = opts.configPath ?? join(codexHome(), 'config.toml')
  let cfg: CodexConfig = { providers: {} }
  let configReadable = false
  if (existsSync(configPath)) {
    try {
      cfg = parseCodexConfig(readFileSync(configPath, 'utf8'))
      configReadable = true
    } catch {}
  }
  const providerId = cfg.modelProvider?.trim() || 'openai'
  const provider = cfg.providers[providerId]
  const base = { providerId, provider, configPath, configReadable }

  if (opts.upstreamOverride?.trim()) {
    return { ...base, upstream: normalizeUpstream(opts.upstreamOverride), source: 'flag' }
  }
  const fromEnv = env.OPENAI_BASE_URL?.trim()
  if (fromEnv) {
    return { ...base, upstream: normalizeUpstream(fromEnv), source: 'env' }
  }
  if (providerId === 'openai') {
    if (cfg.openaiBaseUrl?.trim()) {
      return { ...base, upstream: normalizeUpstream(cfg.openaiBaseUrl), source: 'config' }
    }
    if (provider?.baseUrl?.trim()) {
      return { ...base, upstream: normalizeUpstream(provider.baseUrl), source: 'provider' }
    }
    return { ...base, upstream: 'https://api.openai.com/v1', source: 'default' }
  }
  if (provider?.baseUrl?.trim()) {
    return { ...base, upstream: normalizeUpstream(provider.baseUrl), source: 'provider' }
  }
  if (cfg.openaiBaseUrl?.trim()) {
    return { ...base, upstream: normalizeUpstream(cfg.openaiBaseUrl), source: 'config' }
  }
  throw new Error(
    `未找到 Codex 提供商 "${providerId}" 的 base_url（${configPath} 的 [model_providers.${providerId}]）`,
  )
}

/**
 * 生成启动 Codex 的临时 -c 覆盖：
 * - model_provider 指向临时 provider vision_relay，base_url 指本机会话代理
 * - supports_websockets=false：Codex 默认先试 7 次 WebSocket 握手退避（实测 ~7.5s）才回落 HTTP
 * - 认证沿用原 provider（env_key / experimental_bearer_token / 默认 requires_openai_auth 读 auth.json）
 */
export function buildCodexProviderOverrides(
  proxyBaseUrl: string,
  resolved: ResolvedCodexUpstream,
): string[] {
  const p = resolved.provider ?? {}
  const wireApi = typeof p.wireApi === 'string' && p.wireApi ? p.wireApi : 'responses'
  const id = CODEX_WRAP_PROVIDER_ID
  const entries: Array<[string, string]> = [
    ['model_provider', JSON.stringify(id)],
    [`model_providers.${id}.name`, JSON.stringify('vision-relay (wrapped)')],
    [`model_providers.${id}.base_url`, JSON.stringify(proxyBaseUrl.replace(/\/+$/, ''))],
    [`model_providers.${id}.wire_api`, JSON.stringify(wireApi)],
    [`model_providers.${id}.supports_websockets`, 'false'],
  ]
  if (typeof p.envKey === 'string' && p.envKey) {
    entries.push([`model_providers.${id}.env_key`, JSON.stringify(p.envKey)])
  } else if (typeof p.experimentalBearerToken === 'string' && p.experimentalBearerToken) {
    entries.push([
      `model_providers.${id}.experimental_bearer_token`,
      JSON.stringify(p.experimentalBearerToken),
    ])
  } else {
    entries.push([`model_providers.${id}.requires_openai_auth`, 'true'])
  }
  return entries.flatMap(([k, v]) => ['-c', `${k}=${v}`])
}

/** 组装启动参数：临时 -c 覆盖 + 用户参数 */
export function buildCodexArgv(overrides: string[], userArgs: string[]): string[] {
  return [...overrides, ...userArgs]
}

/** 解析 `vr codex` 后的原始参数：过滤包装器自己的 -q/--quiet、--upstream，其余透传给 codex */
export function parseCodexArgs(raw: string[]): {
  args: string[]
  quiet: boolean
  upstream?: string
} {
  const args: string[] = []
  let quiet = false
  let upstream: string | undefined
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i]!
    if (a === '--') {
      args.push(...raw.slice(i))
      break
    }
    if (a === '-q' || a === '--quiet') {
      quiet = true
      continue
    }
    if (a === '--upstream') {
      const next = raw[++i]
      if (next === undefined) throw new Error('--upstream 需要一个 URL')
      upstream = next
      continue
    }
    if (a.startsWith('--upstream=')) {
      upstream = a.slice('--upstream='.length)
      continue
    }
    args.push(a)
  }
  return { args, quiet, upstream }
}

export function resolveCodexBin(): { command: string; useShell: boolean } {
  const envBin = process.env.VISION_RELAY_CODEX_BIN
  if (envBin) return { command: envBin, useShell: isWindows() }
  if (!isWindows()) return { command: 'codex', useShell: false }
  try {
    for (const target of ['codex.cmd', 'codex.exe', 'codex']) {
      const r = spawnSync('where', [target], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
      if (r.status === 0 && r.stdout) {
        const first = r.stdout.trim().split(/\r?\n/)[0]!.trim()
        if (first && existsSync(first)) {
          return { command: first, useShell: /\.(cmd|bat)$/i.test(first) }
        }
      }
    }
  } catch {}
  return { command: 'codex', useShell: true }
}

/** 会话包装启动前检查项（供 doctor / codex 命令共用） */
export function checkCodexWrapReady(
  env: NodeJS.ProcessEnv = process.env,
  opts: { configPath?: string; upstreamOverride?: string } = {},
): {
  ok: boolean
  items: Array<{ label: string; ok: boolean; detail?: string }>
} {
  const items: Array<{ label: string; ok: boolean; detail?: string }> = []

  const { config, exists } = loadConfig()
  items.push({
    label: '视觉配置文件',
    ok: exists,
    detail: exists ? undefined : '运行 vision-relay init',
  })
  const errs = exists ? validateConfig(config) : ['配置不存在']
  items.push({
    label: '视觉配置完整',
    ok: errs.length === 0,
    detail: errs.length ? errs.join('; ') : `${config.vision.model} @ ${config.vision.baseUrl}`,
  })

  let upstreamOk = false
  let upstreamDetail: string | undefined
  try {
    const r = resolveCodexUpstream(env, opts)
    upstreamOk = true
    upstreamDetail = `${r.upstream}（来源: ${r.source}，provider: ${r.providerId}）`
  } catch (e) {
    upstreamDetail = (e as Error).message
  }
  items.push({ label: 'Codex 编码上游', ok: upstreamOk, detail: upstreamDetail })
  items.push({
    label: 'codex 启动命令',
    ok: true,
    detail: `${env.VISION_RELAY_CODEX_BIN || 'codex'}（PATH 或 VISION_RELAY_CODEX_BIN；启动失败时再报错）`,
  })

  const hard = items.filter((i) => i.label !== 'codex 启动命令')
  return { ok: hard.every((i) => i.ok), items }
}

export interface RunCodexWrappedOptions {
  quiet?: boolean
  upstream?: string
}

/**
 * 启动会话改写并拉起 Codex CLI：
 * - 用临时 -c 把 model_provider 指到本机代理（不写 ~/.codex/config.toml）
 * - 代理剥离 /responses 中的 input_image 块 → 视觉模型转文字 → 注入 instructions 转发原上游
 * - 退出 Codex 后改写停止
 */
export async function runCodexWrapped(
  codexArgs: string[] = [],
  options: RunCodexWrappedOptions = {},
): Promise<number> {
  const ready = checkCodexWrapReady(process.env, { upstreamOverride: options.upstream })
  if (!ready.ok) {
    console.error(pc.red('vision-relay codex 启动前检查未通过：'))
    for (const i of ready.items) {
      if (!i.ok) console.error(pc.red(`  ✗ ${i.label}${i.detail ? ` — ${i.detail}` : ''}`))
    }
    return 1
  }

  const { config } = loadConfig()
  const resolved = resolveCodexUpstream(process.env, { upstreamOverride: options.upstream })
  try {
    await probeUpstream(resolved.upstream)
  } catch (e) {
    console.error(pc.red('vision-relay codex 启动前检查未通过：'))
    console.error(pc.red(`  ✗ 编码上游可达性 — ${(e as Error).message}`))
    return 1
  }

  const proxy = await startSessionProxy({ config, upstreamBaseUrl: resolved.upstream })
  const overrides = buildCodexProviderOverrides(proxy.baseUrl, resolved)

  if (!options.quiet) {
    const wireApi = resolved.provider?.wireApi || 'responses'
    console.error(pc.dim(`vision-relay 会话改写: ${proxy.baseUrl}`))
    console.error(pc.dim(`编码上游（${resolved.source}）: ${resolved.upstream}`))
    console.error(
      pc.dim(`视觉模型: ${config.vision.model} @ ${config.vision.baseUrl}（${config.vision.type}）`),
    )
    console.error(
      pc.dim(`Codex provider: ${CODEX_WRAP_PROVIDER_ID}（wire_api=${wireApi}, websockets=off, 不写 config.toml）`),
    )
    console.error('')
  }

  const { command: bin, useShell } = resolveCodexBin()
  const argv = buildCodexArgv(overrides, codexArgs)

  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(bin, argv, {
      env: { ...process.env },
      stdio: 'inherit',
      shell: useShell,
      windowsHide: true,
    })
    const shutdown = async (code: number) => {
      try {
        await proxy.close()
      } catch {}
      resolve(code)
    }
    child.on('error', async (err) => {
      console.error(pc.red(`无法启动 ${bin}: ${err.message}`))
      await shutdown(1)
    })
    child.on('exit', (code, signal) => {
      void shutdown(code ?? (signal ? 1 : 0))
    })
    const onSignal = (sig: NodeJS.Signals) => {
      try {
        child.kill(sig)
      } catch {}
    }
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
  })

  return exitCode
}
