import { createServer } from 'node:http'
import { gzipSync, zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultConfig } from '../src/config.js'
import { TINY_PNG_BASE64 } from '../src/images.js'
import { startSessionProxy } from '../src/session-proxy.js'

describe('session-proxy', () => {
  const servers: Array<{ close: () => Promise<void> }> = []

  afterEach(async () => {
    while (servers.length) {
      const s = servers.pop()
      await s?.close()
    }
  })

  it('healthz + 改写 messages 后转发上游', async () => {
    let receivedBody = ''
    const upstream = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        receivedBody = Buffer.concat(chunks).toString('utf8')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }))
      })
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    const upPort = (upstream.address() as { port: number }).port
    servers.push({
      close: () =>
        new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve()))),
    })

    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 30

    const proxy = await startSessionProxy({
      config: cfg,
      upstreamBaseUrl: `http://127.0.0.1:${upPort}`,
    })
    servers.push(proxy)

    const hz = await fetch(`${proxy.baseUrl}/healthz`)
    expect(hz.ok).toBe(true)

    const res = await fetch(`${proxy.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({
        model: 'm',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: TINY_PNG_BASE64 },
              },
              { type: 'text', text: 'hi' },
            ],
          },
        ],
      }),
    })
    expect(res.status).toBe(200)
    const parsed = JSON.parse(receivedBody) as {
      messages: { content: { type: string }[] }[]
    }
    expect(parsed.messages[0]!.content.some((b) => b.type === 'image')).toBe(false)
    expect(parsed.messages[0]!.content.some((b) => b.type === 'text')).toBe(true)
  })

  /** 起一个固定返回压缩体的上游 + 会话代理，返回代理地址与上游收到的 accept-encoding */
  async function startWithCompressedUpstream(
    respond: (acceptEncoding: string) => { headers: Record<string, string>; body: Buffer },
  ): Promise<{ baseUrl: string; receivedAe: () => string | undefined }> {
    let receivedAe: string | undefined
    const upstream = createServer((req, res) => {
      receivedAe = req.headers['accept-encoding']
      const { headers, body } = respond(receivedAe ?? '')
      res.writeHead(200, { 'content-type': 'application/json', ...headers })
      res.end(body)
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    const upPort = (upstream.address() as { port: number }).port
    servers.push({
      close: () =>
        new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve()))),
    })

    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 30

    const proxy = await startSessionProxy({
      config: cfg,
      upstreamBaseUrl: `http://127.0.0.1:${upPort}`,
    })
    servers.push(proxy)
    return { baseUrl: proxy.baseUrl, receivedAe: () => receivedAe }
  }

  const compressedPayload = JSON.stringify({ ok: true, echo: 'hello'.repeat(64) })

  /** 核心不变量：content-encoding 声明必须与 body 实际编码一致（客户端二次解压不能崩） */
  async function expectHeaderBodyConsistent(res: Response): Promise<void> {
    const buf = Buffer.from(await res.arrayBuffer())
    const coding = res.headers.get('content-encoding')
    if (!coding) {
      expect(JSON.parse(buf.toString('utf8'))).toEqual(JSON.parse(compressedPayload))
      return
    }
    // 声明压缩：body 必须真的还是压缩流（gzip 1f8b / zstd 28b52ffd 魔数）
    const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
    const isZstd = buf.length >= 4 && buf.readUInt32BE(0) === 0x28b52ffd
    expect(isGzip || isZstd).toBe(true)
  }

  it('上游返回 gzip 压缩体：客户端不再二次解压（content-encoding 与 body 一致）', async () => {
    const { baseUrl } = await startWithCompressedUpstream(() => ({
      headers: { 'content-encoding': 'gzip' },
      body: gzipSync(compressedPayload),
    }))

    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept-encoding': 'gzip, deflate, zstd',
      },
      body: JSON.stringify({
        model: 'm',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      }),
    })
    expect(res.status).toBe(200)
    await expectHeaderBodyConsistent(res)
  })

  it('上游返回 zstd 压缩体：客户端不再二次解压（ZstdDecompressionError 回归）', async () => {
    const { baseUrl } = await startWithCompressedUpstream(() => ({
      headers: { 'content-encoding': 'zstd' },
      body: zstdCompressSync(compressedPayload),
    }))

    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept-encoding': 'gzip, deflate, zstd',
      },
      body: JSON.stringify({
        model: 'm',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      }),
    })
    expect(res.status).toBe(200)
    await expectHeaderBodyConsistent(res)
  })

  it('转发上游的 accept-encoding 不得泄漏 zstd（客户端声明不会原样透传）', async () => {
    const { baseUrl, receivedAe } = await startWithCompressedUpstream(() => ({
      headers: {},
      body: Buffer.from(compressedPayload),
    }))

    await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept-encoding': 'gzip, deflate, zstd',
      },
      body: JSON.stringify({
        model: 'm',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      }),
    })
    const ae = receivedAe() ?? ''
    expect(ae).not.toContain('zstd')
    expect(ae).not.toContain('zst') // 防手滑大小写/别名
  })

  it('接受本机上游（cc-switch 聚合等本地代理），不再一刀切拒绝', async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    const upPort = (upstream.address() as { port: number }).port
    servers.push({
      close: () =>
        new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve()))),
    })

    const proxy = await startSessionProxy({
      config: defaultConfig(),
      upstreamBaseUrl: `http://127.0.0.1:${upPort}`,
    })
    servers.push(proxy)

    const res = await fetch(`${proxy.baseUrl}/healthz`)
    expect(res.ok).toBe(true)
  })

  it('IPv4-mapped 本机上游同样接受', async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    const upPort = (upstream.address() as { port: number }).port
    servers.push({
      close: () =>
        new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve()))),
    })

    const proxy = await startSessionProxy({
      config: defaultConfig(),
      upstreamBaseUrl: `http://[::ffff:127.0.0.1]:${upPort}`,
    })
    servers.push(proxy)

    const res = await fetch(`${proxy.baseUrl}/healthz`)
    expect(res.ok).toBe(true)
  })

  it('拒绝自环上游（上游 = 代理自身端口，真正会造成改写环路）', async () => {
    // 先临时占用再释放，拿到一个可复用的空闲端口
    const tmp = createServer()
    await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', () => r()))
    const port = (tmp.address() as { port: number }).port
    await new Promise((r) => tmp.close(r))

    await expect(
      startSessionProxy({
        config: defaultConfig(),
        upstreamBaseUrl: `http://127.0.0.1:${port}`,
        port,
      }),
    ).rejects.toThrow(/环路/)
  })

  it('Codex /responses zstd 请求体：解压改写 input_image → instructions，剥离 content-encoding 转发', async () => {
    let receivedBody = ''
    let receivedEncoding: string | undefined
    let receivedPath = ''
    const upstream = createServer((req, res) => {
      receivedPath = req.url ?? ''
      receivedEncoding = req.headers['content-encoding'] as string | undefined
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        receivedBody = Buffer.concat(chunks).toString('utf8')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    const upPort = (upstream.address() as { port: number }).port
    servers.push({
      close: () =>
        new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve()))),
    })

    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 30

    // 上游 base 自带 /v1；包装后的 Codex provider base_url 是代理根 → 请求路径 /responses
    const proxy = await startSessionProxy({
      config: cfg,
      upstreamBaseUrl: `http://127.0.0.1:${upPort}/v1`,
    })
    servers.push(proxy)

    const payload = {
      model: 'deepseek-flash',
      stream: true,
      input: [
        {
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: '<image name=[Image #1] path="red.png">' },
            {
              type: 'input_image',
              image_url: `data:image/png;base64,${TINY_PNG_BASE64}`,
              detail: 'auto',
            },
            { type: 'input_text', text: '</image>' },
            { type: 'input_text', text: '这是什么' },
          ],
        },
      ],
    }
    const res = await fetch(`${proxy.baseUrl}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-encoding': 'zstd' },
      body: zstdCompressSync(Buffer.from(JSON.stringify(payload))),
    })
    expect(res.status).toBe(200)
    expect(receivedPath).toBe('/v1/responses')
    expect(receivedEncoding).toBeUndefined()
    expect(receivedBody).not.toContain(TINY_PNG_BASE64)
    expect(receivedBody).not.toContain('input_image')
    const parsed = JSON.parse(receivedBody) as {
      instructions?: string
      input: Array<{ content: unknown[] }>
    }
    expect(parsed.instructions).toContain('[vision-relay]')
    expect(parsed.input[0]!.content).toHaveLength(3)
  })

  it('请求路径 /v1/responses 与上游 base 的 /v1 前缀不重复拼接', async () => {
    let receivedPath = ''
    let receivedBody = ''
    const upstream = createServer((req, res) => {
      receivedPath = req.url ?? ''
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        receivedBody = Buffer.concat(chunks).toString('utf8')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"ok":true}')
      })
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    const upPort = (upstream.address() as { port: number }).port
    servers.push({
      close: () =>
        new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve()))),
    })

    const proxy = await startSessionProxy({
      config: defaultConfig(),
      upstreamBaseUrl: `http://127.0.0.1:${upPort}/v1`,
    })
    servers.push(proxy)

    const noImage = { model: 'm', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] }
    const res = await fetch(`${proxy.baseUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(noImage),
    })
    expect(res.status).toBe(200)
    expect(receivedPath).toBe('/v1/responses')
    expect(JSON.parse(receivedBody)).toEqual(noImage)
  })
})
