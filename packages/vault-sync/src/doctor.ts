import { access, lstat, readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Config } from './config.js'
import { lockTarget, plan } from './core.js'

export interface DoctorReport {
  lines: string[]
  failures: number
}

/** 从路径向上找到最近存在的祖先，用于判断“将要创建的目录”是否可写 */
async function nearestExisting(path: string): Promise<string> {
  let current = path
  for (;;) {
    try {
      await lstat(current)
      return current
    } catch {
      const parent = dirname(current)
      if (parent === current) return current
      current = parent
    }
  }
}

async function writable(path: string): Promise<boolean> {
  try {
    await access(path, 0o2)
    return true
  } catch {
    return false
  }
}

export async function doctor(config: Config): Promise<DoctorReport> {
  const lines: string[] = []
  let failures = 0
  const ok = (text: string) => lines.push('✅ ' + text)
  const warn = (text: string) => lines.push('⚠ ' + text)
  const bad = (text: string) => {
    lines.push('❌ ' + text)
    failures += 1
  }

  // Node 版本
  const major = Number(process.versions.node.split('.')[0])
  if (major >= 20) ok('Node ' + process.versions.node)
  else bad('Node ' + process.versions.node + ' 过低，需要 >= 20')

  // workRoot
  try {
    const st = await lstat(config.workRoot)
    if (!st.isDirectory()) bad('workRoot 不是目录：' + config.workRoot)
    else if (!(await writable(config.workRoot))) bad('workRoot 不可读写：' + config.workRoot)
    else {
      const names = await readdir(config.workRoot)
      ok('workRoot ' + config.workRoot + '（' + names.length + ' 个一级条目）')
    }
  } catch {
    bad('workRoot 不存在：' + config.workRoot)
  }

  // vaultRoot
  try {
    const st = await lstat(config.vaultRoot)
    if (!st.isDirectory()) bad('vaultRoot 不是目录：' + config.vaultRoot)
    else if (!(await writable(config.vaultRoot))) bad('vaultRoot 不可写：' + config.vaultRoot)
    else ok('vaultRoot ' + config.vaultRoot)
  } catch {
    if (await writable(await nearestExisting(config.vaultRoot))) warn('vaultRoot 不存在（同步时自动创建）：' + config.vaultRoot)
    else bad('vaultRoot 不存在且父目录不可写：' + config.vaultRoot)
  }

  // 锁目录
  const lockDir = dirname(await lockTarget(config.vaultRoot))
  const lockBase = await nearestExisting(lockDir)
  if (await writable(lockBase)) ok('锁目录 ' + lockDir + '（按 Vault 真实路径散列，跨进程互斥）')
  else bad('锁目录不可写：' + lockDir)

  // PATH 上的入口
  const hits: string[] = []
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue
    const candidate = join(dir, 'vault-sync')
    try {
      const st = await lstat(candidate)
      if (st.isFile() || st.isSymbolicLink()) hits.push(candidate)
    } catch {}
  }
  if (!hits.length) {
    warn('PATH 上未找到 vault-sync 入口（当前进程：' + process.argv[1] + '）')
  } else {
    for (const hit of hits) {
      const head = await readFile(hit, 'utf8').then(t => t.slice(0, 400), () => '')
      if (/^#!/.test(head) && !/node/.test(head)) warn('PATH 旧脚本入口 ' + hit + '（建议替换为新版，旧脚本可备份保留）')
      else ok('PATH 入口 ' + hit)
    }
  }

  // 项目扫描试跑
  try {
    const report = await plan(config, { all: true })
    const reserved = new Set(['init', 'doctor', 'setup', 'mcp', 'sync'])
    for (const p of report.projects) {
      if (reserved.has(p.project)) {
        warn('项目名「' + p.project + '」与子命令同名，同步它请用 vault-sync sync ' + p.project)
      }
    }
    const c = report.counts
    ok('项目 ' + report.projects.length + ' 个：ok ' + c.ok + ' / todo ' + c.todo + ' / conflict ' + c.conflict + ' / manual ' + c.manual + ' / deprecated ' + c.deprecated)
    if (c.conflict > 0) warn('存在 ' + c.conflict + ' 项冲突，详见 vault-sync --check')
  } catch (error) {
    bad('项目扫描失败：' + (error instanceof Error ? error.message : String(error)))
  }

  return { lines, failures }
}
