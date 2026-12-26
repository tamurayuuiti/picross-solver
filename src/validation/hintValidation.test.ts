import { describe, expect, it } from 'vitest'
import {
  parseHintText,
  replaceHintTextLine,
  serializeHintLines,
  validateHints,
} from '@/validation/hintValidation'

describe('parseHintText', () => {
  it('空白とカンマで区切り、空の行も1行として数える', () => {
    expect(parseHintText('3 1\n1,2\n')).toEqual([[3, 1], [1, 2], []])
  })

  it('不正な値を別の数に読み替えない', () => {
    expect(parseHintText('3a 1.5 0 -2 4')).toEqual([[4]])
  })

  it('serializeHintLines で元に戻せる', () => {
    const lines = [[3, 1], [], [2], []]
    expect(parseHintText(serializeHintLines(lines))).toEqual(lines)
  })
})

describe('replaceHintTextLine', () => {
  it('指定した行だけを置き換え、ほかの行の不正な入力は残す', () => {
    expect(replaceHintTextLine('3a\n1\n2', 1, '1 1')).toBe('3a\n1 1\n2')
  })
})

describe('validateHints', () => {
  it('正しいヒントにはエラーがない', () => {
    expect(validateHints('1\n1', '2\n').hasError).toBe(false)
  })

  it('不正な文字があれば解析できない', () => {
    const result = validateHints('3a\n1', '1\n1')
    expect(result.hasError).toBe(true)
    expect(result.rowCellErrors).toEqual([
      { lineIndex: 0, posInLine: 0, kind: 'not-a-number', rawToken: '3a' },
    ])
  })

  it('盤面に収まらない行を知らせる', () => {
    expect(validateHints('1 1\n1', '1\n1').lineErrors).toMatchObject([
      { type: 'row', index: 0, kind: 'sum-overflow' },
    ])
  })
})
