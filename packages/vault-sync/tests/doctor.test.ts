import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { doctor } from '../src/doctor.js'
import type { Config } from '../src/config.js'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let workRoot: string
let vaultRoot: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-doctor-'))
  workRoot = join(root, 'work')
  vaultRoot = join(root, 'vault')
  mkdirSync(join(workRoot, 'demo'), { recursive: true })
  writeFileSync(join(workRoot, 'demo', 'README.md'), '# demo')
  mkdirSync(vaultRoot, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const config = (extra: Partial<Config> = {}): Config => ({ workRoot, vaultRoot, ...extra })

describe('doctor', () => {
  it('健康环境零失败，报告含关键检查行', async () => {
    const report = await doctor(config())
    expect(report.failures).toBe(0)
    const text = report.lines.join('\n')
    for (const key of ['Node', 'workRoot', 'vaultRoot', '锁目录', 'PATH', '项目']) {
      expect(text).toContain(key)
    }
  })

  it('workRoot 缺失记为失败', async () => {
    const report = await doctor(config({ workRoot: join(root, 'missing') }))
    expect(report.failures).toBeGreaterThan(0)
    expect(report.lines.join('\n')).toContain('workRoot')
  })

  it('vaultRoot 不可写记为失败', async () => {
    chmodSync(vaultRoot, 0o555)
    try {
      const report = await doctor(config())
      expect(report.failures).toBeGreaterThan(0)
      expect(report.lines.join('\n')).toContain('vaultRoot')
    } finally {
      chmodSync(vaultRoot, 0o755)
    }
  })
})

describe('PATH 入口分类', () => {
  it('识别 node 包装器与旧 shell 脚本', async () => {
    const binNew = join(root, 'bin-new')
    const binOld = join(root, 'bin-old')
    mkdirSync(binNew)
    mkdirSync(binOld)
    writeFileSync(join(binNew, 'vault-sync'), '#!/bin/sh\nexec node /somewhere/dist/index.js "$@"\n')
    writeFileSync(join(binOld, 'vault-sync'), '#!/bin/bash\n# 旧 bash 脚本\necho 旧脚本\n')
    const savedPath = process.env.PATH
    process.env.PATH = binNew + ':' + binOld
    try {
      const report = await doctor(config())
      const text = report.lines.join('\n')
      expect(text).toContain('PATH 入口 ' + join(binNew, 'vault-sync'))
      expect(text).toContain('PATH 旧脚本入口 ' + join(binOld, 'vault-sync'))
    } finally {
      process.env.PATH = savedPath
    }
  })
})

describe('保留名预警', () => {
  it('项目名与子命令同名时 doctor 警示', async () => {
    mkdirSync(join(workRoot, 'mcp'), { recursive: true })
    writeFileSync(join(workRoot, 'mcp', 'README.md'), '# mcp')
    const report = await doctor(config())
    expect(report.lines.join('\n')).toContain('同名')
  })
})
