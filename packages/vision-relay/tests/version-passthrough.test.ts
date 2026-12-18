import { afterEach, describe, expect, it } from 'vitest'
import { isWindows } from '../src/paths.js'
import {
  detectVersionPassthrough,
  isVersionProbeArgs,
  runVersionPassthrough,
} from '../src/version-passthrough.js'

const prevCodexBin = process.env.VISION_RELAY_CODEX_BIN
const prevClaudeBin = process.env.VISION_RELAY_CLAUDE_BIN

afterEach(() => {
  if (prevCodexBin === undefined) delete process.env.VISION_RELAY_CODEX_BIN
  else process.env.VISION_RELAY_CODEX_BIN = prevCodexBin
  if (prevClaudeBin === undefined) delete process.env.VISION_RELAY_CLAUDE_BIN
  else process.env.VISION_RELAY_CLAUDE_BIN = prevClaudeBin
})

describe('isVersionProbeArgs', () => {
  it('仅版本 flag 才算探测', () => {
    expect(isVersionProbeArgs(['--version'])).toBe(true)
    expect(isVersionProbeArgs(['-V'])).toBe(true)
    expect(isVersionProbeArgs(['-v'])).toBe(false)
    expect(isVersionProbeArgs(['exec', '--version'])).toBe(false)
    expect(isVersionProbeArgs([])).toBe(false)
  })
})

describe('detectVersionPassthrough', () => {
  it('vr codex --version 直接透传给 codex，而不是 vr 自己的版本', () => {
    process.env.VISION_RELAY_CODEX_BIN = '/fake/bin/codex'
    expect(detectVersionPassthrough(['node', 'vr', 'codex', '--version'])).toEqual({
      command: '/fake/bin/codex',
      args: ['--version'],
      useShell: isWindows(),
    })
  })

  it('vr codex 过滤包装器自己的 -q / --upstream 后仍是版本探测', () => {
    process.env.VISION_RELAY_CODEX_BIN = '/fake/bin/codex'
    expect(
      detectVersionPassthrough(['node', 'vr', 'codex', '-q', '--upstream', 'http://x', '--version']),
    ).toEqual({
      command: '/fake/bin/codex',
      args: ['--version'],
      useShell: isWindows(),
    })
  })

  it('vr codex exec --version 不是版本探测，仍走会话包装', () => {
    expect(detectVersionPassthrough(['node', 'vr', 'codex', 'exec', '--version'])).toBeNull()
  })

  it('vr claude --version / -v 透传给 claude', () => {
    process.env.VISION_RELAY_CLAUDE_BIN = '/fake/bin/claude'
    expect(detectVersionPassthrough(['node', 'vr', 'claude', '--version'])).toEqual({
      command: '/fake/bin/claude',
      args: ['--version'],
      useShell: isWindows(),
    })
    expect(detectVersionPassthrough(['node', 'vr', 'claude', '-q', '-v'])).toEqual({
      command: '/fake/bin/claude',
      args: ['-v'],
      useShell: isWindows(),
    })
  })

  it('vr --version 仍是 vr 自己的版本', () => {
    expect(detectVersionPassthrough(['node', 'vr', '--version'])).toBeNull()
  })

  it('动态 agent 的版本探测也透传', () => {
    expect(detectVersionPassthrough(['node', 'vr', 'opencode', '--version'])).toEqual({
      command: 'opencode',
      args: ['--version'],
      useShell: isWindows(),
    })
    expect(detectVersionPassthrough(['node', 'vr', 'opencode', 'run'])).toBeNull()
  })
})

describe('runVersionPassthrough', () => {
  it('透传底层进程退出码', async () => {
    const code = await runVersionPassthrough({
      command: process.execPath,
      args: ['-e', 'process.exit(3)'],
      useShell: false,
    })
    expect(code).toBe(3)
  })
})
