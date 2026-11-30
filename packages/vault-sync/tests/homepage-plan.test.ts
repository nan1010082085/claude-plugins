import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { plan, type Plan, type PlanItem } from '../src/core.js'
import type { Config } from '../src/config.js'
import { END, START, updateHomepage } from '../src/homepage.js'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let workRoot: string
let vaultRoot: string
let projectDir: string
let vaultProjectDir: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-home-'))
  workRoot = join(root, 'work')
  vaultRoot = join(workRoot, 'vault')
  projectDir = join(workRoot, 'proj')
  vaultProjectDir = join(vaultRoot, 'projects', 'proj')
  mkdirSync(projectDir, { recursive: true })
  mkdirSync(join(projectDir, 'docs'))
  writeFileSync(join(projectDir, 'README.md'), '# 一级标题\n正文')
  writeFileSync(join(projectDir, 'CLAUDE.md'), '# c')
  writeFileSync(join(projectDir, 'AGENTS.md'), '# a')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const config = (): Config => ({ workRoot, vaultRoot })
const itemOf = (p: Plan, suffix: string): PlanItem | undefined =>
  p.projects[0]?.items.find(i => i.path.endsWith(suffix))

describe('displayName 回退链（经 ProjectPlan.title 检验）', () => {
  it('README 前五行一级标题优先', async () => {
    const p = await plan(config(), { project: 'proj' })
    expect(p.projects[0]?.title).toBe('一级标题')
  })

  it('无 README 时取 package.json 的 name', async () => {
    rmSync(join(projectDir, 'README.md'))
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({ name: 'pkg-name' }))
    const p = await plan(config(), { project: 'proj' })
    expect(p.projects[0]?.title).toBe('pkg-name')
  })

  it('都没有时取目录名', async () => {
    rmSync(join(projectDir, 'README.md'))
    const p = await plan(config(), { project: 'proj' })
    expect(p.projects[0]?.title).toBe('proj')
  })

  it('package.json 解析失败回退目录名', async () => {
    rmSync(join(projectDir, 'README.md'))
    writeFileSync(join(projectDir, 'package.json'), '{ 坏的')
    const p = await plan(config(), { project: 'proj' })
    expect(p.projects[0]?.title).toBe('proj')
  })
})

describe('主页分析', () => {
  it('全新项目 → create-homepage todo', async () => {
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/index.md')).toMatchObject({ status: 'todo', action: 'create-homepage', kind: 'homepage' })
  })

  it('无标记手工主页 → manual，且不产生 update-homepage', async () => {
    mkdirSync(vaultProjectDir, { recursive: true })
    writeFileSync(join(vaultProjectDir, 'index.md'), '# 手工主页\n\n正文\n')
    const p = await plan(config(), { project: 'proj' })
    const items = p.projects[0]?.items.filter(i => i.kind === 'homepage') ?? []
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ status: 'manual' })
    expect(items[0]?.detail).toContain('手工主页')
  })

  it('标记段过时 → update-homepage todo；段内最新 → ok', async () => {
    mkdirSync(vaultProjectDir, { recursive: true })
    const shell = Buffer.from('# 标题\n\n## 文档\n\n' + START + '\n' + END + '\n')
    writeFileSync(join(vaultProjectDir, 'index.md'), shell)
    const stale = await plan(config(), { project: 'proj' })
    expect(itemOf(stale, '/index.md')).toMatchObject({ status: 'todo', action: 'update-homepage' })

    const fresh = updateHomepage(shell, 'proj', ['docs', 'README.md', 'CLAUDE.md', 'AGENTS.md'])
    writeFileSync(join(vaultProjectDir, 'index.md'), fresh)
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/index.md')).toMatchObject({ status: 'ok' })
  })

  it('托管链接列表含全部类型正确入口，与链接状态解耦', async () => {
    mkdirSync(vaultProjectDir, { recursive: true })
    writeFileSync(join(vaultProjectDir, 'index.md'), Buffer.from(START + '\n' + END + '\n'))
    // README 目标是同名普通文件（链接冲突），但主页托管段仍应列出 README
    writeFileSync(join(vaultProjectDir, 'README.md'), '冲突现场')
    const p = await plan(config(), { project: 'proj' })
    const item = itemOf(p, '/index.md')
    expect(item?.status).toBe('todo')
    const fresh = updateHomepage(Buffer.from(START + '\n' + END + '\n'), 'proj', ['docs', 'README.md', 'CLAUDE.md', 'AGENTS.md'])
    writeFileSync(join(vaultProjectDir, 'index.md'), fresh)
    const p2 = await plan(config(), { project: 'proj' })
    expect(itemOf(p2, '/index.md')).toMatchObject({ status: 'ok' })
  })

  it('标记重复或残缺 → conflict 含 托管标记', async () => {
    mkdirSync(vaultProjectDir, { recursive: true })
    writeFileSync(join(vaultProjectDir, 'index.md'), START + '\n' + END + '\n' + START + '\n' + END + '\n')
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/index.md')?.status).toBe('conflict')
    expect(itemOf(p, '/index.md')?.detail).toContain('托管标记')

    writeFileSync(join(vaultProjectDir, 'index.md'), START + '\n只有开始\n')
    const p2 = await plan(config(), { project: 'proj' })
    expect(itemOf(p2, '/index.md')?.status).toBe('conflict')
  })

  it('index.md 是符号链接或目录 → conflict 含 主页', async () => {
    mkdirSync(vaultProjectDir, { recursive: true })
    writeFileSync(join(root, 'elsewhere.md'), 'x')
    symlinkSync(join(root, 'elsewhere.md'), join(vaultProjectDir, 'index.md'))
    const p = await plan(config(), { project: 'proj' })
    expect(itemOf(p, '/index.md')?.status).toBe('conflict')
    expect(itemOf(p, '/index.md')?.detail).toContain('主页')

    rmSync(join(vaultProjectDir, 'index.md'))
    mkdirSync(join(vaultProjectDir, 'index.md'))
    const p2 = await plan(config(), { project: 'proj' })
    expect(itemOf(p2, '/index.md')?.status).toBe('conflict')
    expect(itemOf(p2, '/index.md')?.detail).toContain('主页')
  })
})
