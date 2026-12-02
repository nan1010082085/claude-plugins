import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const cliPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js')

let root: string
let workRoot: string
let vaultRoot: string
let xdg: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-cli-'))
  workRoot = join(root, 'work')
  vaultRoot = join(root, 'vault')
  xdg = join(root, 'xdg')
  mkdirSync(xdg, { recursive: true })
  mkdirSync(vaultRoot, { recursive: true })
  for (const name of ['alpha', 'beta']) {
    mkdirSync(join(workRoot, name), { recursive: true })
    writeFileSync(join(workRoot, name, 'README.md'), '# ' + name)
    writeFileSync(join(workRoot, name, 'CLAUDE.md'), '# c')
    writeFileSync(join(workRoot, name, 'AGENTS.md'), '# a')
    mkdirSync(join(workRoot, name, 'docs'))
  }
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

interface Run {
  code: number
  stdout: string
  stderr: string
}

async function cli(args: string[]): Promise<Run> {
  try {
    const { stdout, stderr } = await exec(process.execPath, [cliPath, ...args, '--work-root', workRoot, '--vault-root', vaultRoot], {
      env: { ...process.env, XDG_CONFIG_HOME: xdg },
    })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string }
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

function snapshot(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(d, entry.name)
      const rel = full.slice(dir.length + 1)
      if (entry.isSymbolicLink()) out.push(rel + ' -> ' + readlinkSync(full))
      else if (entry.isDirectory()) {
        out.push(rel + '/')
        walk(full)
      } else out.push(rel + ' ' + statSync(full).size)
    }
  }
  try {
    walk(dir)
  } catch {
    out.push('(missing)')
  }
  return out
}

describe('vault-sync CLI', () => {
  it('--help 与 --version 正常', async () => {
    const help = await cli(['--help'])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain('vault-sync')
    expect(help.stdout).toContain('--check')
    const version = await cli(['--version'])
    expect(version.code).toBe(0)
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('旧调用一：无参数全量同步', async () => {
    const run = await cli([])
    expect(run.code).toBe(0)
    expect(existsSync(join(vaultRoot, 'projects', 'alpha', 'README.md'))).toBe(true)
    expect(existsSync(join(vaultRoot, 'projects', 'beta', 'index.md'))).toBe(true)
  })

  it('旧调用二：单项目同步只影响该项目', async () => {
    const run = await cli(['alpha'])
    expect(run.code).toBe(0)
    expect(existsSync(join(vaultRoot, 'projects', 'alpha', 'index.md'))).toBe(true)
    expect(existsSync(join(vaultRoot, 'projects', 'beta'))).toBe(false)
  })

  it('旧调用三：--check 只读，有待同步项仍退出 0', async () => {
    const before = snapshot(root)
    const run = await cli(['--check'])
    expect(run.code).toBe(0)
    expect(snapshot(root)).toEqual(before)
  })

  it('--check --json 输出含 projects/counts 的合法 JSON', async () => {
    const run = await cli(['--check', '--json'])
    expect(run.code).toBe(0)
    const report = JSON.parse(run.stdout)
    expect(Array.isArray(report.projects)).toBe(true)
    expect(report.counts).toMatchObject({ ok: expect.any(Number), todo: expect.any(Number), conflict: 0, manual: 0 })
    expect(report.counts.todo).toBeGreaterThan(0)
  })

  it('同步遇冲突退出 1，已应用项仍生效', async () => {
    const alphaVault = join(vaultRoot, 'projects', 'alpha')
    mkdirSync(alphaVault, { recursive: true })
    writeFileSync(join(root, 'elsewhere.md'), 'x')
    symlinkSync(join(root, 'elsewhere.md'), join(alphaVault, 'README.md'))
    const run = await cli([])
    expect(run.code).toBe(1)
    expect(existsSync(join(vaultRoot, 'projects', 'beta', 'index.md'))).toBe(true)
  })

  it('未知项目退出 1，stderr 含文案', async () => {
    const run = await cli(['nope'])
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('未知项目')
  })

  it('空项目名参数报错而非全量同步', async () => {
    const run = await cli([''])
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('project')
    expect(existsSync(join(vaultRoot, 'projects', 'alpha'))).toBe(false)
    expect(existsSync(join(vaultRoot, 'projects', 'beta'))).toBe(false)
  })

  it('--json 同步结果含 applied/failed', async () => {
    const run = await cli(['--json'])
    expect(run.code).toBe(0)
    const result = JSON.parse(run.stdout)
    expect(Array.isArray(result.applied)).toBe(true)
    expect(Array.isArray(result.failed)).toBe(true)
    expect(result.applied.length).toBeGreaterThan(0)
  })
})

describe('init 与 doctor', () => {
  it('init 在非交互终端拒绝并指引', async () => {
    const run = await cli(['init'])
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('交互式终端')
    expect(run.stderr).toContain('config')
  })

  it('doctor 健康环境退出 0，输出含关键检查且尊重覆盖参数', async () => {
    const run = await cli(['doctor'])
    expect(run.code).toBe(0)
    for (const key of ['Node', 'workRoot', 'vaultRoot', '锁目录', 'PATH', '项目']) {
      expect(run.stdout).toContain(key)
    }
    // 必须诊断的是 --work-root 指定的夹具，而不是真实机器配置
    expect(run.stdout).toContain(workRoot)
    expect(run.stdout).not.toContain('/Users/yangdongnan/work')
  })

  it('doctor 发现失败退出 1（坏配置文件，不带覆盖参数）', async () => {
    mkdirSync(join(xdg, 'vault-sync'), { recursive: true })
    writeFileSync(join(xdg, 'vault-sync', 'config.json'), JSON.stringify({ workRoot: join(root, 'missing'), vaultRoot }))
    let run: Run = { code: 0, stdout: '', stderr: '' }
    try {
      await exec(process.execPath, [cliPath, 'doctor'], { env: { ...process.env, XDG_CONFIG_HOME: xdg } })
    } catch (error) {
      const e = error as { code?: number; stdout?: string; stderr?: string }
      run = { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
    }
    expect(run.code).toBe(1)
    expect(run.stdout).toContain('workRoot')
  })
})

describe('文本输出收尾', () => {
  it('同步文本输出以换行收尾', async () => {
    const run = await cli(['alpha'])
    expect(run.code).toBe(0)
    expect(run.stdout.endsWith('\n')).toBe(true)
  })
})

describe('mcp 覆盖参数', () => {
  it('mcp 尊重 --work-root/--vault-root（不静默丢弃）', async () => {
    const probe = spawn(process.execPath, [cliPath, 'mcp', '--work-root', workRoot, '--vault-root', vaultRoot], {
      env: { ...process.env, XDG_CONFIG_HOME: join(root, 'empty-xdg') },
    })
    const check = await new Promise<Record<string, any>>((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error('mcp 无响应: ' + buf)), 5000)
      probe.stdout.setEncoding('utf8')
      probe.stdout.on('data', (c: string) => {
        buf += c
        let idx: number
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx)
          buf = buf.slice(idx + 1)
          if (!line.trim()) continue
          try {
            const msg = JSON.parse(line)
            if (msg.id === 2) {
              clearTimeout(timer)
              resolve(msg)
            }
          } catch {}
        }
      })
      probe.once('exit', () => { clearTimeout(timer); reject(new Error('mcp 提前退出')) })
      probe.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}\n')
      probe.stdin.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vault_sync_check","arguments":{}}}\n')
    })
    probe.kill()
    expect(check).toBeTruthy()
    const report = JSON.parse(check.result.content[0].text)
    expect(report.workRoot).toBe(workRoot)
  })
})

describe('sync 消歧入口', () => {
  it('vault-sync sync <项目> 可同步与子命令同名之外的项目', async () => {
    const run = await cli(['sync', 'alpha'])
    expect(run.code).toBe(0)
    expect(existsSync(join(vaultRoot, 'projects', 'alpha', 'index.md'))).toBe(true)
  })
})
