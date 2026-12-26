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

function toHints(grid: readonly (readonly number[])[]) {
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

/** 毎回同じ並びになる 0 以上 1 未満の乱数。 */
function createRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

/** 全パターンを試して解を数える。2つ見つかったら止める。 */
function countSolutions(hints: PicrossHints, height: number, width: number): number {
  const expected = JSON.stringify(hints)
  let count = 0
  for (let bits = 0; bits < 2 ** (height * width) && count < 2; bits++) {
    const grid = Array.from({ length: height }, (_, row) =>
      Array.from({ length: width }, (_, col) => (bits >> (row * width + col)) & 1),
    )
    if (JSON.stringify(toHints(grid)) === expected) count++
  }
  return count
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
      uniqueness: 'unique',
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
    expect(result).toMatchObject({
      type: 'solved',
      solvedBy: 'backtrack',
      uniqueness: 'multiple',
    })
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

  it('解の有無と複数解の判定が、小さい盤面の総当たりと一致する', () => {
    const random = createRandom(1)
    const seen = new Set<string>()
    for (let trial = 0; trial < 300; trial++) {
      const height = 1 + Math.floor(random() * 3)
      const width = 1 + Math.floor(random() * 4)
      const createGrid = () =>
        Array.from({ length: height }, () =>
          Array.from({ length: width }, () => (random() < 0.5 ? 1 : 0)),
        )
      // 3回に1回は行と列を別の盤面から取り、解がない場合も試す。
      const hints = toHints(createGrid())
      if (trial % 3 === 0) hints.colHints = toHints(createGrid()).colHints

      const solutions = countSolutions(hints, height, width)
      const result = solve(hints)
      if (solutions === 0) {
        expect(['invalid-hints', 'contradiction', 'unsolvable']).toContain(result.type)
        seen.add(result.type)
        continue
      }
      if (result.type !== 'solved') throw new Error(result.type)
      expect(toHints(result.grid)).toEqual(hints)
      expect(result.uniqueness).toBe(solutions === 1 ? 'unique' : 'multiple')
      seen.add(result.uniqueness)
    }
    expect(seen).toContain('unique')
    expect(seen).toContain('multiple')
    expect(seen).toContain('contradiction')
  })

  it('細かいヒントが並ぶ大きな盤面でも、落ちずに時間の上限で止まる', () => {
    const lines = Array.from({ length: 30 }, () => Array.from({ length: 8 }, () => 1))
    const result = [
      ...solvePicross({ rowHints: lines, colHints: lines }, { timeLimitMs: 50 }),
    ].at(-1)
    expect(result?.type).toBe('timeout')
  })
})
