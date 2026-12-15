import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CODEX_WRAP_PROVIDER_ID,
  buildCodexArgv,
  buildCodexProviderOverrides,
  parseCodexArgs,
  parseCodexConfig,
  resolveCodexUpstream,
} from '../src/wrap-codex.js'

function tmpConfigPath(content: string): string {
  const dir = join(tmpdir(), `vr-codex-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  const p = join(dir, 'config.toml')
  writeFileSync(p, content)
  return p
}

describe('parseCodexConfig', () => {
  it('提取 model_provider / openai_base_url / model_providers 字段并忽略注释', () => {
    const cfg = parseCodexConfig(`
# comment
model_provider = "custom"
openai_base_url = "http://127.0.0.1:15721/v1" # inline comment

[mcp_servers.vision-relay]
command = "vision-relay"

[model_providers.custom]
name = "Custom"
base_url = "https://api.example.com/v1"
env_key = "CUSTOM_KEY"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
`)
    expect(cfg.modelProvider).toBe('custom')
    expect(cfg.openaiBaseUrl).toBe('http://127.0.0.1:15721/v1')
    expect(cfg.providers.custom).toEqual({
      name: 'Custom',
      baseUrl: 'https://api.example.com/v1',
      envKey: 'CUSTOM_KEY',
      wireApi: 'responses',
      requiresOpenaiAuth: false,
      supportsWebsockets: false,
    })
  })

  it('忽略引号内的 # 与其它 section', () => {
    const cfg = parseCodexConfig(`
openai_base_url = "https://example.com/a#b"
[desktop]
model_provider = "should-ignore"
`)
    expect(cfg.openaiBaseUrl).toBe('https://example.com/a#b')
    expect(cfg.modelProvider).toBeUndefined()
  })
})

describe('resolveCodexUpstream', () => {
  it('默认 provider 用 config.toml 的 openai_base_url', () => {
    const p = tmpConfigPath('openai_base_url = "http://127.0.0.1:15721/v1/"\n')
    const r = resolveCodexUpstream({}, { configPath: p })
    expect(r.upstream).toBe('http://127.0.0.1:15721/v1')
    expect(r.providerId).toBe('openai')
    expect(r.source).toBe('config')
  })

  it('显式 --upstream 优先于环境变量与配置', () => {
    const p = tmpConfigPath('openai_base_url = "http://127.0.0.1:15721/v1"\n')
    const r = resolveCodexUpstream(
      { OPENAI_BASE_URL: 'https://env.example.com/v1' },
      { configPath: p, upstreamOverride: 'http://127.0.0.1:9000' },
    )
    expect(r.upstream).toBe('http://127.0.0.1:9000')
    expect(r.source).toBe('flag')
  })

  it('环境变量 OPENAI_BASE_URL 优先于配置', () => {
    const p = tmpConfigPath('openai_base_url = "http://127.0.0.1:15721/v1"\n')
    const r = resolveCodexUpstream({ OPENAI_BASE_URL: 'https://env.example.com/v1/' }, { configPath: p })
    expect(r.upstream).toBe('https://env.example.com/v1')
    expect(r.source).toBe('env')
  })

  it('无 config 时回落到默认 OpenAI 地址', () => {
    const r = resolveCodexUpstream({}, { configPath: join(tmpdir(), 'vr-no-such-config.toml') })
    expect(r.upstream).toBe('https://api.openai.com/v1')
    expect(r.source).toBe('default')
    expect(r.configReadable).toBe(false)
  })

  it('自定义 model_provider 用其 base_url', () => {
    const p = tmpConfigPath(`
model_provider = "deepseek"
[model_providers.deepseek]
base_url = "https://api.deepseek.com/v1"
wire_api = "chat"
env_key = "DEEPSEEK_API_KEY"
`)
    const r = resolveCodexUpstream({}, { configPath: p })
    expect(r.providerId).toBe('deepseek')
    expect(r.upstream).toBe('https://api.deepseek.com/v1')
    expect(r.source).toBe('provider')
    expect(r.provider?.wireApi).toBe('chat')
  })

  it('自定义 provider 缺 base_url 抛清晰错误', () => {
    const p = tmpConfigPath('model_provider = "missing"\n[model_providers.missing]\nname = "x"\n')
    expect(() => resolveCodexUpstream({}, { configPath: p })).toThrow(/missing/)
  })

  it('无效 upstream 抛错', () => {
    const p = tmpConfigPath('openai_base_url = "ftp://bad"\n')
    expect(() => resolveCodexUpstream({}, { configPath: p })).toThrow(/无效/)
  })
})

describe('buildCodexProviderOverrides', () => {
  it('默认 openai provider：临时 provider 指向代理、关 websockets、requires_openai_auth=true', () => {
    const p = tmpConfigPath('openai_base_url = "http://127.0.0.1:15721/v1"\n')
    const r = resolveCodexUpstream({}, { configPath: p })
    const argv = buildCodexProviderOverrides('http://127.0.0.1:5555', r)
    const text = argv.join(' ')
    expect(text).toContain(`model_provider="${CODEX_WRAP_PROVIDER_ID}"`)
    expect(text).toContain(`model_providers.${CODEX_WRAP_PROVIDER_ID}.base_url="http://127.0.0.1:5555"`)
    expect(text).toContain(`model_providers.${CODEX_WRAP_PROVIDER_ID}.wire_api="responses"`)
    expect(text).toContain(`model_providers.${CODEX_WRAP_PROVIDER_ID}.supports_websockets=false`)
    expect(text).toContain(`model_providers.${CODEX_WRAP_PROVIDER_ID}.requires_openai_auth=true`)
    // 每个 -c 后面跟一个 key=value
    for (let i = 0; i < argv.length; i += 2) expect(argv[i]).toBe('-c')
  })

  it('自定义 provider 复制 wire_api / env_key', () => {
    const p = tmpConfigPath(`
model_provider = "deepseek"
[model_providers.deepseek]
base_url = "https://api.deepseek.com/v1"
wire_api = "chat"
env_key = "DEEPSEEK_API_KEY"
`)
    const r = resolveCodexUpstream({}, { configPath: p })
    const argv = buildCodexProviderOverrides('http://127.0.0.1:5555/', r)
    const text = argv.join(' ')
    expect(text).toContain(`model_providers.${CODEX_WRAP_PROVIDER_ID}.wire_api="chat"`)
    expect(text).toContain(`model_providers.${CODEX_WRAP_PROVIDER_ID}.env_key="DEEPSEEK_API_KEY"`)
    expect(text).not.toContain('requires_openai_auth')
    // 尾斜杠被去掉
    expect(text).toContain(`model_providers.${CODEX_WRAP_PROVIDER_ID}.base_url="http://127.0.0.1:5555"`)
  })

  it('buildCodexArgv 覆盖参数在前、用户参数透传', () => {
    expect(buildCodexArgv(['-c', 'a=1'], ['exec', '-i', 'a.png'])).toEqual([
      '-c',
      'a=1',
      'exec',
      '-i',
      'a.png',
    ])
  })
})

describe('parseCodexArgs', () => {
  it('过滤 -q/--quiet 与 --upstream，其余透传', () => {
    expect(parseCodexArgs(['-q', 'exec', '--upstream', 'http://127.0.0.1:1', '-i', 'a.png'])).toEqual({
      args: ['exec', '-i', 'a.png'],
      quiet: true,
      upstream: 'http://127.0.0.1:1',
    })
    expect(parseCodexArgs(['--quiet', '--upstream=http://x', 'exec'])).toEqual({
      args: ['exec'],
      quiet: true,
      upstream: 'http://x',
    })
  })

  it('-- 之后原样保留（包括类似选项的参数）', () => {
    const r = parseCodexArgs(['exec', '--', '--upstream', '-q'])
    expect(r).toEqual({ args: ['exec', '--', '--upstream', '-q'], quiet: false, upstream: undefined })
  })

  it('--upstream 缺值抛错', () => {
    expect(() => parseCodexArgs(['--upstream'])).toThrow(/URL/)
  })
})
