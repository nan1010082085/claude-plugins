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
// 每用例独立的会话状态，避免跨用例污染
let session: { nextId: number; pending: Map<number, (value: Record<string, unknown>) => void>; stdoutBuf: string }

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'vault-sync-mcp-'))
  workRoot = join(root, 'work')
  vaultRoot = join(root, 'vault')
  xdg = join(root, 'xdg')
  mkdirSync(join(workRoot, 'demo', 'docs'), { recursive: true })
  writeFileSync(join(workRoot, 'demo', 'README.md'), '# demo')
  mkdirSync(join(xdg, 'vault-sync'), { recursive: true })
  writeFileSync(join(xdg, 'vault-sync', 'config.json'), JSON.stringify({ workRoot, vaultRoot }))
  session = { nextId: 1, pending: new Map(), stdoutBuf: '' }
  proc = spawn(process.execPath, [cliPath, 'mcp'], { env: { ...process.env, XDG_CONFIG_HOME: xdg } })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    session.stdoutBuf += chunk
    let idx: number
    while ((idx = session.stdoutBuf.indexOf('\n')) >= 0) {
      const line = session.stdoutBuf.slice(0, idx)
      session.stdoutBuf = session.stdoutBuf.slice(idx + 1)
      if (!line.trim()) continue
      try {
        const msg = JSON.parse(line) as { id?: number; result?: Record<string, unknown>; error?: Record<string, unknown> }
        if (msg.id !== undefined) session.pending.get(msg.id)?.(msg)
      } catch {
        // 守卫：坏行不得掀翻整个测试进程
      }
    }
  })
  await rpc('initialize', { protocolVersion: '2024-11-05' })
})

afterEach(async () => {
  const exited = new Promise(resolve => proc.once('exit', resolve))
  proc.kill()
  await exited
  rmSync(root, { recursive: true, force: true })
})

function rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = session.nextId++
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP 无响应（进程可能已死）: ' + method)), 4000)
    proc.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error('MCP 进程提前退出 code=' + code + '，请求: ' + method))
    })
    session.pending.set(id, value => {
      clearTimeout(timer)
      session.pending.delete(id)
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
  it('initialize 返回 serverInfo，tools/list 两工具', async () => {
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

  it('非字符串 project 拒绝，不落全量', async () => {
    const { isError } = await call('vault_sync_check', { project: 123 })
    expect(isError).toBe(true)
    const apply = await call('vault_sync_apply', { project: 123, all: true })
    expect(apply.isError).toBe(true)
    expect(existsSync(vaultRoot)).toBe(false, '错误参数绝不能触发全量写入')
  })

  it('畸形输入不杀进程（null 行 / 非字符串 method）', async () => {
    proc.stdin.write('null\n')
    proc.stdin.write('{"jsonrpc":"2.0","id":99,"method":123}\n')
    proc.stdin.write('{"jsonrpc":"2.0","id":100,"method":null,"params":{}}\n')
    proc.stdin.write('not-json-at-all\n')
    const msg = await rpc('tools/list', {})
    expect((msg.result as { tools: unknown[] }).tools).toHaveLength(2)
  })

  it('非 JSON 行回 -32700 Parse error 帧', async () => {
    proc.stdin.write('not-json-at-all\n')
    const msg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('parse error 帧缺失')), 4000)
      const prev = session.pending
      // id:null 帧走原始输出捕获
      session.pending = new Map()
      const check = (chunk: string) => {
        for (const line of chunk.split('\n')) {
          if (line.includes('-32700')) {
            clearTimeout(timer)
            proc.stdout.off('data', check)
            session.pending = prev
            resolve(JSON.parse(line))
          }
        }
      }
      proc.stdout.on('data', check)
    })
    expect((msg.error as { code?: number }).code).toBe(-32700)
  })

  it('带 id 的畸形 method 回错误帧，不静默挂起', async () => {
    proc.stdin.write('{"jsonrpc":"2.0","id":555,"method":123}\n')
    const msg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('带 id 的畸形请求无响应')), 4000)
      session.pending.set(555, value => {
        clearTimeout(timer)
        resolve(value)
      })
    })
    expect((msg.error as { code?: number }).code).toBe(-32600)
  })

  it('尾包无换行的请求也被应答', async () => {
    proc.stdin.write('{"jsonrpc":"2.0","id":777,"method":"ping","params":{}}')
    const msg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('尾包请求无响应')), 4000)
      session.pending.set(777, value => {
        clearTimeout(timer)
        resolve(value)
      })
      proc.stdin.end()
    })
    expect(msg.result).toEqual({})
  })

  it('无 id 的请求视为 notification，不回包', async () => {
    proc.stdin.write('{"jsonrpc":"2.0","method":"ping","params":{}}\n')
    const msg = await rpc('tools/list', {})
    expect((msg.result as { tools: unknown[] }).tools).toHaveLength(2)
  })

  it('未知工具报 isError', async () => {
    const { text, isError } = await call('nope', {})
    expect(isError).toBe(true)
    expect(text).toContain('unknown tool')
  })
})
