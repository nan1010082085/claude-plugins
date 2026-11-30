#!/usr/bin/env node
import { Command } from 'commander'
import { createRequire } from 'node:module'
import { loadConfig, message, parseScope } from './config.js'
import { plan, sync, type Plan, type SyncResult } from './core.js'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

const MARK: Record<string, string> = { ok: '✓', todo: '+', conflict: '⚠', manual: '·' }

function renderPlan(report: Plan): string {
  const lines: string[] = []
  for (const project of report.projects) {
    lines.push('项目 ' + project.project + (project.blocked ? '（有冲突，同步跳过）' : ''))
    for (const item of project.items) {
      lines.push('  ' + MARK[item.status] + ' ' + item.path + '  ' + item.detail + (item.action ? ' [' + item.action + ']' : ''))
    }
  }
  lines.push('汇总: ok ' + report.counts.ok + ', todo ' + report.counts.todo + ', conflict ' + report.counts.conflict + ', manual ' + report.counts.manual)
  return lines.join('\n') + '\n'
}

function renderSync(result: SyncResult): string {
  const lines = [renderPlan(result.plan)]
  lines.push('已应用 ' + result.applied.length + ' 项' + (result.applied.length ? '：' + result.applied.join('、') : ''))
  if (result.failed.length) {
    lines.push('失败 ' + result.failed.length + ' 项：')
    for (const f of result.failed) lines.push('  ⚠ ' + f.path + '  ' + f.error)
  }
  return lines.join('\n')
}

interface Options {
  check?: boolean
  json?: boolean
  workRoot?: string
  vaultRoot?: string
}

async function run(project: string | undefined, options: Options): Promise<number> {
  const config = await loadConfig({ workRoot: options.workRoot, vaultRoot: options.vaultRoot })
  const scope = parseScope(project ? { project } : { all: true })
  if (options.check) {
    const report = await plan(config, scope)
    process.stdout.write(options.json ? JSON.stringify(report, null, 2) + '\n' : renderPlan(report))
    return 0
  }
  const result = await sync(config, scope)
  process.stdout.write(options.json ? JSON.stringify(result, null, 2) + '\n' : renderSync(result))
  return result.plan.counts.conflict > 0 || result.failed.length > 0 ? 1 : 0
}

const program = new Command()
  .name('vault-sync')
  .description('把本地项目文档软链接进 Obsidian Vault；不带 --check 时同步')
  .version(version, '-V, --version')
  .argument('[project]', '只处理这个一级目录名')
  .option('-c, --check', '只读检查，列出状态与待执行动作')
  .option('--json', '结构化报告写入 stdout，诊断走 stderr')
  .option('--work-root <path>', '工作区根目录（绝对路径，覆盖配置）')
  .option('--vault-root <path>', 'Vault 根目录（绝对路径，覆盖配置）')
  .action(async (project: string | undefined, options: Options) => {
    try {
      process.exitCode = await run(project, options)
    } catch (error) {
      process.stderr.write(message(error) + '\n')
      process.exitCode = 1
    }
  })

await program.parseAsync(process.argv)
