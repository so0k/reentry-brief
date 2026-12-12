import { expect, test } from 'claude-code/testing'
import { CODE_NOTICE, PART_MAX, TABLE_NOTICE, readingBriefing, speechParts } from './player'
import type { Briefing } from '../types'

const words = (parts: readonly string[]): string[] => parts.join(' ').split(/\s+/).filter(w => w !== '')

test('speechParts: short paragraphs merge into one part; blank lines separate paragraphs', () => {
  expect(speechParts('First.\n\nSecond.')).toEqual(['First.\n\nSecond.'])
  expect(speechParts('')).toEqual([])
  expect(speechParts('  \n\n ')).toEqual([])
})

test('speechParts: fenced code (``` and ~~~, indented, with info string, unclosed) becomes one notice', () => {
  expect(speechParts('Before.\n\n```ts\nconst x = 1\n```\n\nAfter.')).toEqual([`Before.\n\n${CODE_NOTICE}\n\nAfter.`])
  expect(speechParts('Before.\n\n~~~\nsecret = 1\n~~~\nAfter.')).toEqual([`Before.\n\n${CODE_NOTICE}\n\nAfter.`])
  expect(speechParts('- item\n\n  ```sh\n  rm -rf x\n  ```\n\nDone.').join('')).not.toContain('rm -rf')
  // a longer closing fence closes; a shorter one inside does not
  expect(speechParts('````\n```\ninner\n```\n````\nAfter.')).toEqual([`${CODE_NOTICE}\n\nAfter.`])
  // unclosed: everything to the end is code
  expect(speechParts('Intro.\n```py\nprint(1)\nmore text that is code')).toEqual([`Intro.\n\n${CODE_NOTICE}`])
})

test('speechParts: markdown tables become one notice', () => {
  const md = 'Compare:\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n| 3 | 4 |\n\nThen decide.'
  expect(speechParts(md)).toEqual([`Compare:\n\n${TABLE_NOTICE}\n\nThen decide.`])
  expect(speechParts('a | b\n--- | ---\n1 | 2')).toEqual([TABLE_NOTICE])
  // a pipe in prose is not a table
  expect(speechParts('Use a | b to choose.')).toEqual(['Use a | b to choose.'])
})

test('speechParts: consecutive notices collapse into one', () => {
  expect(speechParts('```\na\n```\n\n```\nb\n```\n\n---\n\n```\nc\n```')).toEqual([CODE_NOTICE])
  expect(speechParts('| a |\n|---|\n| 1 |\n\n| b |\n|---|\n| 2 |')).toEqual([TABLE_NOTICE])
  // with text in between they stay
  expect(speechParts('```\na\n```\n\nText.\n\n```\nb\n```')).toEqual([`${CODE_NOTICE}\n\nText.\n\n${CODE_NOTICE}`])
})

test('speechParts: bare URLs become "link"; [text](url) keeps the text', () => {
  expect(speechParts('See https://example.com/a?b=1 now, or <https://x.y> or www.z.org.')).toEqual(['See link now, or link or link.'])
  expect(speechParts('Read [the docs](https://example.com/a_(b)) first. ![diagram](img.png)')).toEqual(['Read the docs first. diagram'])
  expect(speechParts('[https://x.y](https://x.y)')).toEqual(['link'])
})

test('speechParts: markdown is plain text; a part of only symbols is dropped', () => {
  expect(speechParts('# Title\n\n**Bold** and `code`.\n\n---\n\n* * *\n\n>>>')).toEqual(['Title\n\nBold and code.'])
  expect(speechParts('\u{1f600}\n\n...')).toEqual([])
})

test('speechParts: short neighbours merge to about 400 characters, never beyond', () => {
  const paras = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} ${'x'.repeat(100)}.`)
  const parts = speechParts(paras.join('\n\n'))
  expect(parts.length).toBeGreaterThan(2)
  for (const p of parts) expect(p.length).toBeLessThanOrEqual(400)
  expect(words(parts)).toEqual(words(paras))
})

test('speechParts: a long single paragraph is split at sentence ends without losing a word', () => {
  const sentences = Array.from({ length: 40 }, (_, i) => `This is sentence number ${i + 1} of a very long paragraph.`)
  const parts = speechParts(sentences.join(' '))
  expect(parts.length).toBeGreaterThan(3)
  for (const p of parts) {
    expect(p.length).toBeLessThanOrEqual(PART_MAX)
    expect(p).toMatch(/\.$/) // cut at a sentence end
  }
  expect(words(parts)).toEqual(words(sentences))
})

test('speechParts: a long text without sentence ends splits at whitespace, a giant word is cut; no word is lost', () => {
  const run = Array.from({ length: 300 }, (_, i) => `w${i}`).join(' ')
  const parts = speechParts(run)
  expect(parts.length).toBeGreaterThan(1)
  for (const p of parts) expect(p.length).toBeLessThanOrEqual(PART_MAX)
  expect(words(parts)).toEqual(words([run]))
  const giant = 'a'.repeat(1500)
  const cut = speechParts(giant)
  for (const p of cut) expect(p.length).toBeLessThanOrEqual(PART_MAX)
  expect(cut.join('')).toBe(giant)
})

test('readingBriefing: one item per part, an id that starts with the briefing id', () => {
  const item = { kind: 'question', title: '1. A', script: 's', excerpt: 'e', firstRow: 2, checkInsWaiting: 1, isInDialog: false, originUuid: 'u', originPrint: 'p' } as const
  const b = { id: 'abc', createdAt: 1, key: 'k', dialogId: '', headline: 'h', items: [item, item], questionCount: 1, hasUpdates: false, isFallback: false } as Briefing
  const r = readingBriefing(b, 1, ['one', 'two', 'three'])
  expect(r.id).toBe('abc-t1')
  expect(r.items.map(i => i.script)).toEqual(['one', 'two', 'three'])
  expect(b.items.length).toBe(2)
})
