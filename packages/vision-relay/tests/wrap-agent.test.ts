import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_COMMANDS,
  agentEnvKey,
  agentEnvNames,
  isWrappedAgentInvocation,
  resolveAgentUpstream,
  resolveOpencodeConfigBaseUrl,
  stripJsonComments,
} from '../src/wrap-agent.js'

const prevOpenCodeConfig = process.env.OPENCODE_CONFIG
afterEach(() => {
  if (prevOpenCodeConfig === undefined) delete process.env.OPENCODE_CONFIG
  else process.env.OPENCODE_CONFIG = prevOpenCodeConfig
})

function tmpFile(name: string, content: string): string {
  const dir = join(tmpdir(), `vr-agent-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  const p = join(dir, name)
  writeFileSync(p, content)
  return p
}

describe('内置命令分派', () => {
  it('内置子命令不触发动态包裹，未知命令触发', () => {
    expect(BUILTIN_COMMANDS.has('codex')).toBe(true)
    expect(BUILTIN_COMMANDS.has('wrap')).toBe(true)
    expect(isWrappedAgentInvocation(['node', 'vr', 'codex', 'exec'])).toBeNull()
    expect(isWrappedAgentInvocation(['node', 'vr', '--version'])).toBeNull()
    expect(isWrappedAgentInvocation(['node', 'vr', 'opencode', 'run'])).toEqual({
      agent: 'opencode',
      args: ['run'],
    })
    expect(isWrappedAgentInvocation(['node', 'vr', '/usr/local/bin/my-agent', '--help'])).toEqual({
      agent: '/usr/local/bin/my-agent',
      args: ['--help'],
    })
  })

  it('agentEnvKey 归一 basename / 大小写 / 后缀', () => {
    expect(agentEnvKey('/usr/bin/OpenCode')).toBe('opencode')
    expect(agentEnvKey('gemini.cmd')).toBe('gemini')
  })

  it('agentEnvNames：默认两个 + gemini 追加 GOOGLE_GEMINI_BASE_URL', () => {
    expect(agentEnvNames('opencode')).toEqual(['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL'])
    expect(agentEnvNames('gemini')).toContain('GOOGLE_GEMINI_BASE_URL')
  })
})

describe('resolveAgentUpstream', () => {
  it('通用 agent：按 OPENAI_BASE_URL → ANTHROPIC_BASE_URL 顺序取环境变量', () => {
    expect(
      resolveAgentUpstream('opencode', {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
        OPENAI_BASE_URL: 'http://127.0.0.1:15721/v1/',
      }),
    ).toEqual({ upstream: 'http://127.0.0.1:15721/v1', source: 'env:OPENAI_BASE_URL' })
    expect(resolveAgentUpstream('pi', { ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721' })).toEqual({
      upstream: 'http://127.0.0.1:15721',
      source: 'env:ANTHROPIC_BASE_URL',
    })
  })

  it('gemini 优先 GOOGLE_GEMINI_BASE_URL', () => {
    expect(
      resolveAgentUpstream('gemini', {
        GOOGLE_GEMINI_BASE_URL: 'https://gemini-proxy.example.com/',
        OPENAI_BASE_URL: 'http://127.0.0.1:1',
      }),
    ).toEqual({ upstream: 'https://gemini-proxy.example.com', source: 'env:GOOGLE_GEMINI_BASE_URL' })
  })

  it('opencode 没环境变量时读配置 provider.options.baseURL（支持 JSONC 注释）', () => {
    const p = tmpFile(
      'opencode.jsonc',
      `{
        // comment
        "provider": {
          "custom": { "options": { "baseURL": "https://gateway.example.com/v1" } }
        }
      }`,
    )
    process.env.OPENCODE_CONFIG = p
    expect(resolveOpencodeConfigBaseUrl({ OPENCODE_CONFIG: p })).toEqual({
      upstream: 'https://gateway.example.com/v1',
      source: `config(${p})`,
    })
    expect(resolveAgentUpstream('opencode', { OPENCODE_CONFIG: p })).toEqual({
      upstream: 'https://gateway.example.com/v1',
      source: `config(${p})`,
    })
  })

  it('无效/缺失上游抛错并提示 vr wrap', () => {
    expect(() => resolveAgentUpstream('my-agent', {})).toThrow(/vision-relay wrap --upstream/)
    expect(() => resolveAgentUpstream('my-agent', { OPENAI_BASE_URL: 'not-a-url' })).toThrow(
      /vision-relay wrap/,
    )
  })
})

describe('stripJsonComments', () => {
  it('去注释但保留字符串里的 // 和 /*', () => {
    const out = stripJsonComments('{"url":"http://x/y","a":1 /* c */}\n// tail')
    expect(JSON.parse(out)).toEqual({ url: 'http://x/y', a: 1 })
  })
})
