#!/usr/bin/env node
import { Command } from 'commander'
import { createRequire } from 'node:module'
import { loadConfig, message, parseScope } from './config.js'
import { plan, sync, type Plan, type SyncResult } from './core.js'
import { doctor } from './doctor.js'
import { runInit } from './init.js'
import { runMcpServer } from './mcp.js'
import { runSetup } from './setup.js'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

const MARK: Record<string, string> = { ok: '✓', todo: '+', conflict: '⚠', manual: '·', deprecated: '✗' }

// 管道被提前关闭（如 `vault-sync --check | head`）时安静退出，不让 EPIPE 覆盖退出码
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0)
    throw error
  })
}

function renderPlan(report: Plan): string {
  const lines: string[] = []
  for (const project of report.projects) {
    lines.push('项目 ' + project.project + (project.blocked ? '（有冲突，同步跳过）' : ''))
    for (const item of project.items) {
      lines.push('  ' + MARK[item.status] + ' ' + item.path + '  ' + item.detail + (item.action ? ' [' + item.action + ']' : ''))
    }
  }
  lines.push('汇总: ok ' + report.counts.ok + ', todo ' + report.counts.todo + ', conflict ' + report.counts.conflict + ', manual ' + report.counts.manual + ', deprecated ' + report.counts.deprecated)
  return lines.join('\n') + '\n'
}

function renderSync(result: SyncResult): string {
  const lines = [renderPlan(result.plan)]
  lines.push('已应用 ' + result.applied.length + ' 项' + (result.applied.length ? '：' + result.applied.join('、') : ''))
  if (result.failed.length) {
    lines.push('失败 ' + result.failed.length + ' 项：')
    for (const f of result.failed) lines.push('  ⚠ ' + f.path + '  ' + f.error)
  }
  return lines.join('\n') + '\n'
}

interface Options {
  check?: boolean
  json?: boolean
  workRoot?: string
  vaultRoot?: string
}

async function run(project: string | undefined, options: Options): Promise<number> {
  const config = await loadConfig({ workRoot: options.workRoot, vaultRoot: options.vaultRoot })
  const scope = parseScope(project !== undefined ? { project } : { all: true })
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

program
  .command('init')
  .description('问答式生成配置文件')
  .action(async () => {
    try {
      process.exitCode = await runInit()
    } catch (error) {
      process.stderr.write(message(error) + '\n')
      process.exitCode = 1
    }
  })

program
  .command('doctor')
  .description('环境与配置自检：Node/路径/权限/锁/PATH 入口/项目扫描（可用 --work-root/--vault-root 覆盖）')
  .action(async (_options: unknown, command: Command) => {
    try {
      // 根命令的全局覆盖项；子命令重复声明同名 option 会被 Commander 吞值，故从 optsWithGlobals 取
      const globals = command.optsWithGlobals<Options>()
      const report = await doctor(await loadConfig({ workRoot: globals.workRoot, vaultRoot: globals.vaultRoot }))
      process.stdout.write(report.lines.join('\n') + '\n')
      process.exitCode = report.failures > 0 ? 1 : 0
    } catch (error) {
      process.stderr.write(message(error) + '\n')
      process.exitCode = 1
    }
  })

program
  .command('mcp')
  .description('stdio MCP server：vault_sync_check / vault_sync_apply 对话工具（Claude Code / Codex 等宿主接入，可用 --work-root/--vault-root 覆盖）')
  .action(async (_options: unknown, command: Command) => {
    const globals = command.optsWithGlobals<Options>()
    await runMcpServer({ workRoot: globals.workRoot, vaultRoot: globals.vaultRoot })
  })

program
  .command('sync')
  .description('同步（消歧入口：项目名与 init/doctor/setup/mcp 同名时用 vault-sync sync <项目>）')
  .argument('[project]', '只处理这个一级目录名')
  .action(async (project: string | undefined, _options: unknown, command: Command) => {
    try {
      // 子命令不重复声明根命令的同名 option（会被 Commander 吞值）；从全局取
      process.exitCode = await run(project, command.optsWithGlobals<Options>())
    } catch (error) {
      process.stderr.write(message(error) + '\n')
      process.exitCode = 1
    }
  })

program
  .command('setup')
  .description('接线已安装宿主：Claude Code / Codex 的 MCP 配置与 skill（幂等，只补缺失项）')
  .action(async () => {
    try {
      const report = await runSetup()
      for (const a of report.actions) process.stdout.write((a.action === 'added' ? '✅ ' : '⏭ ') + a.host + '  ' + a.detail + '\n')
      process.exitCode = report.failures > 0 ? 1 : 0
    } catch (error) {
      process.stderr.write(message(error) + '\n')
      process.exitCode = 1
    }
  })

await program.parseAsync(process.argv)
