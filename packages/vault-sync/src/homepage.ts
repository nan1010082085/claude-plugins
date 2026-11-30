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

function links(project: string, entries: readonly Entry[], eol: string): string {
  return entries.map(entry => {
    const relativePath = 'projects/' + project + '/' + entry + (entry === 'docs' ? '/' : '')
    const href = '/' + relativePath.split('/').map(encodeURIComponent).join('/').replace(/[()]/g, char => char === '(' ? '%28' : '%29')
    return '- [' + (entry === 'docs' ? '项目文档' : entry) + '](' + href + ')' + eol
  }).join('')
}

export function newHomepage(project: string, title: string, entries: readonly Entry[]): Buffer {
  const heading = title.replace(/[\r\n\x00-\x1f\x7f]/g, ' ').replace(/[\\<>&#*_\x60\[\]]/g, '\\$&').trim() || project
  return Buffer.from('# ' + heading + '\n\n## 文档\n\n' + START + '\n' + links(project, entries, '\n') + END + '\n')
}

export function updateHomepage(original: Buffer, project: string, entries: readonly Entry[]): Buffer | undefined {
  // Latin-1 gives reversible byte offsets, including for non-UTF-8 user content.
  const text = original.toString('latin1')
  const starts = [...text.matchAll(/<!-- vault-sync:start -->/g)]
  const ends = [...text.matchAll(/<!-- vault-sync:end -->/g)]
  if (starts.length === 0 && ends.length === 0) return undefined
  const start = starts[0]?.index
  const end = ends[0]?.index
  const eol = start === undefined ? undefined : /^(\r?\n)/.exec(text.slice(start + START.length))?.[1]
  const lineStart = (index: number) => index === 0 || text[index - 1] === '\n' || (index === 3 && text.startsWith('\xEF\xBB\xBF'))
  if (starts.length !== 1 || ends.length !== 1 || start === undefined || end === undefined || !eol ||
      start >= end || !lineStart(start) || !lineStart(end) || !/^(?:\r?\n|$)/.test(text.slice(end + END.length))) {
    throw new InputError('托管标记须各出现一次、独占一行并按 start、end 排列')
  }
  return Buffer.concat([
    original.subarray(0, start + START.length + eol.length),
    Buffer.from(links(project, entries, eol)),
    original.subarray(end),
  ])
}
