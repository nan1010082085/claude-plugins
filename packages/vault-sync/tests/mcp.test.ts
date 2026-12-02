import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const cliPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js')

let root: string
let workRoot: string
let vaultRoot: string
let xdg: string
let proc: ChildProcessWithoutNullStreams
let nextId = 1
const pending = new Map<number, (value: Record<string, unknown>) => void>()
let stdoutBuf = ''

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-mcp-'))
  workRoot = join(root, 'work')
  vaultRoot = join(root, 'vault')
  xdg = join(root, 'xdg')
  mkdirSync(join(workRoot, 'demo', 'docs'), { recursive: true })
  writeFileSync(join(workRoot, 'demo', 'README.md'), '# demo')
  mkdirSync(join(xdg, 'vault-sync'), { recursive: true })
  writeFileSync(join(xdg, 'vault-sync', 'config.json'), JSON.stringify({ workRoot, vaultRoot }))
  proc = spawn(process.execPath, [cliPath, 'mcp'], { env: { ...process.env, XDG_CONFIG_HOME: xdg } })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    stdoutBuf += chunk
    let idx: number
    while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, idx)
      stdoutBuf = stdoutBuf.slice(idx + 1)
      if (!line.trim()) continue
      const msg = JSON.parse(line) as { id?: number; result?: Record<string, unknown>; error?: Record<string, unknown> }
      if (msg.id !== undefined) pending.get(msg.id)?.(msg)
    }
  })
  await rpc('initialize', { protocolVersion: '2024-11-05' })
})

afterEach(async () => {
  proc.kill()
  rmSync(root, { recursive: true, force: true })
})

function rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId++
  return new Promise(resolvePromise => {
    pending.set(id, value => {
      pending.delete(id)
      resolvePromise(value)
    })
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const msg = await rpc('tools/call', { name, arguments: args })
  const result = msg.result as { content?: Array<{ text?: string }>; isError?: boolean } | undefined
  if (!result) throw new Error('无 result: ' + JSON.stringify(msg))
  return { text: result.content?.[0]?.text ?? '', isError: result.isError === true }
}

describe('vault-sync MCP server', () => {
  it('initialize 返回 serverInfo', async () => {
    // beforeEach 里的 initialize 已握手成功；再看 tools/list 可用即协议正常
    const msg = await rpc('tools/list', {})
    const tools = (msg.result as { tools: Array<{ name: string }> }).tools.map(t => t.name)
    expect(tools).toEqual(['vault_sync_check', 'vault_sync_apply'])
  })

  it('vault_sync_check 省略 project 检查全部，返回计划 JSON', async () => {
    const { text, isError } = await call('vault_sync_check', {})
    expect(isError).toBe(false)
    const report = JSON.parse(text)
    expect(report.projects[0].project).toBe('demo')
    expect(report.counts).toHaveProperty('deprecated')
  })

  it('vault_sync_check 指定项目只查该项目', async () => {
    mkdirSync(join(workRoot, 'other'), { recursive: true })
    const report = JSON.parse((await call('vault_sync_check', { project: 'demo' })).text)
    expect(report.projects.map((p: { project: string }) => p.project)).toEqual(['demo'])
  })

  it('vault_sync_apply 缺省参数拒绝执行（须显式）', async () => {
    const { text, isError } = await call('vault_sync_apply', {})
    expect(isError).toBe(true)
    expect(text).toContain('all')
    expect(existsSync(vaultRoot)).toBe(false)
  })

  it('vault_sync_apply 同步指定项目', async () => {
    const { text, isError } = await call('vault_sync_apply', { project: 'demo' })
    expect(isError).toBe(false)
    const result = JSON.parse(text)
    expect(result.applied.length).toBeGreaterThan(0)
    expect(existsSync(join(vaultRoot, 'projects', 'demo', 'index.md'))).toBe(true)
  })

  it('vault_sync_apply all:true 全量同步', async () => {
    const result = JSON.parse((await call('vault_sync_apply', { all: true })).text)
    expect(result.plan.projects.length).toBe(1)
    expect(result.failed).toEqual([])
  })

  it('畸形输入不杀进程（null 行 / 非字符串 method）', async () => {
    proc.stdin.write('null\n')
    proc.stdin.write('{"jsonrpc":"2.0","id":99,"method":123}\n')
    proc.stdin.write('{"jsonrpc":"2.0","id":100,"method":null,"params":{}}\n')
    proc.stdin.write('not-json-at-all\n')
    // 进程仍能正常应答后续请求
    const msg = await rpc('tools/list', {})
    expect((msg.result as { tools: unknown[] }).tools).toHaveLength(2)
  })

  it('未知工具报 isError', async () => {
    const { text, isError } = await call('nope', {})
    expect(isError).toBe(true)
    expect(text).toContain('unknown tool')
  })
})
