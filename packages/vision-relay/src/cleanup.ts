import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  agentsSkillsDir,
  claudeConfigDir,
  claudeSettingsPath,
  claudeUserMcpPath,
  codexHome,
  cursorConfigDir,
  geminiConfigDir,
  opencodeConfigDir,
  piAgentDir,
} from './paths.js'
import { binExists, isTerminalInstalled, TERMINAL_LABELS, type TerminalId } from './setup.js'

export interface ResidueItem {
  terminal: TerminalId
  label: string
  path: string
  /** file=整文件删除；entry=从混合配置中摘除 vision-relay 条目 */
  kind: 'file' | 'entry'
  /** kind=entry 时的摘除方式 */
  strip?: 'json-mcp' | 'json-mcp-alt' | 'hooks-json' | 'toml-mcp'
}

function readText(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function hasVisionRelay(path: string): boolean {
  return existsSync(path) && readText(path).includes('vision-relay')
}

/** 各终端的 vision-relay 落盘目标（与 setup 写入位置一一对应） */
function targetsFor(t: TerminalId): ResidueItem[] {
  switch (t) {
    case 'claude-code':
      return [
        { terminal: t, label: 'hook (UserPromptSubmit)', path: claudeSettingsPath(), kind: 'entry', strip: 'hooks-json' },
        { terminal: t, label: 'MCP', path: claudeUserMcpPath(), kind: 'entry', strip: 'json-mcp' },
        { terminal: t, label: '/vision 命令', path: join(claudeConfigDir(), 'commands', 'vision.md'), kind: 'file' },
      ]
    case 'codex':
      return [
        { terminal: t, label: 'MCP server', path: join(codexHome(), 'config.toml'), kind: 'entry', strip: 'toml-mcp' },
        { terminal: t, label: 'hook (UserPromptSubmit)', path: join(codexHome(), 'hooks.json'), kind: 'entry', strip: 'hooks-json' },
        { terminal: t, label: '$vision skill', path: join(codexHome(), 'skills', 'vision', 'SKILL.md'), kind: 'file' },
      ]
    case 'opencode':
      return [
        { terminal: t, label: 'MCP server', path: join(opencodeConfigDir(), 'opencode.json'), kind: 'entry', strip: 'json-mcp-alt' },
        { terminal: t, label: '/vision 命令', path: join(opencodeConfigDir(), 'command', 'vision.md'), kind: 'file' },
      ]
    case 'cursor':
      return [{ terminal: t, label: 'MCP server', path: join(cursorConfigDir(), 'mcp.json'), kind: 'entry', strip: 'json-mcp' }]
    case 'pi':
      return [{ terminal: t, label: 'MCP server', path: join(piAgentDir(), 'mcp.json'), kind: 'entry', strip: 'json-mcp' }]
    case 'gemini-cli':
      return [
        { terminal: t, label: 'MCP server', path: join(geminiConfigDir(), 'settings.json'), kind: 'entry', strip: 'json-mcp' },
        { terminal: t, label: 'vision skill', path: join(geminiConfigDir(), 'skills', 'vision', 'SKILL.md'), kind: 'file' },
      ]
    case 'antigravity':
      return []
  }
}

/** 失效机制文件：无论宿主是否安装都该清（Codex 旧 prompts 死位置） */
function obsoleteFiles(): string[] {
  return [join(codexHome(), 'prompts', 'vision.md')]
}

export function findResidues(
  binCheck: (bin: string) => boolean = binExists,
  fileExists: (path: string) => boolean = existsSync,
): ResidueItem[] {
  const installed = (t: TerminalId): boolean => isTerminalInstalled(t, binCheck, fileExists).installed
  const out: ResidueItem[] = []
  for (const t of Object.keys(TERMINAL_LABELS) as TerminalId[]) {
    if (installed(t)) continue
    for (const item of targetsFor(t)) {
      if (hasVisionRelay(item.path)) out.push(item)
    }
  }
  for (const p of obsoleteFiles()) {
    if (existsSync(p)) out.push({ terminal: 'codex', label: '失效机制文件', path: p, kind: 'file' })
  }
  // 共享 skill：仅当 Pi 与 opencode 均未安装时才删
  const sharedSkill = join(agentsSkillsDir(), 'vision', 'SKILL.md')
  if (!installed('pi') && !installed('opencode') && hasVisionRelay(sharedSkill)) {
    out.push({ terminal: 'pi', label: '共享 skill', path: sharedSkill, kind: 'file' })
  }
  return out
}

/** JSON 外科手术：删除指定嵌套键（mcpServers| mcp 下的 vision-relay），其余内容保留 */
function stripJsonEntry(path: string, keys: string[][]): boolean {
  let config: Record<string, unknown>
  try {
    config = JSON.parse(readText(path) || '{}') as Record<string, unknown>
  } catch {
    return false
  }
  let changed = false
  for (const keyPath of keys) {
    const [parent, child] = keyPath
    const bag = config[parent] as Record<string, unknown> | undefined
    if (bag && child in bag) {
      delete bag[child]
      changed = true
    }
  }
  if (changed) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(config, null, 2) + '\n')
  }
  return changed
}

/** hooks.json / settings.json hooks：逐事件剔除 command 含 vision-relay 的 hook */
function stripHooksJson(path: string): boolean {
  let root: Record<string, unknown>
  try {
    root = JSON.parse(readText(path) || '{}') as Record<string, unknown>
  } catch {
    return false
  }
  const hooksRoot = (root.hooks ?? {}) as Record<string, unknown>
  let changed = false
  for (const [event, entries] of Object.entries(hooksRoot)) {
    if (!Array.isArray(entries)) continue
    const kept = entries
      .map((entry) => {
        const e = entry as { hooks?: Array<{ command?: string }> }
        if (!Array.isArray(e.hooks)) return entry
        const before = e.hooks.length
        const filtered = e.hooks.filter((h) => !(typeof h.command === 'string' && h.command.includes('vision-relay')))
        if (filtered.length !== before) changed = true
        return { ...e, hooks: filtered }
      })
      .filter((entry) => {
        const e = entry as { hooks?: unknown[] }
        return !Array.isArray(e.hooks) || e.hooks.length > 0
      })
    hooksRoot[event] = kept
  }
  if (changed) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(root, null, 2) + '\n')
  }
  return changed
}

/** TOML 外科手术：删除 [mcp_servers.vision-relay] 整段（到下一个 [ 段为止） */
function stripTomlMcp(path: string): boolean {
  const text = readText(path)
  if (!text.includes('[mcp_servers.vision-relay]')) return false
  const lines = text.split('\n')
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    if (line.trim() === '[mcp_servers.vision-relay]') {
      skipping = true
      continue
    }
    if (skipping && line.trim().startsWith('[')) skipping = false
    if (!skipping) out.push(line)
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, out.join('\n'))
  return true
}

export function cleanupResidue(items: ResidueItem[], dryRun: boolean): string[] {
  const log: string[] = []
  for (const item of items) {
    if (dryRun) {
      log.push(`[dry-run] 将清理 ${item.label}: ${item.path}`)
      continue
    }
    if (item.kind === 'file') {
      rmSync(item.path, { force: true })
      // 顺手清掉空的 vision/ 目录（非空则保留）
      const dir = dirname(item.path)
      if (basename(dir) === 'vision') {
        try {
          rmdirSync(dir)
        } catch {}
      }
      log.push(`已删除 ${item.label}: ${item.path}`)
      continue
    }
    let changed = false
    if (item.strip === 'json-mcp') changed = stripJsonEntry(item.path, [['mcpServers', 'vision-relay']])
    else if (item.strip === 'json-mcp-alt') changed = stripJsonEntry(item.path, [['mcp', 'vision-relay']])
    else if (item.strip === 'hooks-json') changed = stripHooksJson(item.path)
    else if (item.strip === 'toml-mcp') changed = stripTomlMcp(item.path)
    log.push(changed ? `已摘除 ${item.label} 条目: ${item.path}` : `无需改动 ${item.label}: ${item.path}`)
  }
  return log
}
