import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface SetupAction {
  host: string
  action: 'added' | 'skipped'
  detail: string
}

export interface SetupReport {
  actions: SetupAction[]
  failures: number
}

const SKILL_FRONTMATTER = `---
name: vault-sync
description: 检查或同步本地项目文档到 Obsidian Vault（只读计划或补缺链接）
---`

const SKILL_BODY = `
用户请求：$ARGUMENTS

## 用途

项目目录保存文档原件，Vault 保存主页与软链接：
- **check**（默认）：只读检查同步状态与缺口（不写任何文件）
- **sync**：创建缺失主页与软链接、更新主页托管段、标记废弃清单（**永不删除文件**）

## 执行步骤

1. 解析参数：第一个词是 \`check\` 或 \`sync\`（缺省=check）；其余为项目名，\`all\` 或省略=全部。
2. 优先调用 MCP 工具（\`vault-sync\` server）：
   - check → \`vault_sync_check\`（\`{ project? }\`）
   - sync → \`vault_sync_apply\`（**必须显式** \`{ project: "名字" }\` 或 \`{ all: true }\`）
3. MCP 不可用时退回 shell：\`vault-sync --check [项目] --json\` / \`vault-sync [项目]\`。
4. 汇报：逐项目 \`ok/todo/conflict/manual/deprecated\` 计数；冲突列原因（保留现场待人工）；sync 列已应用/失败条目。

## 硬限制

- check **不得**产生任何写入。
- sync 前必须明确目标项目（或明确说全部）；禁止猜测执行。
- 永不删除 vault 内文档与链接（仅清理自身崩溃残留的临时文件）；源已移除的条目只标「废弃」。
`

export const SKILL_MARKDOWN = SKILL_FRONTMATTER + '\n' + SKILL_BODY

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function wireClaudeCode(home: string): Promise<SetupAction> {
  const file = join(home, '.claude.json')
  const host = 'Claude Code'
  let data: Record<string, unknown> = {}
  const existing = await readOrNull(file)
  if (existing) {
    try {
      data = JSON.parse(existing) as Record<string, unknown>
    } catch {
      return { host, action: 'skipped', detail: file + ' 不是合法 JSON，未改动（请手动检查）' }
    }
  }
  const servers = (data.mcpServers ?? {}) as Record<string, unknown>
  const entry = servers['vault-sync'] as { command?: string; args?: string[] } | undefined
  if (entry && entry.command === 'vault-sync') {
    return { host, action: 'skipped', detail: 'mcpServers.vault-sync 已存在' }
  }
  servers['vault-sync'] = { type: 'stdio', command: 'vault-sync', args: ['mcp'] }
  data.mcpServers = servers
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(data, null, 2) + '\n')
  return { host, action: 'added', detail: 'mcpServers.vault-sync → vault-sync mcp' }
}

async function wireCodex(home: string): Promise<SetupAction> {
  const file = join(home, '.codex', 'config.toml')
  const host = 'Codex'
  const existing = (await readOrNull(file)) ?? ''
  if (existing.includes('[mcp_servers.vault-sync]')) {
    return { host, action: 'skipped', detail: 'config.toml 已含 [mcp_servers.vault-sync]' }
  }
  const block = '\n[mcp_servers.vault-sync]\ntype = "stdio"\ncommand = "vault-sync"\nargs = ["mcp"]\n'
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, existing.replace(/\s*$/, '\n') + block)
  return { host, action: 'added', detail: 'config.toml 追加 [mcp_servers.vault-sync]' }
}

async function installSkill(home: string, host: string, skillDir: string): Promise<SetupAction> {
  const file = join(home, skillDir, 'vault-sync', 'SKILL.md')
  if (await readOrNull(file)) {
    return { host, action: 'skipped', detail: skillDir + '/vault-sync 已存在' }
  }
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, SKILL_MARKDOWN)
  return { host, action: 'added', detail: skillDir + '/vault-sync 已安装' }
}

/**
 * 接线已安装宿主：Claude Code / Codex 的 MCP 配置与 skill。
 * 只补缺失项，宿主自有配置零触碰；幂等可重复执行。
 */
export async function runSetup(options: { home?: string } = {}): Promise<SetupReport> {
  const home = options.home ?? homedir()
  const actions: SetupAction[] = []
  const jobs = [
    () => wireClaudeCode(home),
    () => wireCodex(home),
    () => installSkill(home, 'Claude Code', join('.claude', 'skills')),
    () => installSkill(home, 'Codex', join('.codex', 'skills')),
  ]
  let failures = 0
  for (const job of jobs) {
    try {
      actions.push(await job())
    } catch (error) {
      failures += 1
      actions.push({ host: 'setup', action: 'skipped', detail: '失败: ' + (error instanceof Error ? error.message : String(error)) })
    }
  }
  return { actions, failures }
}
