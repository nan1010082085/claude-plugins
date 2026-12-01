import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCK_RETRY_OPTIONS, discoverProjects, lockTarget, plan } from '../src/core.js'
import { InputError, type Config } from '../src/config.js'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let workRoot: string
let vaultRoot: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-discover-'))
  workRoot = join(root, 'work')
  vaultRoot = join(workRoot, 'vault')
  mkdirSync(vaultRoot, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const config = (extra: Partial<Config> = {}): Config => ({ workRoot, vaultRoot, exclude: ['excluded'], ...extra })
const mkdir = (name: string) => mkdirSync(join(workRoot, name))
const touch = (name: string) => writeFileSync(join(workRoot, name), '')

describe('discoverProjects', () => {
  it('保留一级真实目录，跳过普通文件', async () => {
    mkdir('alpha')
    touch('a-file')
    expect(await discoverProjects(config())).toEqual(['alpha'])
  })

  it('默认排除隐藏目录、node_modules 与 vault 自身', async () => {
    mkdir('keep')
    mkdir('.hidden')
    mkdir('node_modules')
    mkdir('excluded')
    expect(await discoverProjects(config())).toEqual(['keep'])
  })

  it('跳过一级目录符号链接', async () => {
    mkdir('keep')
    mkdir('outside')
    symlinkSync(join(workRoot, 'outside'), join(workRoot, 'link'))
    expect(await discoverProjects(config())).toEqual(['keep', 'outside'])
  })

  it('结果按目录名升序', async () => {
    mkdir('beta')
    mkdir('alpha')
    mkdir('Gamma')
    expect(await discoverProjects(config())).toEqual(['Gamma', 'alpha', 'beta'])
  })

  it('无 exclude 配置也可工作', async () => {
    mkdir('alpha')
    expect(await discoverProjects(config({ exclude: undefined }))).toEqual(['alpha'])
  })

  it('vaultRoot 以符号链接拼写时仍排除 Vault 自身', async () => {
    mkdir('keep')
    const link = join(root, 'v-link')
    symlinkSync(vaultRoot, link)
    expect(await discoverProjects(config({ vaultRoot: link }))).toEqual(['keep'])
    expect(await discoverProjects(config())).toEqual(['keep'])
  })

  it('跳过包含 Vault 的容器目录', async () => {
    rmSync(vaultRoot, { recursive: true, force: true })
    mkdir('keep')
    mkdir('notes')
    const nested = join(workRoot, 'notes', 'vault')
    mkdirSync(nested, { recursive: true })
    expect(await discoverProjects(config({ vaultRoot: nested }))).toEqual(['keep'])
  })

  it('跳过 parseScope 无法定位的目录名（如含冒号）', async () => {
    mkdir('keep')
    mkdir('My:Project')
    expect(await discoverProjects(config())).toEqual(['keep'])
  })
})

describe('锁目标与重试', () => {
  it('lockTarget 对同一物理 Vault 的不同拼写一致', async () => {
    const link = join(root, 'v-link')
    symlinkSync(vaultRoot, link)
    expect(await lockTarget(link)).toBe(await lockTarget(vaultRoot))
  })

  it('锁重试有界（防永久挂起）', () => {
    const o = LOCK_RETRY_OPTIONS
    expect(o.maxTimeout).toBeGreaterThan(0)
    let total = 0
    for (let k = 0; k <= o.retries; k++) total += Math.min(o.minTimeout * o.factor ** k, o.maxTimeout)
    expect(total).toBeLessThan(120_000)
    expect(total).toBeGreaterThan(5_000)
  })
})

describe('plan 范围校验', () => {
  it('未知项目名抛 InputError', async () => {
    mkdir('alpha')
    await expect(plan(config(), { project: 'nope' })).rejects.toThrow(InputError)
    await expect(plan(config(), { project: 'nope' })).rejects.toThrow(/未知项目/)
  })

  it('workRoot 不存在时抛 ENOENT', async () => {
    await expect(plan(config({ workRoot: join(root, 'missing') }), { all: true })).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
