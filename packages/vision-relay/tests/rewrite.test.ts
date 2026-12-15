import { describe, expect, it } from 'vitest'
import { defaultConfig } from '../src/config.js'
import {
  assertPublicHttpUrl,
  estimateBase64Bytes,
  imageFromBlock,
  isChatPath,
  isImageLikeBlock,
  rewriteOpenAIChatBody,
  rewriteRequestBody,
  rewriteResponsesBody,
} from '../src/rewrite.js'
import { TINY_PNG_BASE64 } from '../src/images.js'

describe('rewrite helpers', () => {
  it('isChatPath 识别对话路径', () => {
    expect(isChatPath('/v1/messages')).toBe(true)
    expect(isChatPath('/api/coding/v1/messages')).toBe(true)
    expect(isChatPath('/v1/chat/completions')).toBe(true)
    expect(isChatPath('/v1/responses')).toBe(true)
    expect(isChatPath('/responses')).toBe(true)
    expect(isChatPath('/healthz')).toBe(false)
  })

  it('assertPublicHttpUrl 拒绝私网与非 http', () => {
    expect(() => assertPublicHttpUrl('http://127.0.0.1/x.png')).toThrow(/私网|本机/)
    expect(() => assertPublicHttpUrl('http://192.168.1.1/x.png')).toThrow(/私网|本机/)
    expect(() => assertPublicHttpUrl('http://[::1]/x.png')).toThrow(/私网|本机/)
    expect(() => assertPublicHttpUrl('http://[::ffff:127.0.0.1]/x.png')).toThrow(/私网|本机/)
    expect(() => assertPublicHttpUrl('file:///tmp/a.png')).toThrow(/协议/)
    expect(assertPublicHttpUrl('https://example.com/a.png').hostname).toBe('example.com')
  })

  it('超大 base64 估大小并拒绝解码进 imageFromBlock', () => {
    const huge = 'A'.repeat(100)
    expect(estimateBase64Bytes(huge)).toBeGreaterThan(0)
    const block = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(1000) },
    }
    expect(imageFromBlock(block, 10)).toBeNull()
    expect(isImageLikeBlock(block)).toBe(true)
  })
})

describe('rewriteRequestBody', () => {
  it('将 Anthropic image block 替换为文字且不放行原图', async () => {
    const cfg = defaultConfig()
    cfg.vision.apiKey = 'test-key'
    // 不真正打 API：用无效 key 会走失败占位
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 50

    const body = {
      model: 'x',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: TINY_PNG_BASE64 },
            },
            { type: 'text', text: '这是什么' },
          ],
        },
      ],
    }

    const { body: out, rewritten } = await rewriteRequestBody(cfg, body, new Map())
    expect(rewritten).toBeGreaterThanOrEqual(1)
    const content = (out as { messages: { content: unknown[] }[] }).messages[0]!.content
    // 图片块被剥离，用户消息不再包含 image 块
    expect(content.some((b) => (b as { type?: string }).type === 'image')).toBe(false)
    // 用户消息中不再注入文本块（避免 UI 回显）
    expect(content.some((b) => (b as { type?: string }).type === 'text' && String((b as { text?: string }).text).startsWith('[vision-relay]'))).toBe(false)
    // 图片描述注入到 system 字段
    const system = (out as { system?: unknown }).system
    expect(typeof system).toBe('string')
    expect(String(system)).toContain('[vision-relay]')
    expect(String(system)).toContain('图片 1')
  })

  it('无法解析的 image 块也替换为占位', async () => {
    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    const body = {
      messages: [
        {
          role: 'user',
          content: [{ type: 'image', source: { type: 'unknown' } }],
        },
      ],
    }
    const { body: out } = await rewriteRequestBody(cfg, body, new Map())
    const content = (out as { messages: { content: unknown[] }[] }).messages[0]!.content
    // 无法解析的图片块被剥离，用户消息为空数组
    expect(content).toHaveLength(0)
    // 占位描述注入到 system 字段
    const system = (out as { system?: unknown }).system
    expect(typeof system).toBe('string')
    expect(String(system)).toContain('[vision-relay]')
  })
})

describe('input_image / Responses API（Codex）', () => {
  it('isImageLikeBlock 识别 input_image；imageFromBlock 解析 data URI', () => {
    const block = { type: 'input_image', image_url: `data:image/png;base64,${TINY_PNG_BASE64}`, detail: 'auto' }
    expect(isImageLikeBlock(block)).toBe(true)
    const img = imageFromBlock(block, 1024 * 1024)
    expect(img).not.toBeNull()
    expect(img?.source).toBe('data-uri')
    expect(img?.data.length).toBeGreaterThan(0)
  })

  it('rewriteResponsesBody 剥离 input_image 并注入 instructions', async () => {
    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 50

    const body = {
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
    const { body: out, rewritten } = await rewriteResponsesBody(cfg, body, new Map())
    expect(rewritten).toBeGreaterThanOrEqual(1)
    const serialized = JSON.stringify(out)
    // 原始图片数据绝不能漏给编码模型
    expect(serialized).not.toContain(TINY_PNG_BASE64)
    expect(serialized).not.toContain('input_image')
    const content = (out as { input: { content: Array<{ type: string }> }[] }).input[0]!.content
    expect(content).toHaveLength(3)
    const instructions = (out as { instructions?: unknown }).instructions
    expect(typeof instructions).toBe('string')
    expect(String(instructions)).toContain('[vision-relay]')
    expect(String(instructions)).toContain('图片 1')
  })

  it('rewriteResponsesBody 追加到已有 instructions，无图请求不变', async () => {
    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 50

    const withImage = {
      instructions: 'BASE-SYS',
      input: [
        { type: 'input_image', image_url: `data:image/png;base64,${TINY_PNG_BASE64}` },
      ],
    }
    const { body: out } = await rewriteResponsesBody(cfg, withImage, new Map())
    expect(String((out as { instructions?: unknown }).instructions)).toContain('BASE-SYS')
    expect(String((out as { instructions?: unknown }).instructions)).toContain('[vision-relay]')
    expect((out as { input: unknown[] }).input).toHaveLength(0)

    const noImage = { input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] }
    const r2 = await rewriteResponsesBody(cfg, noImage, new Map())
    expect(r2.rewritten).toBe(0)
    expect(r2.body).toBe(noImage)
  })
})

describe('rewriteOpenAIChatBody（OpenAI chat completions）', () => {
  it('剥离 image_url 并把描述并入首条 system 消息', async () => {
    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 50

    const body = {
      model: 'm',
      messages: [
        { role: 'system', content: 'SYS' },
        {
          role: 'user',
          content: [
            { type: 'text', text: '看图' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${TINY_PNG_BASE64}` } },
          ],
        },
      ],
    }
    const { body: out, rewritten } = await rewriteOpenAIChatBody(cfg, body, new Map())
    expect(rewritten).toBeGreaterThanOrEqual(1)
    const messages = (out as { messages: Array<{ role: string; content: unknown }> }).messages
    expect(JSON.stringify(out)).not.toContain(TINY_PNG_BASE64)
    expect(messages[0]!.role).toBe('system')
    expect(String(messages[0]!.content)).toContain('SYS')
    expect(String(messages[0]!.content)).toContain('[vision-relay]')
    expect(messages).toHaveLength(2)
  })

  it('没有 system 消息时在头部插入', async () => {
    const cfg = defaultConfig()
    cfg.vision.apiKey = 'k'
    cfg.vision.baseUrl = 'http://127.0.0.1:9'
    cfg.vision.timeoutMs = 50

    const body = {
      messages: [
        {
          role: 'user',
          content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${TINY_PNG_BASE64}` } }],
        },
      ],
    }
    const { body: out } = await rewriteOpenAIChatBody(cfg, body, new Map())
    const messages = (out as { messages: Array<{ role: string; content: unknown }> }).messages
    expect(messages[0]!.role).toBe('system')
    expect(String(messages[0]!.content)).toContain('[vision-relay]')
    expect(messages).toHaveLength(2)
  })
})
