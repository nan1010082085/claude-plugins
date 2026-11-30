import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildCodexSkillMd,
  buildSharedSkillMd,
  detectTerminals,
  ensureClaudeVisionHook,
  isTerminalInstalled,
  loadBundledCommand,
  setupClaudeCode,
  setupCodex,
  setupCursor,
  setupGemini,
  setupPi,
  writeCommandFile,
} from '../src/setup.js'

let home: string
let realHome: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'vb-setup-'))
  realHome = process.env.HOME!
  process.env.HOME = home
})

afterEach(() => {
  process.env.HOME = realHome
})

function mcpJsonPath(): string {
  return join(home, '.cursor', 'mcp.json')
}

describe('ensureClaudeVisionHook', () => {
  it('补上缺失的 timeout', () => {
    const settings: Record<string, unknown> = {
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'vision-relay hook' }] }],
      },
    }
    const r = ensureClaudeVisionHook(settings)
    expect(r.changed).toBe(true)
    const h = (settings.hooks as { UserPromptSubmit: Array<{ hooks: Array<{ timeout: number }> }> }).UserPromptSubmit[0]
      .hooks[0]
    expect(h.timeout).toBe(120)
  })

  it('过短 timeout 抬到 120', () => {
    const settings: Record<string, unknown> = {
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'vision-relay hook', timeout: 30 }] }],
      },
    }
    expect(ensureClaudeVisionHook(settings).changed).toBe(true)
    const h = (settings.hooks as { UserPromptSubmit: Array<{ hooks: Array<{ timeout: number }> }> }).UserPromptSubmit[0]
      .hooks[0]
    expect(h.timeout).toBe(120)
  })
})

describe('writeCommandFile / 命令模板', () => {
  it('覆盖更新旧版 /vision 模板', () => {
    const path = join(home, '.claude', 'commands', 'vision.md')
    mkdirSync(join(home, '.claude', 'commands'), { recursive: true })
    writeFileSync(path, 'old template')
    expect(writeCommandFile(path, loadBundledCommand('vision.md'))).toBe(true)
    const body = readFileSync(path, 'utf8')
    expect(body).toContain('视觉识别')
    expect(body).toContain('vision-relay describe')
    expect(body).toContain('clipboard')
    expect(writeCommandFile(path, loadBundledCommand('vision.md'))).toBe(false)
  })
})

describe('setupClaudeCode 命令同步', () => {
  it('写入并更新 vision.md', () => {
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(join(home, '.claude', 'settings.json'), '{}')
    setupClaudeCode()
    const path = join(home, '.claude', 'commands', 'vision.md')
    expect(existsSync(path)).toBe(true)
    expect(readFileSync(path, 'utf8')).toContain('vision-relay describe')
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'))
    expect(JSON.stringify(settings)).toContain('timeout')
  })
})

describe('setupCursor', () => {
  it('mcp.json 不存在时创建并写入 vision-relay', () => {
    const log = setupCursor()
    expect(existsSync(mcpJsonPath())).toBe(true)
    const config = JSON.parse(readFileSync(mcpJsonPath(), 'utf8'))
    expect(config.mcpServers['vision-relay']).toMatchObject({ type: 'stdio' })
    expect(log.some((l) => l.includes('mcp.json'))).toBe(true)
  })

  it('保留已有 MCP server，只追加 vision-relay', () => {
    mkdirSync(join(home, '.cursor'), { recursive: true })
    writeFileSync(mcpJsonPath(), JSON.stringify({ mcpServers: { seekstone: { type: 'stdio', command: 'npx' } } }))
    setupCursor()
    const config = JSON.parse(readFileSync(mcpJsonPath(), 'utf8'))
    expect(config.mcpServers.seekstone).toEqual({ type: 'stdio', command: 'npx' })
    expect(config.mcpServers['vision-relay']).toBeDefined()
  })

  it('已配置过时幂等，不重复写入', () => {
    setupCursor()
    const log = setupCursor()
    expect(log).toEqual([])
    const config = JSON.parse(readFileSync(mcpJsonPath(), 'utf8'))
    expect(Object.keys(config.mcpServers).filter((k) => k === 'vision-relay')).toHaveLength(1)
  })

  it('损坏的 mcp.json 不阻断（按空配置重建）', () => {
    mkdirSync(join(home, '.cursor'), { recursive: true })
    writeFileSync(mcpJsonPath(), '{broken json')
    const log = setupCursor()
    expect(log.length).toBeGreaterThan(0)
    const config = JSON.parse(readFileSync(mcpJsonPath(), 'utf8'))
    expect(config.mcpServers['vision-relay']).toBeDefined()
  })
})

describe('buildCodexSkillMd（Codex skill 机制）', () => {
  it('补 name/user-invocable，保留正文与 $ARGUMENTS', () => {
    const md = buildCodexSkillMd()
    expect(md).toContain('name: vision')
    expect(md).toContain('user-invocable: true')
    expect(md).toContain('argument-hint:')
    expect(md).toContain('$ARGUMENTS')
    expect(md).toContain('vision-relay describe')
  })

  it('示例调用名改写为 Codex skill 语法 $vision', () => {
    const md = buildCodexSkillMd()
    expect(md).toContain('$vision ./screenshots/error.png')
    expect(md).not.toContain('/vision ./screenshots')
  })

  it('幂等：已含 name / user-invocable 不重复注入', () => {
    const once = buildCodexSkillMd()
    expect(buildCodexSkillMd(once)).toBe(once)
  })
})

describe('setupPi（MCP ~/.pi/agent/mcp.json + 共享 skill）', () => {
  it('写入 mcp.json（mcpServers 同构）与 ~/.agents/skills/vision/SKILL.md', () => {
    const log = setupPi()
    const mcpPath = join(home, '.pi', 'agent', 'mcp.json')
    expect(existsSync(mcpPath)).toBe(true)
    const config = JSON.parse(readFileSync(mcpPath, 'utf8'))
    expect(config.mcpServers['vision-relay']).toMatchObject({ type: 'stdio' })
    const skillPath = join(home, '.agents', 'skills', 'vision', 'SKILL.md')
    expect(existsSync(skillPath)).toBe(true)
    const md = readFileSync(skillPath, 'utf8')
    expect(md).toContain('name: vision')
    expect(md).toContain('/skill:vision')
    expect(log.some((l) => l.includes('mcp.json'))).toBe(true)
    expect(log.some((l) => l.includes('skill'))).toBe(true)
  })

  it('幂等：重复 setup 不重复写', () => {
    setupPi()
    expect(setupPi()).toEqual([])
  })

  it('共享 skill 保留已有其他内容来源（与 OpenCode 共用一份）', () => {
    expect(buildSharedSkillMd()).toContain('/skill:vision')
    expect(buildSharedSkillMd()).toContain('OpenCode')
  })
})

describe('setupGemini（MCP ~/.gemini/settings.json + skill）', () => {
  it('写入 settings.json mcpServers 与 ~/.gemini/skills/vision/SKILL.md', () => {
    const log = setupGemini()
    const settingsPath = join(home, '.gemini', 'settings.json')
    const config = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(config.mcpServers['vision-relay']).toMatchObject({ command: expect.any(String) })
    const skillPath = join(home, '.gemini', 'skills', 'vision', 'SKILL.md')
    expect(readFileSync(skillPath, 'utf8')).toContain('name: vision')
    expect(log.some((l) => l.includes('settings.json'))).toBe(true)
  })

  it('保留 settings.json 已有配置，只追加 mcpServers.vision-relay', () => {
    mkdirSync(join(home, '.gemini'), { recursive: true })
    writeFileSync(
      join(home, '.gemini', 'settings.json'),
      JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }),
    )
    setupGemini()
    const config = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'))
    expect(config.theme).toBe('dark')
    expect(config.mcpServers.other).toEqual({ command: 'x' })
    expect(config.mcpServers['vision-relay']).toBeDefined()
  })
})

describe('setupCodex skill 机制（2026-11-30 /vision 装不上修复）', () => {
  let prevCodexHome: string | undefined
  beforeEach(() => {
    prevCodexHome = process.env.CODEX_HOME
    process.env.CODEX_HOME = join(home, '.codex')
  })
  afterEach(() => {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = prevCodexHome
  })

  it('写入 ~/.codex/skills/vision/SKILL.md（不再写 prompts）', () => {
    const log = setupCodex()
    const skillPath = join(home, '.codex', 'skills', 'vision', 'SKILL.md')
    expect(existsSync(skillPath)).toBe(true)
    const md = readFileSync(skillPath, 'utf8')
    expect(md).toContain('name: vision')
    expect(md).toContain('user-invocable: true')
    expect(log.some((l) => l.includes('skill'))).toBe(true)
    expect(existsSync(join(home, '.codex', 'prompts', 'vision.md'))).toBe(false)
    // MCP + hook 通道仍写入
    expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf8')).toContain('[mcp_servers.vision-relay]')
    expect(readFileSync(join(home, '.codex', 'hooks.json'), 'utf8')).toContain('vision-relay')
  })

  it('清理失效的 prompts/vision.md 残留', () => {
    const legacy = join(home, '.codex', 'prompts', 'vision.md')
    mkdirSync(dirname(legacy), { recursive: true })
    writeFileSync(legacy, 'dead file')
    const log = setupCodex()
    expect(existsSync(legacy)).toBe(false)
    expect(log.some((l) => l.includes('失效残留'))).toBe(true)
  })

  it('幂等：重复 setup 不重复写 skill', () => {
    setupCodex()
    const log = setupCodex()
    expect(log).toEqual([])
  })
})

describe('detectTerminals 先查 CLI（2026-11-30 假绿灯修复）', () => {
  const noBin = () => false
  const noFile = () => false

  it('配置目录存在但 CLI 未安装 → 不算检测到', () => {
    mkdirSync(join(home, '.codex'), { recursive: true })
    mkdirSync(join(home, '.cursor'), { recursive: true })
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
    mkdirSync(join(home, '.claude'), { recursive: true })
    expect(detectTerminals(noBin, noFile)).toEqual([])
  })

  it('CLI 存在才算安装', () => {
    const binCheck = (b: string) => b === 'claude' || b === 'codex'
    expect(detectTerminals(binCheck, noFile)).toEqual(['claude-code', 'codex'])
    expect(isTerminalInstalled('opencode', binCheck, noFile).installed).toBe(false)
    expect(isTerminalInstalled('claude-code', binCheck, noFile)).toEqual({ installed: true, via: 'claude' })
  })

  it('cursor 接受 cursor-agent / Cursor.app 作为安装依据', () => {
    expect(isTerminalInstalled('cursor', (b) => b === 'cursor-agent', noFile)).toEqual({
      installed: true,
      via: 'cursor-agent',
    })
    expect(isTerminalInstalled('cursor', noBin, (p) => p === '/Applications/Cursor.app')).toEqual({
      installed: true,
      via: 'Cursor.app',
    })
    expect(isTerminalInstalled('cursor', noBin, noFile).installed).toBe(false)
  })

  it('新宿主 pi / gemini / agy 按二进制检测', () => {
    const binCheck = (b: string) => b === 'pi' || b === 'gemini' || b === 'agy'
    expect(detectTerminals(binCheck, noFile)).toEqual(['pi', 'gemini-cli', 'antigravity'])
    expect(isTerminalInstalled('pi', noBin, noFile).installed).toBe(false)
    expect(isTerminalInstalled('antigravity', binCheck, noFile).via).toBe('agy')
  })
})
