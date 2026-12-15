import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import pc from 'picocolors'
import { getClaudeCodeVersion, MIN_MATCHER_VERSION, needsMatcherField } from './claude-version.js'
import { configPath, loadConfig, validateConfig } from './config.js'
import {
  agentsSkillsDir,
  claudeConfigDir,
  claudeSettingsPath,
  claudeUserMcpPath,
  codexHome,
  cursorConfigDir,
  geminiConfigDir,
  opencodeConfigDir,
  piAgentDir,
  userHome,
} from './paths.js'
import { ALL_TERMINALS, isTerminalInstalled, TERMINAL_LABELS, type TerminalId } from './setup.js'
import { checkClaudeWrapReady, isLoopbackBaseUrl } from './wrap-claude.js'
import { checkCodexWrapReady } from './wrap-codex.js'

interface WiringResult {
  ok: boolean
  details: Array<{ label: string; ok: boolean; path: string }>
}

function readText(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function wiring(t: TerminalId): WiringResult {
  if (t === 'claude-code') {
    const settingsPath = claudeSettingsPath()
    const hookHit = readText(settingsPath).includes('vision-relay')
    const mcpPath = claudeUserMcpPath()
    let mcpHit = false
    try {
      const mcp = JSON.parse(readText(mcpPath) || '{}')
      mcpHit = 'vision-relay' in (mcp.mcpServers ?? {})
    } catch {}
    const cmdPath = join(claudeConfigDir(), 'commands', 'vision.md')
    return {
      ok: hookHit || mcpHit,
      details: [
        { label: 'hook (UserPromptSubmit)', ok: hookHit, path: settingsPath },
        { label: 'MCP (~/.claude.json)', ok: mcpHit, path: mcpPath },
        { label: '/vision 命令', ok: existsSync(cmdPath), path: cmdPath },
      ],
    }
  }
  if (t === 'codex') {
    const tomlPath = join(codexHome(), 'config.toml')
    const hooksPath = join(codexHome(), 'hooks.json')
    // /vision 走 skill 机制：~/.codex/prompts 已不是斜杠命令来源（旧文件装不上，不算接线）
    const skillPath = join(codexHome(), 'skills', 'vision', 'SKILL.md')
    const mcpHit = readText(tomlPath).includes('[mcp_servers.vision-relay]')
    const hookHit = readText(hooksPath).includes('vision-relay')
    return {
      ok: mcpHit,
      details: [
        { label: 'MCP server', ok: mcpHit, path: tomlPath },
        { label: 'hook (UserPromptSubmit)', ok: hookHit, path: hooksPath },
        { label: '$vision skill', ok: existsSync(skillPath), path: skillPath },
      ],
    }
  }
  if (t === 'pi') {
    const mcpPath = join(piAgentDir(), 'mcp.json')
    let mcpHit = false
    try {
      const config = JSON.parse(readText(mcpPath) || '{}')
      mcpHit = 'vision-relay' in (config.mcpServers ?? {})
    } catch {}
    const skillPath = join(agentsSkillsDir(), 'vision', 'SKILL.md')
    return {
      ok: mcpHit,
      details: [
        { label: 'MCP server', ok: mcpHit, path: mcpPath },
        { label: '/skill:vision', ok: existsSync(skillPath), path: skillPath },
      ],
    }
  }
  if (t === 'gemini-cli') {
    const settingsPath = join(geminiConfigDir(), 'settings.json')
    let mcpHit = false
    try {
      const config = JSON.parse(readText(settingsPath) || '{}')
      mcpHit = 'vision-relay' in (config.mcpServers ?? {})
    } catch {}
    const skillPath = join(geminiConfigDir(), 'skills', 'vision', 'SKILL.md')
    return {
      ok: mcpHit,
      details: [
        { label: 'MCP server', ok: mcpHit, path: settingsPath },
        { label: 'vision skill', ok: existsSync(skillPath), path: skillPath },
      ],
    }
  }
  if (t === 'cursor') {
    const mcpPath = join(cursorConfigDir(), 'mcp.json')
    let mcpHit = false
    try {
      const config = JSON.parse(readText(mcpPath) || '{}')
      mcpHit = 'vision-relay' in (config.mcpServers ?? {})
    } catch {}
    return {
      ok: mcpHit,
      details: [{ label: 'MCP server（唯一通道）', ok: mcpHit, path: mcpPath }],
    }
  }
  if (t === 'antigravity') {
    // 无宿主写入（原生多模态），由主循环单独报告
    return { ok: true, details: [] }
  }
  // opencode
  const configPathOpencode = join(opencodeConfigDir(), 'opencode.json')
  const cmdPath = join(opencodeConfigDir(), 'command', 'vision.md')
  let mcpHit = false
  try {
    const config = JSON.parse(readText(configPathOpencode) || '{}')
    mcpHit = 'vision-relay' in (config.mcp ?? {})
  } catch {}
  return {
    ok: mcpHit,
    details: [
      { label: 'MCP server', ok: mcpHit, path: configPathOpencode },
      { label: '/vision 命令', ok: existsSync(cmdPath), path: cmdPath },
    ],
  }
}

function check(label: string, ok: boolean, detail?: string): void {
  const mark = ok ? pc.green('✓') : pc.yellow('!')
  console.log(`  ${mark} ${label}${detail ? pc.dim(` - ${detail}`) : ''}`)
}

export async function doctor(): Promise<void> {
  console.log(pc.bold('vision-relay doctor\n'))
  console.log(pc.dim(`  home     ${userHome()}`))
  console.log(pc.dim(`  platform ${process.platform}`))

  console.log(pc.bold('环境'))
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string
  }
  console.log(`  版本      ${version}`)
  console.log(`  Node      ${process.version}`)

  console.log(pc.bold('\n配置'))
  try {
    const { config, exists } = loadConfig()
    check('配置文件', exists, exists ? configPath() : '未创建，运行 vision-relay init')
    if (exists) {
      const errs = validateConfig(config)
      check('配置完整', errs.length === 0, errs.join('; ') || undefined)
      if (errs.length === 0) {
        console.log(
          `  ${pc.dim(`视觉模型: ${config.vision.type} / ${config.vision.model} @ ${config.vision.baseUrl}`)}`,
        )
      }
    }
  } catch (e) {
    check('配置文件', false, (e as Error).message)
  }

  console.log(pc.bold('\n终端接线'))
  console.log(pc.dim('  先查本地 CLI/App 是否真实安装，再查配置（配置文件存在 ≠ 终端存在）'))
  const installedList = ALL_TERMINALS.filter((t) => isTerminalInstalled(t).installed)
  if (!installedList.length) console.log(pc.dim('  未检测到本地 CLI（claude / codex / opencode / cursor）'))

  // Claude Code 版本检测（仅当 claude CLI 真实安装时）
  if (isTerminalInstalled('claude-code').installed) {
    const info = getClaudeCodeVersion()
    if (info) {
      console.log(`  ${pc.cyan('Claude Code')} ${info.version}`)
      if (!needsMatcherField(info.version)) {
        console.log(`    ${pc.yellow('⚠')} 版本 < ${MIN_MATCHER_VERSION}，hook 可能不需要 matcher 字段`)
      }
    } else {
      console.log(`  ${pc.yellow('⚠')} 检测到 Claude Code 配置，但无法获取版本（claude 命令不在 PATH 中）`)
    }
    // 检查 hook 配置中是否有 matcher 字段
    try {
      const settingsPath = claudeSettingsPath()
      if (existsSync(settingsPath)) {
        const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
        const hooksRoot = (settings.hooks ?? {}) as Record<string, unknown>
        const entries = Array.isArray(hooksRoot['UserPromptSubmit'])
          ? (hooksRoot['UserPromptSubmit'] as Array<Record<string, unknown>>)
          : []
        for (const entry of entries) {
          const list = Array.isArray(entry.hooks) ? (entry.hooks as Array<Record<string, unknown>>) : []
          const hasVisionRelay = list.some((h) => typeof h.command === 'string' && h.command.includes('vision-relay'))
          if (hasVisionRelay && typeof entry.matcher === 'undefined') {
            console.log(`    ${pc.yellow('⚠')} hook 缺少 matcher 字段 — 运行 vision-relay setup 修复`)
          }
        }
      }
    } catch {}
  }

  for (const t of ALL_TERMINALS) {
    const inst = isTerminalInstalled(t)
    if (t === 'antigravity') {
      // 无宿主写入：Gemini 4 原生多模态无需视觉中转；真实关系是 agy 可作免费视觉引擎
      if (inst.installed) {
        check('Antigravity', true, `已安装（${inst.via}）— Gemini 4 原生多模态无需视觉中转；agy 可作免费视觉引擎`)
      } else {
        console.log(
          `  ${pc.dim('○')} Antigravity ${pc.dim('- 未安装（原生多模态无需中转；如需免费视觉引擎: antigravity.google/docs/cli/install）')}`,
        )
      }
      continue
    }
    const w = wiring(t)
    if (!inst.installed) {
      // 残留只认 vision-relay 自己写过的内容；宿主自有配置不算「setup 遗留」
      const vrLeftover = w.details.filter((d) => existsSync(d.path) && readText(d.path).includes('vision-relay'))
      const ownConfig = w.details.filter((d) => existsSync(d.path) && !readText(d.path).includes('vision-relay'))
      if (vrLeftover.length) {
        console.log(`  ${pc.dim('○')} ${TERMINAL_LABELS[t]} ${pc.dim('- 未安装（vision-relay 配置残留，装 CLI 后才生效）')}`)
        for (const d of vrLeftover) console.log(`      ${pc.dim(`· 残留 ${d.label}: ${d.path}`)}`)
        console.log(`      ${pc.dim('  运行 vision-relay cleanup 可清理（--dry-run 预览）')}`)
      } else if (ownConfig.length) {
        console.log(
          `  ${pc.dim('○')} ${TERMINAL_LABELS[t]} ${pc.dim(`- 未安装（检测到宿主自有配置，未含 vision-relay: ${ownConfig.map((d) => d.path).join(', ')}）`)}`,
        )
      } else {
        console.log(`  ${pc.dim('○')} ${TERMINAL_LABELS[t]} ${pc.dim('- 未安装')}`)
      }
      continue
    }
    check(
      TERMINAL_LABELS[t],
      w.ok,
      w.ok ? `已接线（检测: ${inst.via}）` : `已安装（${inst.via}），未接线 — 运行 vision-relay setup`,
    )
    for (const d of w.details) {
      const mark = d.ok ? pc.green('✓') : pc.yellow('·')
      console.log(`      ${mark} ${pc.dim(`${d.label}: ${d.path}`)}`)
    }
    if (t === 'codex') {
      const legacy = join(codexHome(), 'prompts', 'vision.md')
      if (existsSync(legacy)) {
        console.log(`      ${pc.yellow('!')} ${pc.dim(`失效残留（Codex 不再从 prompts 注册斜杠命令，setup 会清理）: ${legacy}`)}`)
      }
    }
  }

  console.log(pc.bold('\n会话包装（vision-relay claude）'))
  console.log(
    pc.dim('  对话内粘贴改写：临时 ANTHROPIC_BASE_URL→本机，不写 settings / 不改 cc-switch 模型'),
  )
  const wrap = checkClaudeWrapReady()
  for (const i of wrap.items) {
    check(i.label, i.ok, i.detail)
  }
  // settings BASE_URL 展示（本机地址为合法上游：cc-switch 聚合模式等本地代理）
  const settingsPath = claudeSettingsPath()
  try {
    if (existsSync(settingsPath)) {
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
        env?: Record<string, string>
      }
      const base = settings.env?.ANTHROPIC_BASE_URL
      if (base) {
        check(
          'settings BASE_URL',
          true,
          isLoopbackBaseUrl(base) ? `${base}（本机代理，如 cc-switch 聚合模式）` : base,
        )
      }
    }
  } catch {}
  if (wrap.ok) {
    console.log(pc.dim('\n  用法: vision-relay claude   # 然后在对话里粘贴图片'))
  }

  console.log(pc.bold('\n会话包装（vision-relay codex）'))
  console.log(
    pc.dim('  对话内粘贴改写：临时 -c 把 model_provider 指到本机代理（不写 config.toml / 不改 cc-switch）'),
  )
  const codexWrap = checkCodexWrapReady()
  for (const i of codexWrap.items) {
    check(i.label, i.ok, i.detail)
  }
  if (codexWrap.ok) {
    console.log(pc.dim('\n  用法: vision-relay codex   # 然后在对话里粘贴图片（或 codex -i 图片）'))
  }

  console.log(pc.bold('\n通用包裹（vision-relay <agent> / wrap）'))
  console.log(
    pc.dim('  vr <agent> [args...]（如 vr opencode）：自动解析已配置上游并直接包裹启动'),
  )
  console.log(
    pc.dim('  显式指定上游：vision-relay wrap --upstream <编码上游URL> -- <command> [args...]'),
  )
  console.log(
    pc.dim('  默认注入 ANTHROPIC_BASE_URL / OPENAI_BASE_URL → 本机代理；--env VAR 追加其它环境变量；--port 固定端口便于 --base-url 型 agent'),
  )
}
