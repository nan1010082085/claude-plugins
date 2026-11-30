import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * 跨平台用户主目录（macOS / Windows / Git Bash）。
 * Windows 优先 USERPROFILE，避免 Git Bash 的 HOME=/d/... 与 Node/Claude 实际目录不一致。
 */
export function userHome(): string {
  if (process.env.VISION_RELAY_HOME) return process.env.VISION_RELAY_HOME
  if (process.platform === 'win32') {
    const up = process.env.USERPROFILE?.trim()
    if (up && existsSync(up)) return up
  }
  const envHome = process.env.HOME?.trim()
  if (envHome && existsSync(envHome)) return envHome
  return homedir()
}

/** `~/.claude`（可用 CLAUDE_CONFIG_DIR 覆盖） */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || join(userHome(), '.claude')
}

export function claudeSettingsPath(): string {
  return join(claudeConfigDir(), 'settings.json')
}

/** Claude 用户级 MCP：`~/.claude.json` */
export function claudeUserMcpPath(): string {
  return join(userHome(), '.claude.json')
}

export function codexHome(): string {
  return process.env.CODEX_HOME?.trim() || join(userHome(), '.codex')
}

export function cursorConfigDir(): string {
  return join(userHome(), '.cursor')
}

export function opencodeConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  if (xdg) return join(xdg, 'opencode')
  return join(userHome(), '.config', 'opencode')
}

/** Pi 用户 agent 目录：`~/.pi/agent`（mcp.json / 会话 / 凭据所在，Pi 官方文档） */
export function piAgentDir(): string {
  return join(userHome(), '.pi', 'agent')
}

/** Gemini CLI 配置目录：`~/.gemini`（settings.json / skills） */
export function geminiConfigDir(): string {
  return join(userHome(), '.gemini')
}

/** 跨运行时共享 skills 目录：`~/.agents/skills`（Pi / OpenCode / Copilot CLI 共用，Agent Skills 规范） */
export function agentsSkillsDir(): string {
  return join(userHome(), '.agents', 'skills')
}

export function isWindows(): boolean {
  return process.platform === 'win32'
}
