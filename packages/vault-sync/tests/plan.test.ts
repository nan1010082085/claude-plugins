import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { plan, type Plan } from '../src/core.js'
import type { Config } from '../src/config.js'
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync, unlinkSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let workRoot: string
let vaultRoot: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-plan-'))
  workRoot = join(root, 'work')
  vaultRoot = join(root, 'vault')
  mkdirSync(join(workRoot, 'alpha'), { recursive: true })
  mkdirSync(join(workRoot, 'beta'), { recursive: true })
  mkdirSync(vaultRoot, { recursive: true })
  writeFileSync(join(workRoot, 'alpha', 'README.md'), '# alpha')
  writeFileSync(join(workRoot, 'beta', 'README.md'), '# beta')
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
  walk(dir)
  return out
}

function countsOf(p: Plan) {
  const items = p.projects.flatMap(x => x.items)
  return {
    ok: items.filter(i => i.status === 'ok').length,
    todo: items.filter(i => i.status === 'todo').length,
    conflict: items.filter(i => i.status === 'conflict').length,
    manual: items.filter(i => i.status === 'manual').length,
    deprecated: items.filter(i => i.status === 'deprecated').length,
  }
}

describe('plan 组装', () => {
  it('all 覆盖全部项目，project 只含指定项目', async () => {
    const all = await plan(config(), { all: true })
    expect(all.projects.map(x => x.project)).toEqual(['alpha', 'beta'])
    const one = await plan(config(), { project: 'beta' })
    expect(one.projects.map(x => x.project)).toEqual(['beta'])
  })

  it('counts 等于各项目 items 分类计数（含 manual）', async () => {
    // beta：README 链接齐全（ok）+ 手工主页（manual）；alpha：主页与 README 链接待建（todo×2）
    const betaVault = join(vaultRoot, 'projects', 'beta')
    mkdirSync(betaVault, { recursive: true })
    writeFileSync(join(betaVault, 'index.md'), '# 手工\n')
    symlinkSync(join(workRoot, 'beta', 'README.md'), join(betaVault, 'README.md'))
    const p = await plan(config(), { all: true })
    expect(p.counts).toEqual(countsOf(p))
    expect(p.counts.manual).toBe(1)
    expect(p.counts.ok).toBe(1)
    expect(p.counts.todo).toBe(2) // alpha 的 create-homepage + README create-link
  })

  it('某项目冲突 blocked，其他项目不受影响', async () => {
    const alphaVault = join(vaultRoot, 'projects', 'alpha')
    mkdirSync(alphaVault, { recursive: true })
    writeFileSync(join(alphaVault, 'README.md'), '同名普通文件')
    const p = await plan(config(), { all: true })
    const alpha = p.projects.find(x => x.project === 'alpha')
    const beta = p.projects.find(x => x.project === 'beta')
    expect(alpha?.blocked).toBe(true)
    expect(beta?.blocked).toBe(false)
    expect(beta?.items.some(i => i.status === 'todo')).toBe(true)
  })

  it('二次 plan 结果稳定（深相等）', async () => {
    const a = await plan(config(), { all: true })
    const b = await plan(config(), { all: true })
    expect(b).toEqual(a)
  })

  it('plan 前后目录树字节级一致（只读）', async () => {
    const before = snapshot(root)
    await plan(config(), { all: true })
    await plan(config(), { project: 'alpha' })
    expect(snapshot(root)).toEqual(before)
  })

  it('项目分析 I/O 失败不拖垮其他项目', async () => {
    chmodSync(join(workRoot, 'alpha'), 0o000)
    try {
      const p = await plan(config(), { all: true })
      const alpha = p.projects.find(x => x.project === 'alpha')
      expect(alpha?.blocked).toBe(true)
      expect(alpha?.items.some(i => i.status === 'conflict')).toBe(true)
      const beta = p.projects.find(x => x.project === 'beta')
      expect(beta?.blocked).toBe(false)
      expect(beta?.items.some(i => i.status === 'todo')).toBe(true)
      expect(p.counts.conflict).toBeGreaterThan(0)
    } finally {
      chmodSync(join(workRoot, 'alpha'), 0o755)
    }
  })
})
