import { spawn } from 'node:child_process'
import pc from 'picocolors'
import { loadConfig, validateConfig } from './config.js'
import { isWindows } from './paths.js'
import { startSessionProxy } from './session-proxy.js'
import { probeUpstream } from './wrap-claude.js'

/** 通用包裹默认注入的环境变量：主流 agent CLI 读这两个之一作为编码上游 base URL */
export const DEFAULT_WRAP_ENV = ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL'] as const

export interface ParsedWrapArgs {
  upstream?: string
  port?: number
  env: string[]
  quiet: boolean
  /** 被包裹的命令与参数（第一个非选项 token 起） */
  command: string[]
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * 解析 `vr wrap` 后的参数：
 *   --upstream <url> | --upstream=<url>
 *   --port <n> | --port=<n>
 *   --env <VAR>[,VAR...]（可重复）
 *   -q | --quiet
 *   -- <command> [args...]
 */
export function parseWrapArgs(raw: string[]): ParsedWrapArgs {
  const out: ParsedWrapArgs = { env: [], quiet: false, command: [] }
  const pushEnv = (spec: string) => {
    for (const name of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!ENV_NAME_RE.test(name)) throw new Error(`无效的环境变量名: ${name}`)
      if (!out.env.includes(name)) out.env.push(name)
    }
  }
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i]!
    if (a === '--') {
      out.command = raw.slice(i + 1)
      break
    }
    if (!a.startsWith('-')) {
      out.command = raw.slice(i)
      break
    }
    if (a === '-q' || a === '--quiet') {
      out.quiet = true
      continue
    }
    if (a === '--upstream') {
      const v = raw[++i]
      if (v === undefined) throw new Error('--upstream 需要一个 URL')
      out.upstream = v
      continue
    }
    if (a.startsWith('--upstream=')) {
      out.upstream = a.slice('--upstream='.length)
      continue
    }
    if (a === '--port') {
      const v = raw[++i]
      if (v === undefined) throw new Error('--port 需要一个端口号')
      out.port = parsePort(v)
      continue
    }
    if (a.startsWith('--port=')) {
      out.port = parsePort(a.slice('--port='.length))
      continue
    }
    if (a === '--env') {
      const v = raw[++i]
      if (v === undefined) throw new Error('--env 需要一个环境变量名')
      pushEnv(v)
      continue
    }
    if (a.startsWith('--env=')) {
      pushEnv(a.slice('--env='.length))
      continue
    }
    throw new Error(`未知选项 ${a}（被包裹命令的参数请放在 -- 之后）`)
  }
  if (!out.command.length) throw new Error('缺少要启动的命令（用法: vision-relay wrap --upstream <url> -- <command> [args...]）')
  return out
}

function parsePort(raw: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`无效端口: ${raw}`)
  return n
}

/** 为被包裹子进程构造环境变量：注入的上游变量指向本机代理 */
export function buildWrapEnv(
  baseEnv: NodeJS.ProcessEnv,
  proxyBaseUrl: string,
  extraEnvNames: string[] = [],
): NodeJS.ProcessEnv {
  const names = [...DEFAULT_WRAP_ENV, ...extraEnvNames]
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  for (const name of names) env[name] = proxyBaseUrl
  return env
}

export interface RunWrappedAgentOptions {
  upstream: string
  port?: number
  env?: string[]
  quiet?: boolean
  command: string[]
}

/**
 * 通用包裹启动：起会话代理（Anthropic / OpenAI chat / Responses 改写全支持），
 * 给子进程注入 upstream 环境变量后 spawn。<agent> 无内置快捷命令时使用。
 */
export async function runWrappedAgent(options: RunWrappedAgentOptions): Promise<number> {
  const { config, exists } = loadConfig()
  const errs = exists ? validateConfig(config) : ['配置不存在']
  if (!exists || errs.length) {
    console.error(pc.red('vision-relay wrap 启动前检查未通过：'))
    if (!exists) console.error(pc.red('  ✗ 视觉配置文件 — 运行 vision-relay init'))
    else console.error(pc.red(`  ✗ 视觉配置不完整 — ${errs.join('; ')}`))
    return 1
  }

  let upstream: string
  try {
    const trimmed = options.upstream.trim()
    if (!/^https?:\/\//i.test(trimmed)) throw new Error('必须是 http(s) 地址')
    new URL(trimmed)
    upstream = trimmed.replace(/\/+$/, '')
  } catch (e) {
    console.error(pc.red(`vision-relay wrap 启动前检查未通过：`))
    console.error(pc.red(`  ✗ --upstream 无效 — ${(e as Error).message}`))
    return 1
  }

  try {
    await probeUpstream(upstream)
  } catch (e) {
    console.error(pc.red('vision-relay wrap 启动前检查未通过：'))
    console.error(pc.red(`  ✗ 编码上游可达性 — ${(e as Error).message}`))
    return 1
  }

  const [bin, ...args] = options.command
  if (!bin) {
    console.error(pc.red('缺少要启动的命令'))
    return 1
  }

  const proxy = await startSessionProxy({ config, upstreamBaseUrl: upstream, port: options.port })
  const env = buildWrapEnv(process.env, proxy.baseUrl, options.env ?? [])
  const injected = [...DEFAULT_WRAP_ENV, ...(options.env ?? [])]

  if (!options.quiet) {
    console.error(pc.dim(`vision-relay 会话改写: ${proxy.baseUrl}`))
    console.error(pc.dim(`编码上游: ${upstream}`))
    console.error(pc.dim(`视觉模型: ${config.vision.model} @ ${config.vision.baseUrl}（${config.vision.type}）`))
    console.error(pc.dim(`已注入环境变量: ${injected.join(', ')} → ${proxy.baseUrl}`))
    console.error(pc.dim(`启动命令: ${options.command.join(' ')}`))
    console.error('')
  }

  const useShell = isWindows() && /\.(cmd|bat)$/i.test(bin)
  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(bin, args, {
      env,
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
