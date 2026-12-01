import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { plan, type Plan, type PlanItem } from '../src/core.js'
import type { Config } from '../src/config.js'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let workRoot: string
let vaultRoot: string
let projectDir: string
let vaultProjectDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-links-'))
  workRoot = join(root, 'work')
  vaultRoot = join(workRoot, 'vault')
  projectDir = join(workRoot, 'proj')
  vaultProjectDir = join(vaultRoot, 'projects', 'proj')
  mkdirSync(projectDir, { recursive: true })
  mkdirSync(vaultProjectDir, { recursive: true })
  mkdirSync(join(projectDir, 'docs'))
  writeFileSync(join(projectDir, 'README.md'), '# r')
  writeFileSync(join(projectDir, 'CLAUDE.md'), '# c')
  writeFileSync(join(projectDir, 'AGENTS.md'), '# a')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const config = (): Config => ({ workRoot, vaultRoot })
const itemOf = (p: Plan, suffix: string): PlanItem | undefined =>
  p.projects[0]?.items.find(i => i.path.endsWith(suffix))

describe('analyzeLinks（经 plan 检验）', () => {
  it('源存在、目标不存在 → todo create-link', async () => {
    const p = await plan(config(), { project: 'proj' })
    const item = itemOf(p, '/README.md')
    expect(item).toMatchObject({ status: 'todo', action: 'create-link', kind: 'link' })
    expect(item?.source).toBe(join(projectDir, 'README.md'))
    expect(item?.path).toBe('projects/proj/README.md')
  })

  it('绝对链接与相对链接等价 → ok', async () => {
    symlinkSync(join(projectDir, 'README.md'), join(vaultProjectDir, 'README.md'))
    symlinkSync('../../../proj/docs', join(vaultProjectDir, 'docs'))
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/README.md')).toMatchObject({ status: 'ok' })
    expect(itemOf(p, '/docs')).toMatchObject({ status: 'ok' })
  })

  it('同名普通文件 / 同名目录 → conflict', async () => {
    writeFileSync(join(vaultProjectDir, 'README.md'), '不是链接')
    mkdirSync(join(vaultProjectDir, 'CLAUDE.md'))
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/README.md')).toMatchObject({ status: 'conflict' })
    expect(itemOf(p, '/README.md')?.detail).toContain('同名普通文件')
    expect(itemOf(p, '/CLAUDE.md')?.detail).toContain('同名目录')
    expect(p.projects[0]?.blocked).toBe(true)
  })

  it('错链 / 断链 → conflict', async () => {
    writeFileSync(join(root, 'elsewhere.md'), 'x')
    symlinkSync(join(root, 'elsewhere.md'), join(vaultProjectDir, 'README.md'))
    symlinkSync('nowhere.md', join(vaultProjectDir, 'CLAUDE.md'))
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/README.md')?.status).toBe('conflict')
    expect(itemOf(p, '/README.md')?.detail).toContain('错链')
    expect(itemOf(p, '/CLAUDE.md')?.detail).toContain('断链')
  })

  it('源已移除、目标仍在 → deprecated 标记废弃；源缺目标缺 → 无条目', async () => {
    unlinkSync(join(projectDir, 'AGENTS.md'))
    symlinkSync(join(projectDir, 'AGENTS.md'), join(vaultProjectDir, 'AGENTS.md'))
    unlinkSync(join(projectDir, 'CLAUDE.md'))
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/AGENTS.md')).toMatchObject({ status: 'deprecated' })
    expect(itemOf(p, '/AGENTS.md')?.detail).toContain('废弃')
    expect(itemOf(p, '/CLAUDE.md')).toBeUndefined()
    // 废弃不阻塞项目
    expect(p.projects[0]?.blocked).toBe(false)
  })

  it('docs 源为普通文件 → conflict 源类型', async () => {
    rmSync(join(projectDir, 'docs'), { recursive: true })
    writeFileSync(join(projectDir, 'docs'), '不是目录')
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/docs')?.status).toBe('conflict')
    expect(itemOf(p, '/docs')?.detail).toContain('源类型')
  })

  it('源符号链接逃出项目 → conflict 项目外', async () => {
    writeFileSync(join(root, 'outside.md'), 'x')
    unlinkSync(join(projectDir, 'README.md'))
    symlinkSync(join(root, 'outside.md'), join(projectDir, 'README.md'))
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/README.md')?.status).toBe('conflict')
    expect(itemOf(p, '/README.md')?.detail).toContain('项目外')
  })

  it('vault 项目目录本身是符号链接 → project 级 conflict', async () => {
    rmSync(vaultProjectDir, { recursive: true, force: true })
    mkdirSync(join(root, 'elsewhere'), { recursive: true })
    symlinkSync(join(root, 'elsewhere'), vaultProjectDir)
    const p = await plan(config(), { project: 'proj' })
    const item = p.projects[0]?.items.find(i => i.kind === 'project')
    expect(item).toMatchObject({ status: 'conflict', path: 'projects/proj' })
    expect(p.projects[0]?.blocked).toBe(true)
    expect(p.projects[0]?.items.every(i => i.kind === 'project')).toBe(true)
  })
})
