#!/usr/bin/env node
import { createRequire } from 'node:module'
import { Command } from 'commander'
import pc from 'picocolors'
import { loadConfig, validateConfig } from './config.js'
import { describeCli } from './describe-cli.js'
import { hookMain } from './hook.js'
import { runMcpServer } from './mcp.js'
import { setupAllDetected, setupInteractive } from './setup.js'
import { initWizard, swapModelWizard, testConnection } from './tui.js'
import { doctor } from './doctor.js'
import { runClaudeWrapped } from './wrap-claude.js'
import { parseCodexArgs, runCodexWrapped } from './wrap-codex.js'
import { parseWrapArgs, runWrappedAgent } from './wrap.js'
import { isWrappedAgentInvocation, runAgentWrapped } from './wrap-agent.js'
import { detectVersionPassthrough, runVersionPassthrough } from './version-passthrough.js'
import { cleanupResidue, findResidues } from './cleanup.js'

const require = createRequire(import.meta.url)
const { version, description } = require('../package.json') as {
  version: string
  description: string
}

const program = new Command()

program
  .name('vision-relay')
  .version(version)
  .description(description)

program
  .command('init')
  .description('问答式配置视觉模型（协议/URL/模型/密钥），可立即测试连接')
  .action(() => initWizard())

program
  .command('model')
  .description('引导替换视觉模型（只换模型名 / 换供应商），每步回车可跳过保留现值')
  .action(() => swapModelWizard())

program
  .command('setup')
  .description(
    '接线到**已安装**的终端（按宿主真实机制落盘：hook/MCP/skill/command；Antigravity 原生多模态仅检测不写入）',
  )
  .option('--all', '不询问，配置所有已检测到的终端（只接线本地 CLI 真实存在的终端）')
  .action((opts: { all?: boolean }) => (opts.all ? setupAllDetected() : setupInteractive()))

program
  .command('describe')
  .description('识别图片并打印描述（路径 / URL / #N 粘贴缓存）')
  .argument('<image>', '本地路径、URL、clipboard、recent，或 #1 / [Image #1]')
  .option('-q, --question <text>', '针对图片的问题（作为识别提示词）')
  .action(async (image: string, opts: { question?: string }) => {
    process.exitCode = await describeCli({ image, question: opts.question })
  })

program
  .command('test')
  .description('发送测试图验证视觉模型连通性')
  .action(async () => {
    try {
      const { config, exists } = loadConfig()
      if (!exists) {
        console.log(pc.yellow('未找到配置，请先运行 vision-relay init'))
        return
      }
      const errs = validateConfig(config)
      if (errs.length) {
        console.log(pc.yellow(`配置不完整: ${errs.join('; ')}`))
        return
      }
      await testConnection(config)
    } catch {
      process.exitCode = 1
    }
  })

program
  .command('doctor')
  .description('检查配置完整性与各终端接线状态')
  .action(async () => doctor())

program
  .command('cleanup')
  .description('清理未安装宿主上的 vision-relay 残留（混合配置只摘条目，宿主自有内容不动）')
  .option('--dry-run', '只列出将清理什么，不落盘')
  .action((opts: { dryRun?: boolean }) => {
    const items = findResidues()
    if (!items.length) {
      console.log('没有可清理的 vision-relay 残留（已安装宿主的接线不会被清理）')
      return
    }
    const log = cleanupResidue(items, Boolean(opts.dryRun))
    for (const line of log) console.log(`  ${line}`)
    console.log(opts.dryRun ? `共 ${items.length} 项待清理（--dry-run 未执行）` : `共清理 ${items.length} 项`)
  })

program
  .command('claude')
  .description(
    '会话级粘贴改写：临时本地改写后启动 Claude（不写 settings；退出即停）',
  )
  .option('-q, --quiet', '静默模式：不输出启动诊断信息')
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .helpOption(false)
  .action(async (opts: { quiet?: boolean }) => {
    const raw = process.argv
    const idx = raw.findIndex((a, i) => i > 1 && a === 'claude')
    // 过滤掉 vision-relay 自己的选项，只传递给 Claude Code
    const passthrough = idx >= 0
      ? raw.slice(idx + 1).filter((a) => a !== '-q' && a !== '--quiet')
      : []
    process.exitCode = await runClaudeWrapped(passthrough, { quiet: opts.quiet })
  })

program
  .command('codex')
  .description(
    '会话级粘贴改写：临时本地改写后启动 Codex（不写 config.toml；退出即停）',
  )
  .option('-q, --quiet', '静默模式：不输出启动诊断信息')
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .helpOption(false)
  .action(async () => {
    const raw = process.argv
    const idx = raw.findIndex((a, i) => i > 1 && a === 'codex')
    try {
      const parsed = parseCodexArgs(idx >= 0 ? raw.slice(idx + 1) : [])
      process.exitCode = await runCodexWrapped(parsed.args, {
        quiet: parsed.quiet,
        upstream: parsed.upstream,
      })
    } catch (e) {
      console.error((e as Error).message)
      process.exitCode = 1
    }
  })

program
  .command('wrap')
  .description(
    '通用包裹启动任意 agent：--upstream <url> [--port N] [--env VAR]... -q -- <command> [args...]（注入 ANTHROPIC_BASE_URL / OPENAI_BASE_URL → 本机改写代理）',
  )
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .helpOption(false)
  .action(async () => {
    const raw = process.argv
    const idx = raw.findIndex((a, i) => i > 1 && a === 'wrap')
    try {
      const parsed = parseWrapArgs(idx >= 0 ? raw.slice(idx + 1) : [])
      if (!parsed.upstream) throw new Error('缺少 --upstream <编码上游 URL>')
      process.exitCode = await runWrappedAgent({
        upstream: parsed.upstream,
        port: parsed.port,
        env: parsed.env,
        quiet: parsed.quiet,
        command: parsed.command,
      })
    } catch (e) {
      console.error((e as Error).message)
      process.exitCode = 1
    }
  })

program
  .command('mcp', { hidden: true })
  .description('stdio MCP server（由终端拉起，无需手动运行）')
  .action(() => runMcpServer())

program
  .command('hook', { hidden: true })
  .description('Claude Code UserPromptSubmit hook 处理器')
  .action(() => hookMain())

async function main(): Promise<void> {
  // 版本探测透传：`vr <agent> --version` 必须返回底层 agent CLI 的版本（而不是 vr 自己的），
  // 也不能被 commander 的全局 .version() 截获 —— Orca 等宿主用它校验 CLI 最低版本
  const versionProbe = detectVersionPassthrough(process.argv)
  if (versionProbe) {
    process.exitCode = await runVersionPassthrough(versionProbe)
    return
  }
  // 动态包裹：`vr <任意已配置 agent> [args...]`（非内置子命令）→ 自动解析上游 + 会话改写 + 启动
  const dynamic = isWrappedAgentInvocation(process.argv)
  if (dynamic) {
    process.exitCode = await runAgentWrapped(dynamic.agent, dynamic.args)
    return
  }
  await program.parseAsync(process.argv)
}

main().catch((e) => {
  console.error((e as Error)?.message ?? String(e))
  process.exitCode = 1
})
