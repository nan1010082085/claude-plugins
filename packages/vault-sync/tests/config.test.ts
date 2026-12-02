import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configPath, loadConfig, parseScope, saveConfig, validateConfig } from '../src/config.js'
import { InputError } from '../src/config.js'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

let xdg: string
let savedXdg: string | undefined

beforeEach(() => {
  savedXdg = process.env.XDG_CONFIG_HOME
  xdg = mkdtempSync(join(tmpdir(), 'vault-sync-config-'))
  process.env.XDG_CONFIG_HOME = xdg
})

afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
  rmSync(xdg, { recursive: true, force: true })
})

function writeConfig(data: Record<string, unknown>): void {
  const dir = join(xdg, 'vault-sync')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.json'), JSON.stringify(data))
}

describe('configPath', () => {
  it('跟随 XDG_CONFIG_HOME', () => {
    expect(configPath()).toBe(join(xdg, 'vault-sync', 'config.json'))
  })
})

describe('loadConfig', () => {
  it('无配置文件时 vaultRoot 默认跟 workRoot，exclude 默认空', async () => {
    const config = await loadConfig({ workRoot: '/tmp/some-work' })
    expect(config.workRoot).toBe('/tmp/some-work')
    expect(config.vaultRoot).toBe(join('/tmp/some-work', 'vault'))
    expect(config.exclude).toEqual([])
  })

  it('无任何覆盖时 workRoot 默认 ~/work', async () => {
    const config = await loadConfig()
    expect(config.workRoot).toBe(join(homedir(), 'work'))
  })

  it('读取配置文件字段', async () => {
    writeConfig({ workRoot: '/w', vaultRoot: '/v', exclude: ['skip-me'] })
    const config = await loadConfig()
    expect(config.workRoot).toBe('/w')
    expect(config.vaultRoot).toBe('/v')
    expect(config.exclude).toEqual(['skip-me'])
  })

  it('overrides 优先于配置文件', async () => {
    writeConfig({ workRoot: '/w', vaultRoot: '/v', exclude: ['a'] })
    const config = await loadConfig({ workRoot: '/w2', vaultRoot: '/v2', exclude: ['b'] })
    expect(config.workRoot).toBe('/w2')
    expect(config.vaultRoot).toBe('/v2')
    expect(config.exclude).toEqual(['b'])
  })

  it('相对路径抛 InputError，消息含 必须为绝对路径', async () => {
    await expect(loadConfig({ workRoot: 'relative/path' })).rejects.toThrow(InputError)
    await expect(loadConfig({ vaultRoot: 'relative/path' })).rejects.toThrow(/必须为绝对路径/)
    await expect(loadConfig({ workRoot: '/w', vaultRoot: 'v' })).rejects.toThrow(/必须为绝对路径/)
  })

  it('配置文件带 UTF-8 BOM 也能解析', async () => {
    const dir = join(xdg, 'vault-sync')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.json'), '\uFEFF' + JSON.stringify({ workRoot: '/w', vaultRoot: '/v' }))
    const config = await loadConfig()
    expect(config.workRoot).toBe('/w')
    expect(config.vaultRoot).toBe('/v')
  })

  it('配置文件为非法 JSON 时抛 InputError', async () => {
    writeConfig({})
    const dir = join(xdg, 'vault-sync')
    writeFileSync(join(dir, 'config.json'), '{ not json')
    await expect(loadConfig()).rejects.toThrow(InputError)
  })
})

describe('saveConfig', () => {
  it('写出的配置可被 loadConfig 原样读回', async () => {
    const saved = { workRoot: '/w', vaultRoot: '/v', exclude: ['x'] }
    await saveConfig(saved)
    expect(await loadConfig()).toEqual(saved)
  })

  it('写 JSON 带换行收尾', async () => {
    await saveConfig({ workRoot: '/w', vaultRoot: '/v' })
    const text = await readFile(configPath(), 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(JSON.parse(text)).toMatchObject({ workRoot: '/w' })
  })
})

describe('validateConfig', () => {
  it('exclude 必须为一级目录名数组', () => {
    expect(() => validateConfig({ workRoot: '/w', vaultRoot: '/v', exclude: ['ok', 'a/b'] })).toThrow(InputError)
    expect(() => validateConfig({ workRoot: '/w', vaultRoot: '/v', exclude: ['..'] })).toThrow(InputError)
  })
})

describe('parseScope', () => {
  it('缺省为 all', () => {
    expect(parseScope({})).toEqual({ all: true })
    expect(parseScope()).toEqual({ all: true })
  })

  it('requireExplicit 时缺省抛错', () => {
    expect(() => parseScope({}, { requireExplicit: true })).toThrow(InputError)
    expect(parseScope({ all: true }, { requireExplicit: true })).toEqual({ all: true })
  })

  it('接受单个项目名', () => {
    expect(parseScope({ project: 'claude-plugins' })).toEqual({ project: 'claude-plugins' })
    expect(parseScope({ all: true })).toEqual({ all: true })
  })

  it('拒绝路径穿越、分隔符与隐藏目录名', () => {
    expect(() => parseScope({ project: '..' })).toThrow(InputError)
    expect(() => parseScope({ project: 'a/b' })).toThrow(InputError)
    expect(() => parseScope({ project: 'a\\b' })).toThrow(InputError)
    expect(() => parseScope({ project: '.hidden' })).toThrow(InputError)
  })

  it('拒绝 project 与 all 并存及未知字段', () => {
    expect(() => parseScope({ project: 'a', all: true })).toThrow(InputError)
    expect(parseScope({ project: 'a', all: false })).toEqual({ project: 'a' })
    expect(() => parseScope({ other: 1 })).toThrow(InputError)
    expect(() => parseScope({ all: 'yes' })).toThrow(InputError)
  })
})
