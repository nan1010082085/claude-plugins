import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import pc from 'picocolors'
import { loadConfig, validateConfig } from './config.js'
import { claudeSettingsPath, isWindows } from './paths.js'
import { isLoopbackHost } from './rewrite.js'
import { startSessionProxy } from './session-proxy.js'

/** 判断 URL 是否指向本机（含 IPv4-mapped）。本机地址是合法上游（cc-switch 聚合模式、本地代理） */
export function isLoopbackBaseUrl(url: string): boolean {
  try {
    return isLoopbackHost(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * 解析 Claude Code 当前编码上游。
 * 优先级：进程环境 → ~/.claude/settings.json env（cc-switch 常写这里）。
 * 本机地址（cc-switch 聚合模式 127.0.0.1:15721 等本地代理）是合法上游，
 * vr 会话代理只负责改写贴图后转发给它；环路由 startSessionProxy 的
 * 「上游=代理自身端口」检查兜底。
 * 不修改任何磁盘配置。
 */
export function resolveClaudeUpstream(env: NodeJS.ProcessEnv = process.env): {
  upstream: string
  source: 'env' | 'settings'
} {
  const fromEnv = env.ANTHROPIC_BASE_URL?.trim()
  if (fromEnv) {
    return { upstream: fromEnv.replace(/\/+$/, ''), source: 'env' }
  }

  const settingsPath = claudeSettingsPath()
  if (existsSync(settingsPath)) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
        env?: Record<string, string>
      }
      const fromSettings = settings.env?.ANTHROPIC_BASE_URL?.trim()
      if (fromSettings) {
        return { upstream: fromSettings.replace(/\/+$/, ''), source: 'settings' }
      }
    } catch (e) {
      throw new Error(`读取 ${settingsPath} 失败: ${(e as Error).message}`)
    }
  }

  throw new Error(
    '未找到可用的 ANTHROPIC_BASE_URL（环境变量或 ~/.claude/settings.json）。请先用 cc-switch 配置编码模型上游',
  )
}

/**
 * 启动前上游可达性探测：任意 HTTP 响应（含 404/401）都算可达；
 * 连接被拒 / 超时则报清晰错误（常见于旧代理残留地址、cc-switch 聚合代理未启动）。
 */
export async function probeUpstream(baseUrl: string, timeoutMs = 5000): Promise<void> {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error(`无效上游地址: ${baseUrl}`)
  }
  try {
    await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    const msg = (e as Error).message ?? String(e)
    if (msg.includes('timeout') || msg.includes('Timeout') || (e as Error).name === 'TimeoutError') {
      throw new Error(`上游 ${baseUrl} ${timeoutMs}ms 内无响应（请检查上游代理是否启动）`)
    }
    throw new Error(
      `上游 ${baseUrl} 无法连接（${msg}）。若是本机地址，请确认对应代理（如 cc-switch 聚合代理）已启动，或清理旧代理残留配置`,
    )
  }
}

/** 会话包装启动前检查项（供 doctor / claude 命令共用） */
export function checkClaudeWrapReady(env: NodeJS.ProcessEnv = process.env): {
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
    const { upstream, source } = resolveClaudeUpstream(env)
    upstreamOk = true
    upstreamDetail = `${upstream}（来源: ${source}）`
  } catch (e) {
    upstreamDetail = (e as Error).message
  }
  items.push({ label: '编码上游 ANTHROPIC_BASE_URL', ok: upstreamOk, detail: upstreamDetail })

  const claudeBin = env.VISION_RELAY_CLAUDE_BIN || 'claude'
  items.push({
    label: 'claude 启动命令',
    ok: true,
    detail: `${claudeBin}（PATH 或 VISION_RELAY_CLAUDE_BIN；启动失败时再报错）`,
  })

  const hard = items.filter((i) => i.label !== 'claude 启动命令')
  return { ok: hard.every((i) => i.ok), items }
}

/**
 * 固定路径的会话 settings 文件。
 * 路径：~/.config/vision-relay/session-settings.json
 * 使用固定路径：Claude Code 只需信任一次，后续启动不再弹确认。
 * 不碰 ~/.claude/settings.json，与 cc-switch 互不干扰。
 */
export function sessionSettingsPath(): string {
  const home = process.env.HOME || process.env.USERPROFILE || ''
  return join(home, '.config', 'vision-relay', 'session-settings.json')
}

/**
 * 写入固定路径的会话 settings 文件。
 * Claude Code 首次加载时会弹信任确认，选 Trust 后不再提示。
 */
export function writeSessionSettingsFile(proxyBaseUrl: string): string {
  const file = sessionSettingsPath()
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(
    file,
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: proxyBaseUrl } }, null, 2) + '\n',
    'utf8',
  )
  return file
}

/** 组装启动参数：`--settings <文件>` + 用户参数 */
export function buildClaudeArgv(settingsFile: string, userArgs: string[]): string[] {
  return ['--settings', settingsFile, ...userArgs]
}

/**
 * Windows 上解析 claude 可执行文件路径。
 * nvm4w 等环境会同时生成 claude（bash 脚本）和 claude.cmd（batch 脚本）。
 * - .exe 可直接 spawn（shell:false）
 * - .cmd/.bat 需要 shell:true（cmd.exe 解释执行）
 * - 无扩展名的 bash 脚本在 Windows 上也无法直接 spawn，需要 shell:true
 *
 * 优先找 claude.cmd（npm 全局安装的标准产物），避免 shell 对 '@' 等特殊字符的处理问题。
 */
export function resolveClaudeBin(): { command: string; useShell: boolean } {
  const envBin = process.env.VISION_RELAY_CLAUDE_BIN
  if (envBin) return { command: envBin, useShell: isWindows() }

  if (!isWindows()) return { command: 'claude', useShell: false }

  // Windows: 用 `where` 找 claude 的真实路径
  // 优先 claude.cmd（nvm4w/npm 全局安装的标准 wrapper），再找 claude
  try {
    for (const target of ['claude.cmd', 'claude']) {
      const r = spawnSync('where', [target], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
      if (r.status === 0 && r.stdout) {
        const first = r.stdout.trim().split(/\r?\n/)[0]!.trim()
        if (first && existsSync(first)) {
          // .cmd/.bat 需要 shell 执行；.exe 可直接 spawn
          const needsShell = /\.(cmd|bat)$/i.test(first)
          return { command: first, useShell: needsShell }
        }
      }
    }
  } catch {}

  // fallback: 用 shell 模式（claude.cmd / claude.exe 在 PATH 中）
  return { command: 'claude', useShell: true }
}

export interface RunClaudeWrappedOptions {
  quiet?: boolean
}

/**
 * 启动会话改写并拉起 Claude Code。
 * - 用固定路径 --settings 文件覆盖 ANTHROPIC_BASE_URL → 本机代理
 * - 不碰 ~/.claude/settings.json，与 cc-switch 互不干扰
 * - 固定路径只需信任一次（首次弹确认，后续不再提示）
 * - 不改模型名 / token / cc-switch 磁盘配置
 * - 出站经本机改写 → 原上游
 */
export async function runClaudeWrapped(claudeArgs: string[] = [], options: RunClaudeWrappedOptions = {}): Promise<number> {
  const ready = checkClaudeWrapReady()
  if (!ready.ok) {
    console.error(pc.red('vision-relay claude 启动前检查未通过：'))
    for (const i of ready.items) {
      if (!i.ok) console.error(pc.red(`  ✗ ${i.label}${i.detail ? ` — ${i.detail}` : ''}`))
    }
    return 1
  }

  const { config } = loadConfig()
  const { upstream, source } = resolveClaudeUpstream()
  try {
    await probeUpstream(upstream)
  } catch (e) {
    console.error(pc.red(`vision-relay claude 启动前检查未通过：`))
    console.error(pc.red(`  ✗ 编码上游可达性 — ${(e as Error).message}`))
    return 1
  }
  const proxy = await startSessionProxy({ config, upstreamBaseUrl: upstream })

  // 写固定路径 --settings 文件，不碰 ~/.claude/settings.json
  const settingsFile = writeSessionSettingsFile(proxy.baseUrl)

  // 非静默模式下输出诊断信息
  if (!options.quiet) {
    console.error(pc.dim(`vision-relay 会话改写: ${proxy.baseUrl}`))
    console.error(pc.dim(`编码上游（${source}）: ${upstream}`))
    console.error(pc.dim(`视觉模型: ${config.vision.model} @ ${config.vision.baseUrl}（${config.vision.type}）`))
    console.error(pc.dim(`settings 覆盖: ${settingsFile}`))
    console.error('')
  }

  const { command: bin, useShell } = resolveClaudeBin()
  const settingsArgs = buildClaudeArgv(settingsFile, claudeArgs)

  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(bin, settingsArgs, {
      env: { ...process.env, ANTHROPIC_BASE_URL: proxy.baseUrl },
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
