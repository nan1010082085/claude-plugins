import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanupResidue, findResidues } from '../src/cleanup.js'

let home: string
let realHome: string
let realCodexHome: string | undefined

const noBin = () => false
const noFile = () => false

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'vb-cleanup-'))
  realHome = process.env.HOME!
  realCodexHome = process.env.CODEX_HOME
  process.env.HOME = home
  process.env.CODEX_HOME = join(home, '.codex')
})

afterEach(() => {
  process.env.HOME = realHome
  if (realCodexHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = realCodexHome
})

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

describe('findResidues', () => {
  it('未安装宿主的 vision-relay 痕迹进残留清单', () => {
    write(join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ mcp: { 'vision-relay': { type: 'local' } } }))
    write(join(home, '.config', 'opencode', 'command', 'vision.md'), 'vision-relay describe')
    const items = findResidues(noBin, noFile)
    expect(items.map((i) => i.path)).toEqual([
      join(home, '.config', 'opencode', 'opencode.json'),
      join(home, '.config', 'opencode', 'command', 'vision.md'),
    ])
  })

  it('宿主自有配置不含 vision-relay 不进清单', () => {
    write(join(home, '.pi', 'agent', 'mcp.json'), JSON.stringify({ mcpServers: { mindos: { command: 'x' } } }))
    write(join(home, '.gemini', 'settings.json'), JSON.stringify({ hooks: {} }))
    expect(findResidues(noBin, noFile)).toEqual([])
  })

  it('已安装宿主的接线不进清单', () => {
    write(join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ mcp: { 'vision-relay': {} } }))
    const binCheck = (b: string) => b === 'opencode'
    expect(findResidues(binCheck, noFile)).toEqual([])
  })

  it('失效 prompts/vision.md 无论 codex 安装与否都进清单', () => {
    write(join(home, '.codex', 'prompts', 'vision.md'), 'dead')
    const binCheck = (b: string) => b === 'codex'
    const items = findResidues(binCheck, noFile)
    expect(items).toHaveLength(1)
    expect(items[0].label).toBe('失效机制文件')
  })
})

describe('cleanupResidue', () => {
  it('混合配置外科手术：只摘 vision-relay，其余键保留', () => {
    const p = join(home, '.config', 'opencode', 'opencode.json')
    write(
      p,
      JSON.stringify({ theme: 'dark', mcp: { 'vision-relay': { type: 'local' }, other: { command: 'x' } } }, null, 2),
    )
    const items = findResidues(noBin, noFile)
    cleanupResidue(items, false)
    const config = JSON.parse(readFileSync(p, 'utf8'))
    expect(config.theme).toBe('dark')
    expect(config.mcp.other).toEqual({ command: 'x' })
    expect(config.mcp['vision-relay']).toBeUndefined()
  })

  it('hooks.json 逐事件剔除 vision-relay hook，其他 hook 保留', () => {
    const p = join(home, '.codex', 'hooks.json')
    write(
      p,
      JSON.stringify({
        hooks: {
          UserPromptSubmit: [
            { matcher: '', hooks: [{ type: 'command', command: 'vision-relay hook' }] },
            { matcher: '', hooks: [{ type: 'command', command: 'other-tool' }] },
          ],
        },
      }),
    )
    // codex 未安装（noBin）→ hooks.json 含 vision-relay → 进清单
    const items = findResidues(noBin, noFile)
    cleanupResidue(items, false)
    const root = JSON.parse(readFileSync(p, 'utf8'))
    const entries = root.hooks.UserPromptSubmit
    expect(entries).toHaveLength(1)
    expect(entries[0].hooks[0].command).toBe('other-tool')
  })

  it('整文件删除（command/vision.md），目录残留不影响', () => {
    const p = join(home, '.config', 'opencode', 'command', 'vision.md')
    write(p, 'vision-relay describe')
    cleanupResidue(findResidues(noBin, noFile), false)
    expect(existsSync(p)).toBe(false)
  })

  it('TOML 摘除 [mcp_servers.vision-relay] 段，其余段保留', () => {
    const p = join(home, '.codex', 'config.toml')
    write(p, 'model = "gpt"\n\n[mcp_servers.vision-relay]\ntype = "stdio"\ncommand = "vision-relay"\n\n[mcp_servers.other]\ncommand = "x"\n')
    cleanupResidue(findResidues(noBin, noFile), false)
    const text = readFileSync(p, 'utf8')
    expect(text).toContain('model = "gpt"')
    expect(text).toContain('[mcp_servers.other]')
    expect(text).not.toContain('vision-relay')
  })

  it('dry-run 不落盘', () => {
    const p = join(home, '.config', 'opencode', 'command', 'vision.md')
    write(p, 'vision-relay describe')
    const log = cleanupResidue(findResidues(noBin, noFile), true)
    expect(log.some((l) => l.includes('[dry-run]'))).toBe(true)
    expect(existsSync(p)).toBe(true)
  })
})
