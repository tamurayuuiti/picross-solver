import { describe, expect, it } from 'vitest'
import { PRESETS } from '@/presets'
import { solvePicross } from '@/solver/solvePicross'
import type { PicrossHints, SolverEvent } from '@/types'

function toHint(line: readonly number[]): number[] {
  return line
    .join('')
    .split('0')
    .filter((block) => block !== '')
    .map((block) => block.length)
}

function toHints(grid: readonly (readonly number[])[]): PicrossHints {
  return {
    rowHints: grid.map(toHint),
    colHints: grid[0].map((_, j) => toHint(grid.map((row) => row[j]))),
  }
}

function solve(hints: PicrossHints): SolverEvent {
  const last = [...solvePicross(hints)].at(-1)
  if (!last) throw new Error('イベントが1つも出ていません')
  return last
}

/** 目と口のある顔の絵。 */
function createFace(size: number): number[][] {
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => {
      const x = (col / size) * 2 - 1
      const y = (row / size) * 2 - 1
      const d = x * x + y * y
      const isEye = (Math.abs(x) - 0.35) ** 2 + (y + 0.3) ** 2 < 0.02
      const isMouth = d > 0.25 && d < 0.4 && y > 0.1
      return d < 0.9 && !isEye && !isMouth ? 1 : 0
    }),
  )
}

describe('solvePicross', () => {
  it.each(PRESETS)('プリセット $name の解がヒントを満たす', ({ rowHints, colHints }) => {
    const result = solve({ rowHints, colHints })
    if (result.type !== 'solved') throw new Error(result.type)
    expect(toHints(result.grid)).toEqual({ rowHints, colHints })
  })

  it('論理推論を確定マスがなくなるまで繰り返し、仮定なしで解く', () => {
    const face = createFace(30)
    const result = solve(toHints(face))
    expect(result).toMatchObject({
      type: 'solved',
      solvedBy: 'humanistic',
      grid: face,
      stats: { assumptionCount: 0 },
    })
  })

  it('論理推論の途中経過を1巡ごとに返す', () => {
    const progress = [...solvePicross(toHints(createFace(30)))].filter(
      (event) => event.type === 'progress',
    )
    expect(progress.length).toBeGreaterThan(1)
    expect(progress.every((event) => event.phase === 'humanistic')).toBe(true)
  })

  it('論理だけで決まらない盤面は、仮定して解く', () => {
    const result = solve({ rowHints: [[1], [1]], colHints: [[1], [1]] })
    expect(result).toMatchObject({ type: 'solved', solvedBy: 'backtrack' })
  })

  it('空のヒントだけの盤面を解く', () => {
    const result = solve({ rowHints: [[], []], colHints: [[], []] })
    expect(result).toMatchObject({ type: 'solved', grid: [[0, 0], [0, 0]] })
  })

  it('行と列の合計が違えば、探索せずに知らせる', () => {
    const events = [
      ...solvePicross({
        rowHints: Array.from({ length: 10 }, () => [1]),
        colHints: Array.from({ length: 10 }, () => [1, 1]),
      }),
    ]
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('invalid-hints')
  })

  it('合計が同じでも成り立たないヒントは、矛盾として知らせる', () => {
    const result = solve({ rowHints: [[3], [], [1]], colHints: [[2], [1], [1]] })
    expect(result.type).toBe('contradiction')
  })
})
