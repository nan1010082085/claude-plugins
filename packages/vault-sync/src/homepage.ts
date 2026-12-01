import { InputError } from './config.js'

export const START = '<!-- vault-sync:start -->'
export const END = '<!-- vault-sync:end -->'
export const ENTRIES = ['docs', 'README.md', 'CLAUDE.md', 'AGENTS.md'] as const
export type Entry = typeof ENTRIES[number]

export function readmeTitle(text: string): string | undefined {
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/, 5)) {
    const title = /^ {0,3}#[\t ]+(.+?)\s*$/.exec(line ?? '')?.[1]?.replace(/[\t ]+#+$/, '').trim()
    if (title) return title
  }
}

function href(project: string, entry: Entry): string {
  const relativePath = 'projects/' + project + '/' + entry + (entry === 'docs' ? '/' : '')
  return '/' + relativePath.split('/').map(encodeURIComponent).join('/').replace(/[()]/g, char => char === '(' ? '%28' : '%29')
}

function label(entry: Entry): string {
  return entry === 'docs' ? '项目文档' : entry
}

function links(project: string, entries: readonly Entry[], eol: string): string {
  return entries.map(entry => '- [' + label(entry) + '](' + href(project, entry) + ')' + eol).join('')
}

/** 废弃条目：删除线呈现，只标记不删除，行数即可直接统计 */
function deprecatedLinks(project: string, entries: readonly Entry[], eol: string): string {
  return entries.map(entry => '- ~~[' + label(entry) + '](' + href(project, entry) + ')~~' + eol).join('')
}

/** 托管段内容：有效链接 + （可选）废弃清单 */
function segment(project: string, entries: readonly Entry[], deprecated: readonly Entry[], eol: string): string {
  const active = links(project, entries, eol)
  if (!deprecated.length) return active
  return active + '废弃（' + deprecated.length + '）：' + eol + deprecatedLinks(project, deprecated, eol)
}

export function newHomepage(project: string, title: string, entries: readonly Entry[], deprecated: readonly Entry[] = []): Buffer {
  const escapeMd = (text: string) => text.replace(/[\r\n\x00-\x1f\x7f]/g, ' ').replace(/[\\<>&#*_\x60\[\]]/g, '\\$&').trim()
  const heading = escapeMd(title) || escapeMd(project) || project
  return Buffer.from('# ' + heading + '\n\n## 文档\n\n' + START + '\n' + segment(project, entries, deprecated, '\n') + END + '\n')
}

/** 围栏代码块（``` / ~~~）范围；围栏内的标记只是示例文本，不算托管标记 */
function fencedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let open: { at: number; char: string; len: number } | undefined
  let pos = 0
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos)
    const lineStop = nl === -1 ? text.length : nl + 1
    const line = text.slice(pos, nl === -1 ? text.length : nl).replace(/\r$/, '')
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (m) {
      const marker = m[1] ?? ''
      const info = m[2] ?? ''
      if (!open) {
        if (!(marker.charAt(0) === '`' && info.includes('`'))) open = { at: pos, char: marker.charAt(0), len: marker.length }
      } else if (marker.charAt(0) === open.char && marker.length >= open.len && /^[\t ]*$/.test(info)) {
        ranges.push([open.at, lineStop])
        open = undefined
      }
    }
    pos = lineStop
  }
  if (open) ranges.push([open.at, text.length])
  return ranges
}

export function updateHomepage(original: Buffer, project: string, entries: readonly Entry[], deprecated: readonly Entry[] = []): Buffer | undefined {
  // Latin-1 gives reversible byte offsets, including for non-UTF-8 user content.
  const text = original.toString('latin1')
  const fenced = fencedRanges(text)
  const outsideFence = (index: number) => !fenced.some(([s, e]) => index >= s && index < e)
  const starts = [...text.matchAll(/<!-- vault-sync:start -->/g)].filter(m => outsideFence(m.index!))
  const ends = [...text.matchAll(/<!-- vault-sync:end -->/g)].filter(m => outsideFence(m.index!))
  if (starts.length === 0 && ends.length === 0) return undefined
  const start = starts[0]?.index
  const end = ends[0]?.index
  const tail = start === undefined ? undefined : /^([\t ]*(\r\n|\n|\r))/.exec(text.slice(start + START.length))
  const eol = tail?.[2]
  const lineStart = (index: number) => index === 0 || text[index - 1] === '\n' || text[index - 1] === '\r' || (index === 3 && text.startsWith('\xEF\xBB\xBF'))
  if (starts.length !== 1 || ends.length !== 1 || start === undefined || end === undefined || !eol || !tail ||
      start >= end || !lineStart(start) || !lineStart(end) || !/^(?:[\t ]*(?:\r\n|\n|\r)|[\t ]*$)/.test(text.slice(end + END.length))) {
    throw new InputError('托管标记须各出现一次、独占一行并按 start、end 排列')
  }
  return Buffer.concat([
    original.subarray(0, start + START.length + tail[0].length),
    Buffer.from(segment(project, entries, deprecated, eol)),
    original.subarray(end),
  ])
}
