import { describe, expect, it } from 'vitest'
import { DEFAULT_WRAP_ENV, buildWrapEnv, parseWrapArgs } from '../src/wrap.js'

describe('parseWrapArgs', () => {
  it('解析 upstream / port / env / quiet 与 -- 后的命令', () => {
    expect(
      parseWrapArgs([
        '--upstream',
        'http://127.0.0.1:15721',
        '--port',
        '18080',
        '--env',
        'GEMINI_API_BASE,OPENAI_API_BASE',
        '-q',
        '--',
        'opencode',
        'run',
      ]),
    ).toEqual({
      upstream: 'http://127.0.0.1:15721',
      port: 18080,
      env: ['GEMINI_API_BASE', 'OPENAI_API_BASE'],
      quiet: true,
      command: ['opencode', 'run'],
    })
  })

  it('支持 = 形式与不带 -- 直接给命令', () => {
    expect(() =>
      parseWrapArgs(['--upstream=http://x', '--port=0', 'pi']),
    ).toThrow(/无效端口/)
    expect(parseWrapArgs(['--upstream=http://x', '--env=FOO', 'pi', '--help'])).toEqual({
      upstream: 'http://x',
      env: ['FOO'],
      quiet: false,
      command: ['pi', '--help'],
    })
  })

  it('缺命令 / 缺 upstream 值 / 非法 env 名 / 未知选项抛错', () => {
    expect(() => parseWrapArgs(['--upstream', 'http://x'])).toThrow(/缺少要启动的命令/)
    expect(() => parseWrapArgs(['--upstream'])).toThrow(/URL/)
    expect(() => parseWrapArgs(['--env', 'BAD-NAME', '--', 'x'])).toThrow(/环境变量/)
    expect(() => parseWrapArgs(['--bogus', '--', 'x'])).toThrow(/未知选项/)
  })
})

describe('buildWrapEnv', () => {
  it('默认注入 ANTHROPIC_BASE_URL / OPENAI_BASE_URL 指向代理，保留原环境', () => {
    const env = buildWrapEnv({ PATH: '/bin', ANTHROPIC_BASE_URL: 'https://old' }, 'http://127.0.0.1:1234')
    expect(env.PATH).toBe('/bin')
    for (const k of DEFAULT_WRAP_ENV) expect(env[k]).toBe('http://127.0.0.1:1234')
  })

  it('--env 追加额外变量', () => {
    const env = buildWrapEnv({}, 'http://127.0.0.1:1234', ['GEMINI_API_BASE'])
    expect(env.GEMINI_API_BASE).toBe('http://127.0.0.1:1234')
    expect(env.OPENAI_BASE_URL).toBe('http://127.0.0.1:1234')
  })
})
