import { describe, expect, it, vi } from 'vitest'
import { MAX_REPLAY_FRAMES, runSolver } from '@/solver/runSolver'

const lines = (count: number, hint: number[]) => Array.from({ length: count }, () => hint)

describe('runSolver', () => {
  it('解が見つかった時点で知らせ、再生は最初の解で終わる', () => {
    const onFound = vi.fn()
    const result = runSolver({ rowHints: lines(5, [1]), colHints: lines(5, [1]) }, onFound)
    expect(result).toMatchObject({ status: 'solved', uniqueness: 'multiple' })
    expect(onFound).toHaveBeenCalledTimes(1)
    expect(result.frames.at(-1)?.grid).toEqual(result.grid)
  })

  it('探索が長引いても、コマ数は上限を超えない', () => {
    const ones = lines(30, [1, 1, 1, 1, 1, 1, 1, 1])
    const result = runSolver({ rowHints: ones, colHints: ones }, () => {}, { timeLimitMs: 300 })
    expect(result.status).toBe('timeout')
    expect(result.frames.length).toBeLessThanOrEqual(MAX_REPLAY_FRAMES)
  })

  it('合計が合わないヒントは、理由を返す', () => {
    const result = runSolver({ rowHints: [[1]], colHints: [[]] }, () => {})
    expect(result).toMatchObject({ status: 'invalid-hints', grid: null })
    expect(result.message).toContain('一致しません')
  })
})
