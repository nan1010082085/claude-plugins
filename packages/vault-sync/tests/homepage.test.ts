import { describe, expect, it } from 'vitest'
import { END, START, newHomepage, readmeTitle, updateHomepage } from '../src/homepage.js'
import { InputError } from '../src/config.js'

describe('readmeTitle', () => {
  it('取前五行内的一级标题', () => {
    expect(readmeTitle('# 标题\n内容')).toBe('标题')
    expect(readmeTitle('前言\n\n# 标题\n\n# 另一个')).toBe('标题')
    expect(readmeTitle('#\t标题')).toBe('标题')
  })

  it('处理 BOM 与 CRLF', () => {
    expect(readmeTitle('﻿# 标题\r\n内容')).toBe('标题')
    expect(readmeTitle('a\r\n# 标题')).toBe('标题')
  })

  it('第六行起的标题不算', () => {
    expect(readmeTitle('1\n2\n3\n4\n5\n# 标题')).toBeUndefined()
  })

  it('二级标题不算', () => {
    expect(readmeTitle('## 副标题')).toBeUndefined()
  })

  it('剥离尾部井号', () => {
    expect(readmeTitle('# 标题 ###')).toBe('标题')
  })

  it('无标题返回 undefined', () => {
    expect(readmeTitle('没有标题')).toBeUndefined()
  })
})

describe('newHomepage', () => {
  it('生成托管段与转义标题', () => {
    const buf = newHomepage('proj', 'A*B', ['README.md'])
    const text = buf.toString('utf8')
    expect(text.match(/<!-- vault-sync:start -->/g)).toHaveLength(1)
    expect(text.match(/<!-- vault-sync:end -->/g)).toHaveLength(1)
    expect(text).toContain('# A\\*B')
    expect(text).toContain('- [README.md](/projects/proj/README.md)')
    expect(text.indexOf(START)).toBeLessThan(text.indexOf(END))
  })

  it('空标题回退项目名，docs 链接带尾斜杠与中文标签', () => {
    const text = newHomepage('proj', '', ['docs']).toString('utf8')
    expect(text).toContain('# proj')
    expect(text).toContain('- [项目文档](/projects/proj/docs/)')
  })
})

describe('updateHomepage', () => {
  const build = (segment: string, eol = '\r\n') =>
    Buffer.concat([
      Buffer.from('# 手工' + eol + eol + '前言'),
      Buffer.from([0x80]),
      Buffer.from(eol + START + eol + segment + END + eol + '尾部'),
    ])

  it('仅替换标记间内容，段外字节逐字节不变', () => {
    const original = build('- [旧](旧)\r\n')
    const start = original.indexOf(START)
    const end = original.indexOf(END)
    const next = updateHomepage(original, 'proj', ['README.md'])
    expect(next).toBeInstanceOf(Buffer)
    const out = next as Buffer
    // 标记（含其后换行）之前的字节完全一致，包括 0x80 非 UTF-8 字节
    expect(out.subarray(0, start + START.length + 2)).toEqual(original.subarray(0, start + START.length + 2))
    // end 标记起的字节完全一致
    expect(out.subarray(out.indexOf(END))).toEqual(original.subarray(end))
    expect(out.toString('latin1')).toContain('- [README.md](/projects/proj/README.md)')
    expect(out.toString('latin1')).not.toContain('[旧]')
  })

  it('段内按传入 entries 重生成，保持 CRLF', () => {
    const original = build('')
    const out = updateHomepage(original, 'proj', ['docs', 'AGENTS.md'])?.toString('utf8') ?? ''
    expect(out).toContain('- [项目文档](/projects/proj/docs/)\r\n- [AGENTS.md](/projects/proj/AGENTS.md)\r\n')
    expect(out).not.toContain('README')
  })

  it('废弃清单进托管段：废弃（N）标题 + 删除线行，行数可统计', () => {
    const original = build('')
    const out = updateHomepage(original, 'proj', ['README.md'], ['AGENTS.md', 'CLAUDE.md'])?.toString('utf8') ?? ''
    expect(out).toContain('- [README.md](/projects/proj/README.md)')
    expect(out).toContain('废弃（2）：')
    expect(out).toContain('- ~~[AGENTS.md](/projects/proj/AGENTS.md)~~')
    expect(out).toContain('- ~~[CLAUDE.md](/projects/proj/CLAUDE.md)~~')
    expect(out.match(/~~/g)).toHaveLength(4)
  })

  it('无废弃清单时托管段只有链接', () => {
    const out = updateHomepage(build(''), 'proj', ['README.md'])?.toString('utf8') ?? ''
    expect(out).not.toContain('废弃')
  })

  it('无标记返回 undefined', () => {
    expect(updateHomepage(Buffer.from('# 手工主页\n内容'), 'proj', [])).toBeUndefined()
  })

  it('标记重复抛 InputError', () => {
    const text = START + '\n' + END + '\n' + START + '\n' + END + '\n'
    expect(() => updateHomepage(Buffer.from(text), 'proj', [])).toThrow(InputError)
  })

  it('残缺标记（只有一个）抛 InputError', () => {
    expect(() => updateHomepage(Buffer.from(START + '\nx\n'), 'proj', [])).toThrow(InputError)
    expect(() => updateHomepage(Buffer.from('\nx\n' + END + '\n'), 'proj', [])).toThrow(InputError)
  })

  it('标记不独占一行抛 InputError', () => {
    expect(() => updateHomepage(Buffer.from('x' + START + '\n' + END + '\n'), 'proj', [])).toThrow(InputError)
    expect(() => updateHomepage(Buffer.from(START + '\n' + END + 'x\n'), 'proj', [])).toThrow(InputError)
    expect(() => updateHomepage(Buffer.from('  ' + START + '\n' + END + '\n'), 'proj', [])).toThrow(InputError)
  })

  it('start 在 end 之后抛 InputError', () => {
    const text = END + '\n\n' + START + '\n'
    expect(() => updateHomepage(Buffer.from(text), 'proj', [])).toThrow(InputError)
  })

  it('标记行尾随空白容忍，空白与换行原样保留', () => {
    const original = Buffer.from(START + '  \r\n- [旧](旧)\r\n' + END + '\t\r\n尾部')
    const out = updateHomepage(original, 'proj', ['README.md'])
    expect(out).toBeInstanceOf(Buffer)
    const text = (out as Buffer).toString('utf8')
    expect(text).toContain(START + '  \r\n')
    expect(text).toContain('- [README.md](/projects/proj/README.md)')
    expect(text).toContain(END + '\t\r\n尾部')
    expect(text).not.toContain('[旧]')
  })

  it('围栏代码块内的标记不算托管标记', () => {
    const original = Buffer.from('```md\n' + START + '\n- [示例](keep)\n' + END + '\n```\n正文\n')
    expect(updateHomepage(original, 'proj', ['README.md'])).toBeUndefined()
  })

  it('围栏外真标记生效，围栏内示例不被改写', () => {
    const original = Buffer.from('```md\n' + START + '\n- [示例](keep)\n' + END + '\n```\n' + START + '\n- [旧](旧)\n' + END + '\n')
    const out = updateHomepage(original, 'proj', ['README.md'])?.toString('utf8') ?? ''
    expect(out).toContain('- [示例](keep)')
    expect(out).toContain('- [README.md](/projects/proj/README.md)')
    expect(out).not.toContain('[旧]')
  })
})

describe('遗留 nit 修复', () => {
  it('CR-only（经典 Mac）行尾的标记段可维护，不再误判冲突', () => {
    const original = Buffer.from('# t\r' + START + '\r- [旧](旧)\r' + END + '\rtail')
    const out = updateHomepage(original, 'proj', ['README.md'])
    expect(out).toBeInstanceOf(Buffer)
    const text = (out as Buffer).toString('utf8')
    expect(text).toContain('- [README.md](/projects/proj/README.md)')
    expect(text).not.toContain('[旧]')
    expect(text.endsWith('rtail') || text.endsWith('\rtail')).toBe(true)
  })

  it('newHomepage 空标题回退项目名也做 Markdown 转义', () => {
    const text = newHomepage('a*b', '', []).toString('utf8')
    expect(text).toContain('# a\\*b')
  })
})
