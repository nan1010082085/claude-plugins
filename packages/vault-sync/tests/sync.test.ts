import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { plan, sync } from '../src/core.js'
import type { Config } from '../src/config.js'
import { END, START } from '../src/homepage.js'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync,
  statSync, symlinkSync, writeFileSync, unlinkSync,
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let workRoot: string
let vaultRoot: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-sync-'))
  workRoot = join(root, 'work')
  vaultRoot = join(root, 'vault')
  for (const name of ['alpha', 'beta']) {
    mkdirSync(join(workRoot, name), { recursive: true })
    writeFileSync(join(workRoot, name, 'README.md'), '# ' + name)
    writeFileSync(join(workRoot, name, 'CLAUDE.md'), '# c')
    writeFileSync(join(workRoot, name, 'AGENTS.md'), '# a')
    mkdirSync(join(workRoot, name, 'docs'))
  }
  mkdirSync(vaultRoot, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const config = (): Config => ({ workRoot, vaultRoot })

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

describe('sync', () => {
  it('全量同步后二次同步零变更', async () => {
    const first = await sync(config(), { all: true })
    expect(first.failed).toEqual([])
    expect(first.applied.length).toBeGreaterThan(0)
    const after = await plan(config(), { all: true })
    expect(after.counts.todo).toBe(0)
    expect(after.counts.conflict).toBe(0)
    const second = await sync(config(), { all: true })
    expect(second.applied).toEqual([])
    expect(second.failed).toEqual([])
  })

  it('手工主页逐字节保留，软链接仍补齐', async () => {
    const vaultProject = join(vaultRoot, 'projects', 'beta')
    mkdirSync(vaultProject, { recursive: true })
    const manual = Buffer.concat([Buffer.from('# 手工\n\n正文'), Buffer.from([0x80]), Buffer.from('\n')])
    await writeFile(join(vaultProject, 'index.md'), manual)
    const result = await sync(config(), { project: 'beta' })
    expect(result.failed).toEqual([])
    expect(await readFile(join(vaultProject, 'index.md'))).toEqual(manual)
    expect(lstatSync(join(vaultProject, 'README.md')).isSymbolicLink()).toBe(true)
    const after = await plan(config(), { project: 'beta' })
    expect(after.counts.manual).toBe(1)
  })

  it('标记段过时 → 段内更新、段外字节不变', async () => {
    const vaultProject = join(vaultRoot, 'projects', 'beta')
    mkdirSync(vaultProject, { recursive: true })
    const shell = Buffer.concat([
      Buffer.from('# 标题\r\n\r\n前言'),
      Buffer.from([0x80]),
      Buffer.from('\r\n' + START + '\r\n- [旧](旧)\r\n' + END + '\r\n尾部'),
    ])
    await writeFile(join(vaultProject, 'index.md'), shell)
    await sync(config(), { project: 'beta' })
    const out = await readFile(join(vaultProject, 'index.md'))
    const start = shell.indexOf(START)
    const end = shell.indexOf(END)
    expect(out.subarray(0, start + START.length + 2)).toEqual(shell.subarray(0, start + START.length + 2))
    expect(out.subarray(out.indexOf(END))).toEqual(shell.subarray(end))
    const text = out.toString('utf8')
    expect(text).toContain('- [README.md](/projects/beta/README.md)')
    expect(text).not.toContain('[旧]')
  })

  it('并发 sync 收敛且不损坏主页', async () => {
    const [a, b] = await Promise.all([sync(config(), { all: true }), sync(config(), { all: true })])
    expect(a.failed).toEqual([])
    expect(b.failed).toEqual([])
    expect(a.applied.length + b.applied.length).toBeGreaterThan(0)
    const after = await plan(config(), { all: true })
    expect(after.counts).toEqual({ ok: after.counts.ok, todo: 0, conflict: 0, manual: 0, deprecated: 0 })
    for (const project of ['alpha', 'beta']) {
      const text = (await readFile(join(vaultRoot, 'projects', project, 'index.md'))).toString('utf8')
      expect(text.match(/<!-- vault-sync:start -->/g)).toHaveLength(1)
      expect(text.match(/<!-- vault-sync:end -->/g)).toHaveLength(1)
    }
  })

  it('冲突项目跳过、干净项目照常同步', async () => {
    const alphaVault = join(vaultRoot, 'projects', 'alpha')
    mkdirSync(alphaVault, { recursive: true })
    writeFileSync(join(root, 'elsewhere.md'), 'x')
    symlinkSync(join(root, 'elsewhere.md'), join(alphaVault, 'README.md'))
    const before = snapshot(alphaVault)
    const result = await sync(config(), { all: true })
    expect(result.plan.projects.find(x => x.project === 'alpha')?.blocked).toBe(true)
    expect(snapshot(alphaVault)).toEqual(before)
    expect(result.applied.every(p => p.startsWith('projects/beta/'))).toBe(true)
    expect(result.plan.projects.find(x => x.project === 'beta')?.items.some(i => i.status === 'todo')).toBe(false)
  })

  it('vaultRoot 经不同深度符号链接拼写时创建的链接仍指向真实源', async () => {
    // root/v-link -> root/deep/vault：词法深度与真实深度不一致，相对链接必须按真实路径计算
    const deepVault = join(root, 'deep', 'vault')
    mkdirSync(deepVault, { recursive: true })
    const vaultLink = join(root, 'v-link')
    symlinkSync(deepVault, vaultLink)
    const cfg = { workRoot, vaultRoot: vaultLink }
    const result = await sync(cfg, { project: 'alpha' })
    expect(result.failed).toEqual([])
    const created = join(deepVault, 'projects', 'alpha', 'README.md')
    expect(lstatSync(created).isSymbolicLink()).toBe(true)
    expect(realpathSync(created)).toBe(realpathSync(join(workRoot, 'alpha', 'README.md')))
    const after = await plan(cfg, { project: 'alpha' })
    expect(after.counts.conflict).toBe(0)
    expect(after.counts.todo).toBe(0)
  })

  it('已存在正确链接不重复执行（失败重试场景）', async () => {
    const alphaVault = join(vaultRoot, 'projects', 'alpha')
    mkdirSync(alphaVault, { recursive: true })
    symlinkSync(join(workRoot, 'alpha', 'README.md'), join(alphaVault, 'README.md'))
    const result = await sync(config(), { project: 'alpha' })
    expect(result.applied).not.toContain('projects/alpha/README.md')
    expect(result.applied).toContain('projects/alpha/index.md')
  })

  it('写失败计入 failed，其他项目继续', async () => {
    const alphaVault = join(vaultRoot, 'projects', 'alpha')
    mkdirSync(alphaVault, { recursive: true })
    chmodSync(alphaVault, 0o555)
    try {
      const result = await sync(config(), { all: true })
      expect(result.failed.length).toBeGreaterThan(0)
      expect(result.failed.every(f => f.path.startsWith('projects/alpha/'))).toBe(true)
      expect(result.failed[0]?.error).toBeTruthy()
      expect(result.applied.every(p => p.startsWith('projects/beta/'))).toBe(true)
    } finally {
      chmodSync(alphaVault, 0o755)
    }
  })

  it('sync 对指定项目之外零写入', async () => {
    const betaBefore = snapshot(join(vaultRoot, 'projects'))
    await sync(config(), { project: 'alpha' })
    const betaAfter = snapshot(join(vaultRoot, 'projects'))
    // beta 目录应完全不变（不存在则保持不存在）
    expect(betaAfter.filter(p => p.startsWith('beta'))).toEqual(betaBefore.filter(p => p.startsWith('beta')))
  })

  it('源移除条目：文件不删、标废弃、进主页废弃清单可统计', async () => {
    const betaVault = join(vaultRoot, 'projects', 'beta')
    mkdirSync(betaVault, { recursive: true })
    // AGENTS.md 源已移除但 vault 链接仍在
    symlinkSync(join(workRoot, 'beta', 'AGENTS.md'), join(betaVault, 'AGENTS.md'))
    unlinkSync(join(workRoot, 'beta', 'AGENTS.md'))
    const result = await sync(config(), { project: 'beta' })
    expect(result.failed).toEqual([])
    // 文件永不删除
    expect(lstatSync(join(betaVault, 'AGENTS.md')).isSymbolicLink()).toBe(true)
    // 报告可统计
    expect(result.plan.counts.deprecated).toBe(1)
    // 主页托管段出现废弃清单
    const text = (await readFile(join(betaVault, 'index.md'))).toString('utf8')
    expect(text).toContain('废弃（1）：')
    expect(text).toContain('- ~~[AGENTS.md](/projects/beta/AGENTS.md)~~')
    expect(text).toContain('- [README.md](/projects/beta/README.md)')
  })

  it('项目分析 I/O 失败时其他项目照常同步', async () => {
    chmodSync(join(workRoot, 'alpha'), 0o000)
    try {
      const result = await sync(config(), { all: true })
      expect(result.failed).toEqual([])
      expect(result.applied.length).toBeGreaterThan(0)
      expect(result.applied.every(p => p.startsWith('projects/beta/'))).toBe(true)
      expect(result.plan.projects.find(x => x.project === 'alpha')?.blocked).toBe(true)
      expect(existsSync(join(vaultRoot, 'projects', 'beta', 'index.md'))).toBe(true)
      expect(existsSync(join(vaultRoot, 'projects', 'alpha'))).toBe(false)
    } finally {
      chmodSync(join(workRoot, 'alpha'), 0o755)
    }
  })
})

describe('残留 tmp 清扫', () => {
  it('写入时清扫崩溃残留的 .index.md.*.tmp', async () => {
    const betaVault = join(vaultRoot, 'projects', 'beta')
    mkdirSync(betaVault, { recursive: true })
    writeFileSync(join(betaVault, '.index.md.deadbeef.tmp'), '残留')
    await sync(config(), { project: 'beta' })
    expect(existsSync(join(betaVault, '.index.md.deadbeef.tmp'))).toBe(false)
  })
})
