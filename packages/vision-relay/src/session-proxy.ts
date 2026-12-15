import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import * as zlib from 'node:zlib'
import type { Config } from './config.js'
import {
  chatPathKind,
  isLoopbackHost,
  rewriteOpenAIChatBody,
  rewriteRequestBody,
  rewriteResponsesBody,
  type DescCache,
} from './rewrite.js'

export interface SessionProxyOptions {
  config: Config
  /** 真实编码上游（cc-switch / settings 中的 ANTHROPIC_BASE_URL）。允许本机地址：cc-switch 聚合模式等本地代理是合法上游 */
  upstreamBaseUrl: string
  /** 固定端口；0 = 系统分配 */
  port?: number
}

export interface SessionProxy {
  port: number
  baseUrl: string
  close: () => Promise<void>
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (c: Buffer) => {
      total += c.length
      if (total > maxBytes) {
        reject(new Error(`请求体超过 ${maxBytes} 字节`))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function joinUpstream(upstreamBaseUrl: string, reqUrl: string | undefined): string {
  const base = upstreamBaseUrl.replace(/\/+$/, '')
  let path = reqUrl && reqUrl.startsWith('/') ? reqUrl : `/${reqUrl ?? ''}`
  // 去重：上游 base 自带路径前缀（如 /v1）且请求路径也带同一前缀时，不拼成 /v1/v1/...
  try {
    const basePath = new URL(base).pathname.replace(/\/+$/, '')
    if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) {
      path = path.slice(basePath.length) || '/'
    } else if (basePath.endsWith('/v1') && (path === '/v1' || path.startsWith('/v1/'))) {
      path = path.slice(3) || '/'
    }
  } catch {}
  return `${base}${path}`
}

/**
 * 解码客户端请求体的 Content-Encoding（Codex 等客户端会把 POST body 做 zstd 压缩）。
 * 支持 zstd / gzip / deflate / br；不支持或解压失败时抛错（由调用方返回 415/400）。
 */
export function decompressRequestBody(buf: Buffer, encodingHeader: string): Buffer {
  const encodings = encodingHeader
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  let out = buf
  for (const enc of encodings.slice().reverse()) {
    if (enc === 'identity') continue
    if (enc === 'gzip' || enc === 'x-gzip') {
      out = zlib.gunzipSync(out)
    } else if (enc === 'deflate') {
      try {
        out = zlib.inflateSync(out)
      } catch {
        out = zlib.inflateRawSync(out)
      }
    } else if (enc === 'br') {
      out = zlib.brotliDecompressSync(out)
    } else if (enc === 'zstd') {
      const fn = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync
      if (typeof fn !== 'function') {
        throw new Error('请求体为 zstd 压缩，但当前 Node 版本不支持 zstd 解压（需 Node >= 22.15）')
      }
      out = fn(out)
    } else {
      throw new Error(`不支持的请求压缩编码: ${enc}`)
    }
  }
  return out
}

/**
 * gzip(1f 8b) / zstd(28 b5 2f fd) 魔数：body 仍是压缩流（fetch 未解压）。
 * fetch 会透明解压它支持的编码（gzip/deflate/br，新版含 zstd）但保留
 * content-encoding 头；若 body 已解压而头仍声明压缩，客户端会二次解压
 * 报错（ZstdDecompressionError / gzip incorrect header check）。
 */
export function hasCompressedMagic(buf: Uint8Array): boolean {
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return true
  if (buf.length >= 4 && buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd)
    return true
  return false
}

function hopByHopHeaders(): Set<string> {
  return new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailers',
    'transfer-encoding',
    'upgrade',
    'host',
    'content-length',
  ])
}

/**
 * 启动仅绑定 127.0.0.1 的会话改写服务。
 * 对话接口：剥离 Image block → 转文字 → 转发上游；其它路径原样透传。
 * 上游允许本机地址（cc-switch 聚合模式等本地代理）；唯一的环路风险是
 * 「上游 = 代理自身端口」，绑定后精确拦截。
 */
export async function startSessionProxy(opts: SessionProxyOptions): Promise<SessionProxy> {
  const upstream = opts.upstreamBaseUrl.replace(/\/+$/, '')
  let upstreamUrl: URL
  try {
    upstreamUrl = new URL(upstream)
    if (!/^https?:\/\//i.test(upstream)) throw new Error('bad scheme')
  } catch {
    throw new Error(`无效上游: ${opts.upstreamBaseUrl}`)
  }

  const cache: DescCache = new Map()
  const maxBody = Math.max(opts.config.vision.maxImageBytes * 4, 32 * 1024 * 1024)

  const server: Server = createServer(async (req, res) => {
    try {
      await handleRequest(req, res, {
        config: opts.config,
        upstream,
        cache,
        maxBody,
      })
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: (e as Error).message } }))
      } else {
        res.destroy()
      }
    }
  })

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('无法绑定本地端口'))
        return
      }
      resolve(addr.port)
    })
  })

  // 自环检查：上游若指向本代理自身（本机 + 同端口），转发会无限循环。
  // 其它本机代理（cc-switch 聚合等）是合法上游，不在此拦截。
  const upstreamPort = upstreamUrl.port ? Number(upstreamUrl.port) : upstreamUrl.protocol === 'https:' ? 443 : 80
  if (isLoopbackHost(upstreamUrl.hostname) && upstreamPort === port) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    throw new Error(
      `上游 ${upstream} 指向代理自身端口（${port}），会造成改写环路；请检查 ANTHROPIC_BASE_URL 是否为旧代理残留`,
    )
  }

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      }),
  }
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: {
    config: Config
    upstream: string
    cache: DescCache
    maxBody: number
  },
): Promise<void> {
  const method = req.method ?? 'GET'
  const url = req.url ?? '/'
  const pathname = url.split('?')[0] ?? '/'

  if (method === 'GET' && (pathname === '/healthz' || pathname === '/')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, service: 'vision-relay-session' }))
    return
  }

  let bodyBuf: Buffer = Buffer.alloc(0)
  if (method !== 'GET' && method !== 'HEAD') {
    bodyBuf = await readBody(req, ctx.maxBody)
  }

  let forwardBody: Buffer | undefined = bodyBuf.length ? bodyBuf : undefined
  let stripRequestEncoding = false
  const chatKind = method === 'POST' ? chatPathKind(pathname) : null
  if (chatKind && bodyBuf.length) {
    // 请求体可能压缩（Codex 默认 zstd）：先解压再解析；解压失败/不支持直接拒，避免图片漏过不做改写
    const rawEncoding = req.headers['content-encoding']
    const encodingHeader = Array.isArray(rawEncoding) ? rawEncoding.join(',') : rawEncoding
    let parseBuf = bodyBuf
    if (encodingHeader && encodingHeader.trim() && encodingHeader.trim().toLowerCase() !== 'identity') {
      try {
        parseBuf = decompressRequestBody(bodyBuf, encodingHeader)
      } catch (e) {
        res.writeHead(415, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: (e as Error).message } }))
        return
      }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(parseBuf.toString('utf8')) as unknown
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: '对话接口请求体必须是合法 JSON' } }))
      return
    }

    // 诊断：记录请求中的 content block 类型
    if (process.env.VISION_RELAY_DEBUG) {
      try {
        const obj = parsed as Record<string, unknown>
        const msgs = Array.isArray(obj.messages) ? obj.messages : []
        const blockTypes: string[] = []
        for (const msg of msgs) {
          if (msg && typeof msg === 'object') {
            const content = (msg as Record<string, unknown>).content
            if (Array.isArray(content)) {
              for (const block of content) {
                if (block && typeof block === 'object') {
                  const b = block as Record<string, unknown>
                  blockTypes.push((b.type as string) || 'unknown')
                  if (b.type === 'image' || b.type === 'image_url' || b.type === 'input_image') {
                    process.stderr.write(
                      `[vision-relay DEBUG] 发现图片 block: type=${b.type}, keys=${JSON.stringify(Object.keys(b))}\n`,
                    )
                  }
                }
              }
            }
          }
        }
        process.stderr.write(`[vision-relay DEBUG] ${pathname} content block types: ${JSON.stringify(blockTypes)}\n`)
      } catch {}
    }

    const result =
      chatKind === 'openai-responses'
        ? await rewriteResponsesBody(ctx.config, parsed, ctx.cache)
        : chatKind === 'openai-chat'
          ? await rewriteOpenAIChatBody(ctx.config, parsed, ctx.cache)
          : await rewriteRequestBody(ctx.config, parsed, ctx.cache)
    if (result.rewritten > 0) {
      forwardBody = Buffer.from(JSON.stringify(result.body), 'utf8')
      stripRequestEncoding = true
    }
  }

  const target = joinUpstream(ctx.upstream, url)
  const headers: Record<string, string> = {}
  const skip = hopByHopHeaders()
  for (const [k, v] of Object.entries(req.headers)) {
    if (v == null || skip.has(k.toLowerCase())) continue
    headers[k] = Array.isArray(v) ? v.join(', ') : v
  }
  if (stripRequestEncoding) delete headers['content-encoding']
  // 不透传客户端 Accept-Encoding（可能含 zstd）：fetch 会透明解压响应体却保留
  // content-encoding 头，原样回传会让客户端二次解压报错。固定声明 fetch 在
  // 所有受支持 Node 版本都能解压的编码，响应统一按魔数判定后回传。
  headers['accept-encoding'] = 'gzip, deflate, br'
  if (forwardBody) headers['content-length'] = String(forwardBody.length)

  const upstreamRes = await fetch(target, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : forwardBody,
    redirect: 'manual',
  })

  const outHeaders: Record<string, string | string[]> = {}
  upstreamRes.headers.forEach((value, key) => {
    if (skip.has(key.toLowerCase())) return
    outHeaders[key] = value
  })
  // fetch 已透明解压响应体，content-encoding 与实际 body 不再匹配，先剥离；
  // 若首块带压缩魔数（fetch 未解压的罕见编码），再把原头加回透传。
  delete outHeaders['content-encoding']

  if (!upstreamRes.body) {
    res.writeHead(upstreamRes.status, outHeaders)
    res.end()
    return
  }
  const reader = upstreamRes.body.getReader()
  try {
    const first = await reader.read()
    const firstChunk = first.done ? undefined : Buffer.from(first.value)
    const coding = upstreamRes.headers.get('content-encoding')
    if (coding && firstChunk && hasCompressedMagic(firstChunk)) {
      outHeaders['content-encoding'] = coding
    }
    res.writeHead(upstreamRes.status, outHeaders)
    if (firstChunk) {
      if (!res.write(firstChunk)) {
        await new Promise<void>((r) => res.once('drain', r))
      }
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!res.write(Buffer.from(value))) {
        await new Promise<void>((r) => res.once('drain', r))
      }
    }
    res.end()
  } catch {
    res.destroy()
  }
}
