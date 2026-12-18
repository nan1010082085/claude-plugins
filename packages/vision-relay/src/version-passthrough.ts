import { spawn } from 'node:child_process'
import { isWindows } from './paths.js'
import { parseCodexArgs, resolveCodexBin } from './wrap-codex.js'
import { resolveClaudeBin } from './wrap-claude.js'
import { isWrappedAgentInvocation } from './wrap-agent.js'

/** 版本探测参数：仅这些 flag 时才直接透传给被包裹的 CLI */
const VERSION_FLAGS = new Set(['--version', '-V'])
/** Claude Code 支持 -v / -V / --version */
const CLAUDE_VERSION_FLAGS = new Set(['--version', '-v', '-V'])

export function isVersionProbeArgs(
  args: string[],
  flags: Set<string> = VERSION_FLAGS,
): boolean {
  return args.length > 0 && args.every((a) => flags.has(a))
}

export interface VersionPassthroughCommand {
  command: string
  args: string[]
  useShell: boolean
}

/**
 * 识别 `vr <agent> ... --version` 这类版本探测，返回需要直接执行的底层命令。
 *
 * 必须绕过会话包装：`--version` 不再被 commander 的全局 `.version()` 截获（否则
 * 输出的是 vision-relay 自己的版本号，Orca 等宿主会误判 agent CLI 版本过旧），
 * 且版本探测不需要起会话代理 / 探测编码上游。
 */
export function detectVersionPassthrough(argv: string[]): VersionPassthroughCommand | null {
  const first = argv[2]
  if (!first || first.startsWith('-')) return null

  if (first === 'codex') {
    let parsed: ReturnType<typeof parseCodexArgs>
    try {
      parsed = parseCodexArgs(argv.slice(3))
    } catch {
      return null
    }
    if (!isVersionProbeArgs(parsed.args)) return null
    const bin = resolveCodexBin()
    return { command: bin.command, args: parsed.args, useShell: bin.useShell }
  }

  if (first === 'claude') {
    const raw = argv.slice(3).filter((a) => a !== '-q' && a !== '--quiet')
    if (!isVersionProbeArgs(raw, CLAUDE_VERSION_FLAGS)) return null
    const bin = resolveClaudeBin()
    return { command: bin.command, args: raw, useShell: bin.useShell }
  }

  const dynamic = isWrappedAgentInvocation(argv)
  if (dynamic && isVersionProbeArgs(dynamic.args)) {
    return { command: dynamic.agent, args: dynamic.args, useShell: isWindows() }
  }
  return null
}

/** 直接执行底层 CLI 的版本探测（stdio 透传，不启动会话代理） */
export async function runVersionPassthrough(cmd: VersionPassthroughCommand): Promise<number> {
  return await new Promise<number>((resolve) => {
    const child = spawn(cmd.command, cmd.args, {
      env: { ...process.env },
      stdio: 'inherit',
      shell: cmd.useShell,
      windowsHide: true,
    })
    child.on('error', (err) => {
      console.error(`无法启动 ${cmd.command}: ${err.message}`)
      resolve(1)
    })
    child.on('exit', (code, signal) => {
      resolve(code ?? (signal ? 1 : 0))
    })
  })
}
