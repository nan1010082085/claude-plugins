import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildClaudeArgv,
  isLoopbackBaseUrl,
  probeUpstream,
  resolveClaudeUpstream,
  sessionSettingsPath,
  writeSessionSettingsFile,
} from '../src/wrap-claude.js'

const prevHome = process.env.HOME
const prevConfig = process.env.VISION_RELAY_CONFIG_DIR

afterEach(() => {
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  if (prevConfig === undefined) delete process.env.VISION_RELAY_CONFIG_DIR
  else process.env.VISION_RELAY_CONFIG_DIR = prevConfig
})

describe('resolveClaudeUpstream', () => {
  it('isLoopbackBaseUrl', () => {
    expect(isLoopbackBaseUrl('http://127.0.0.1:8347')).toBe(true)
    expect(isLoopbackBaseUrl('http://[::1]:8347')).toBe(true)
    expect(isLoopbackBaseUrl('http://[::ffff:127.0.0.1]:8347')).toBe(true)
    expect(isLoopbackBaseUrl('https://ark.cn-beijing.volces.com/api/coding')).toBe(false)
  })

  it('优先环境变量（含本机聚合代理）', () => {
    const r = resolveClaudeUpstream({
      ANTHROPIC_BASE_URL: 'https://example.com/coding/',
    })
    expect(r.upstream).toBe('https://example.com/coding')
    expect(r.source).toBe('env')
  })

  it('环境变量为本机（本地聚合代理）也接受，不再抛环路错误', () => {
    const r = resolveClaudeUpstream({
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
    })
    expect(r.upstream).toBe('http://127.0.0.1:15721')
    expect(r.source).toBe('env')
  })

  it('settings 为本机（cc-switch 聚合模式）也接受', () => {
    const home = join(tmpdir(), `vr-wrap-loop-${Date.now()}`)
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721' } }),
    )
    process.env.HOME = home
    const r = resolveClaudeUpstream({})
    expect(r.upstream).toBe('http://127.0.0.1:15721')
    expect(r.source).toBe('settings')
  })

  it('settings 本机地址去掉尾斜杠', () => {
    const home = join(tmpdir(), `vr-wrap-loop2-${Date.now()}`)
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://localhost:20128/' } }),
    )
    process.env.HOME = home
    const r = resolveClaudeUpstream({})
    expect(r.upstream).toBe('http://localhost:20128')
    expect(r.source).toBe('settings')
  })

  it('writeSessionSettingsFile 写入固定路径，buildClaudeArgv 使用 --settings', () => {
    const file = writeSessionSettingsFile('http://127.0.0.1:9999')
    expect(file).toBe(sessionSettingsPath())
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999' },
    })
    const argv = buildClaudeArgv(file, ['-c'])
    expect(argv).toEqual(['--settings', file, '-c'])
  })
})

describe('probeUpstream（启动前可达性检查，防旧代理残留/聚合代理未启动）', () => {
  it('可达上游（任意 HTTP 响应，含 404）通过', async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const port = (srv.address() as { port: number }).port
    try {
      await expect(probeUpstream(`http://127.0.0.1:${port}`, 2000)).resolves.toBeUndefined()
    } finally {
      await new Promise((r) => srv.close(r))
    }
  })

  it('拒绝连接的端口报清晰错误（旧代理残留/未启动）', async () => {
    // 先占用再释放，拿到一个当前无人监听的端口
    const tmp = createServer()
    await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', () => r()))
    const port = (tmp.address() as { port: number }).port
    await new Promise((r) => tmp.close(r))
    await expect(probeUpstream(`http://127.0.0.1:${port}`, 2000)).rejects.toThrow(/无法连接/)
  })
})
