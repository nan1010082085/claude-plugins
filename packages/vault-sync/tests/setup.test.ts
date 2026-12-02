import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runSetup } from '../src/setup.js'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'vault-sync-setup-'))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('runSetup', () => {
  it('全新环境：接线 Claude Code / Codex MCP 并安装双 skill', async () => {
    const { actions, failures } = await runSetup({ home })
    expect(failures).toBe(0)
    expect(actions.filter(a => a.action === 'added').length).toBeGreaterThanOrEqual(4)
    const claude = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'))
    expect(claude.mcpServers['vault-sync']).toMatchObject({ command: 'vault-sync', args: ['mcp'] })
    expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf8')).toContain('[mcp_servers.vault-sync]')
    expect(existsSync(join(home, '.codex', 'skills', 'vault-sync', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(home, '.claude', 'skills', 'vault-sync', 'SKILL.md'))).toBe(true)
  })

  it('幂等：重复执行全部 skipped 且不产生重复块', async () => {
    await runSetup({ home })
    const before = readFileSync(join(home, '.codex', 'config.toml'), 'utf8')
    const { actions, failures } = await runSetup({ home })
    expect(failures).toBe(0)
    expect(actions.every(a => a.action === 'skipped')).toBe(true)
    expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf8')).toBe(before)
  })

  it('保留宿主自有配置不动', async () => {
    mkdirSync(join(home, '.codex'), { recursive: true })
    writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-x"\n\n[mcp_servers.memory]\ncommand = "mem"\n')
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } }, extra: 1 }))
    await runSetup({ home })
    const claude = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'))
    expect(claude.mcpServers.other).toMatchObject({ command: 'x' })
    expect(claude.extra).toBe(1)
    const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8')
    expect(toml).toContain('model = "gpt-x"')
    expect(toml).toContain('[mcp_servers.memory]')
    expect(toml.match(/\[mcp_servers\.vault-sync\]/g)).toHaveLength(1)
  })
})
