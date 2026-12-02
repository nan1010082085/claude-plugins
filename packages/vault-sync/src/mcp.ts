import { createRequire } from 'node:module'
import { loadConfig, parseScope, message } from './config.js'
import { plan, sync } from './core.js'

const require = createRequire(import.meta.url)
const { version } = require('../package.json') as { version: string }

const CHECK_TOOL = {
  name: 'vault_sync_check',
  description:
    '只读检查本地项目文档与 Obsidian Vault 的同步状态（不产生任何写入）。' +
    '返回逐项目逐入口的 ok/todo/conflict/manual/deprecated 计划与计数；' +
    '不传 project 则检查全部。典型问题：「检查 claude-plugins 缺哪些文档入口」「Vault 里哪些文档已废弃」。',
  inputSchema: {
    type: 'object' as const,
    properties: {
      project: { type: 'string', description: '工作区一级目录名；省略则检查全部项目' },
    },
  },
}

const APPLY_TOOL = {
  name: 'vault_sync_apply',
  description:
    '把本地项目文档同步进 Vault（写操作）：创建缺失的主页与软链接、更新主页托管段、标记废弃清单。' +
    '永不删除用户文档与链接（仅清理自身崩溃残留的 .index.md.*.tmp 临时文件）；有冲突的项目整体跳过。必须显式给出 project=项目名 或 all=true（不接受省略）。' +
    '典型问题：「把这个项目同步到 Vault」「同步全部项目」。',
  inputSchema: {
    type: 'object' as const,
    properties: {
      project: { type: 'string', description: '工作区一级目录名（与 all 二选一）' },
      all: { type: 'boolean', description: '全量同步全部项目，须显式传 true' },
    },
  },
}

interface JsonRpcRequest {
  jsonrpc?: string
  id?: number | string | null
  method?: string
  params?: Record<string, unknown>
}

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

let configOverrides: { workRoot?: string; vaultRoot?: string } = {}

async function callTool(params: Record<string, unknown> | undefined): Promise<unknown> {
  const args = (params?.arguments ?? {}) as Record<string, unknown>
  const rawProject = args.project
  if (rawProject !== undefined && typeof rawProject !== 'string') {
    return { content: [{ type: 'text', text: '[vault-sync] 错误: project 必须为字符串' }], isError: true }
  }
  const project = rawProject as string | undefined
  const all = args.all
  try {
    if (params?.name === CHECK_TOOL.name) {
      const report = await plan(await loadConfig(configOverrides), parseScope(project !== undefined ? { project } : {}))
      return { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] }
    }
    if (params?.name === APPLY_TOOL.name) {
      // 写操作：必须项目名或显式 all: true（requireExplicit）
      const scope = parseScope({ project, all }, { requireExplicit: true })
      const result = await sync(await loadConfig(configOverrides), scope)
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
    }
    throw new Error('unknown tool: ' + String(params?.name) + '（可用工具: ' + CHECK_TOOL.name + '、' + APPLY_TOOL.name + '）')
  } catch (e) {
    return { content: [{ type: 'text', text: '[vault-sync] 错误: ' + message(e) }], isError: true }
  }
}

async function handleMessage(msg: JsonRpcRequest): Promise<void> {
  if (!msg || typeof msg !== 'object') return
  const { id, params } = msg
  const method = msg.method
  if (typeof method !== 'string') {
    // 畸形但带 id：必须回错误帧，否则客户端永久挂起；无 id 的静默忽略
    if (id !== undefined) {
      send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request: method 必须为字符串' } })
    }
    return
  }
  // notification（含 notifications/ 前缀与无 id 请求）不回包
  if (method.startsWith('notifications/') || id === undefined) return
  try {
    let result: unknown
    if (method === 'initialize') {
      result = {
        protocolVersion: typeof params?.protocolVersion === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.protocolVersion) ? params.protocolVersion : '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'vault-sync-relay', version },
      }
    } else if (method === 'tools/list') {
      result = { tools: [CHECK_TOOL, APPLY_TOOL] }
    } else if (method === 'tools/call') {
      result = await callTool(params)
    } else if (method === 'ping') {
      result = {}
    } else {
      throw new Error('unknown method: ' + String(method))
    }
    send({ jsonrpc: '2.0', id, result })
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: message(e) } })
  }
}

/** stdio MCP server：逐行 JSON-RPC，由宿主按需拉起；stdout 只输出协议，诊断走 stderr */
export async function runMcpServer(overrides: { workRoot?: string; vaultRoot?: string } = {}): Promise<void> {
  configOverrides = overrides
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    buf += chunk
    let idx: number
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      try {
        void handleMessage(JSON.parse(line)).catch(() => {})
      } catch {
        // 非 JSON 行：按 JSON-RPC 回 -32700 Parse error（id 为 null），避免客户端静默挂起
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      }
    }
  })
  await new Promise<void>(resolve => {
    process.stdin.on('end', () => {
      // 尾包没有换行时也要处理，否则最后一条请求永远挂起
      const rest = buf.trim()
      buf = ''
      if (rest) {
        try {
          void handleMessage(JSON.parse(rest)).catch(() => {})
        } catch {
          send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        }
      }
      resolve()
    })
    process.stdin.on('error', resolve)
  })
}

/** 导出供测试：处理单条 JSON-RPC 消息 */
export async function handleMessageForTest(msg: unknown): Promise<void> {
  await handleMessage(msg as JsonRpcRequest)
}
