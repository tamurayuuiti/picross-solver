// ============================================================================
// solvePicross.ts
// Picrossソルバーのコアロジック（純粋関数 + ジェネレーター）。
//
// 解き方:
// 1. 論理推論: 各ラインの確定マスを lineSolver で求め、変化したラインと
//    交差するラインだけを、変化がなくなるまで見直す。
// 2. 試し置き: 未確定のマスに塗り/空を1つずつ仮定して論理推論を進める。
//    片方が矛盾すれば、もう片方で確定できる。
// 3. 分岐: 試し置きでも決まらなければ、最も多くのマスが決まるマスで
//    分岐する。盤面は複製せず、変更したマスだけを記録して元に戻す。
//
// 解が見つかった後も、2つ目の解が見つかるか、ないと分かるまで探索を続ける。
// 時間の上限に達した場合は「解なし」と区別し、timeout か、
// 解が1つ見つかっていれば uniqueness: 'unknown' の solved を返す。
//
// 設計方針:
// - window や DOM には一切触れない（Web Worker で動かす）。
// - ヒントの形式と1行/1列ごとの長さは hintValidation.ts が事前に検証する。
//   行と列の合計の不一致だけは、探索前にここで検出して invalid-hints を返す。
// - yield する値は、Worker から送れるプレーンオブジェクトのみで構成する。
// ============================================================================

import { createLineSolver } from '@/solver/lineSolver';
import type {
  Grid,
  HintErrorTarget,
  LineHint,
  PicrossHints,
  PicrossSolverGenerator,
  SolvedBy,
  SolvedGrid,
  SolvePicrossOptions,
  SolverStats,
  SolveUniqueness,
} from '@/types';

export const DEFAULT_TIME_LIMIT_MS = 10_000;

type Filled = 0 | 1;

/** 分岐点。alternative は、まだ試していない側の値。 */
interface Branch {
  readonly trailLength: number;
  readonly cell: number;
  alternative: Filled | null;
}

class TimeLimitError extends Error {}

/** 全ヒントの合計（塗るマスの総数）。 */
function sumHints(lines: readonly LineHint[]): number {
  return lines.reduce((total, line) => total + line.reduce((a, b) => a + b, 0), 0);
}

export function* solvePicross(
  { rowHints, colHints }: PicrossHints,
  { timeLimitMs = DEFAULT_TIME_LIMIT_MS }: SolvePicrossOptions = {}
): PicrossSolverGenerator {
  const startTime = performance.now();

  const rowTotal = sumHints(rowHints);
  const colTotal = sumHints(colHints);
  if (rowTotal !== colTotal) {
    yield {
      type: 'invalid-hints',
      errors: [`行ヒントの合計（${rowTotal}）と列ヒントの合計（${colTotal}）が一致しません`],
      errorTargets: [],
    };
    return;
  }

  const height = rowHints.length;
  const width = colHints.length;
  const cells = new Int8Array(height * width).fill(-1);
  /** 値を決めたマスの履歴。ここまで戻す、という形で仮定を取り消す。 */
  const trail: number[] = [];

  const maxBlocks = [...rowHints, ...colHints].reduce((max, hint) => Math.max(max, hint.length), 0);
  const lineSolver = createLineSolver(Math.max(height, width), maxBlocks);

  const dirtyRows = new Set<number>(rowHints.keys());
  const dirtyCols = new Set<number>(colHints.keys());

  let passCount = 0;
  let assumptionCount = 0;
  let maxDepth = 0;

  const makeStats = (): SolverStats => ({
    count: passCount + assumptionCount,
    assumptionCount,
    maxDepth,
    elapsedMs: performance.now() - startTime,
  });

  const snapshot = (): Grid =>
    Array.from({ length: height }, (_, row) =>
      Array.from(cells.subarray(row * width, (row + 1) * width), (cell) => cell as -1 | Filled)
    );

  /** 1ラインを見直し、決まったマスと交差するラインに印を付ける。矛盾すれば false。 */
  const updateLine = (type: 'row' | 'col', index: number): boolean => {
    if (performance.now() - startTime > timeLimitMs) throw new TimeLimitError();

    const isRow = type === 'row';
    const hint = isRow ? rowHints[index] : colHints[index];
    const length = isRow ? width : height;
    const offset = isRow ? index * width : index;
    const step = isRow ? 1 : width;
    const crossing = isRow ? dirtyCols : dirtyRows;
    const { line } = lineSolver;

    for (let i = 0; i < length; i++) line[i] = cells[offset + i * step];
    if (!lineSolver.solve(hint, length)) return false;
    for (let i = 0; i < length; i++) {
      const cell = offset + i * step;
      if (cells[cell] === line[i]) continue;
      cells[cell] = line[i];
      trail.push(cell);
      crossing.add(i);
    }
    return true;
  };

  /** 印の付いた行と列を1巡だけ見直す。矛盾したら、そのラインを返す。 */
  const runPass = (): HintErrorTarget | null => {
    for (const [type, dirty] of [['row', dirtyRows], ['col', dirtyCols]] as const) {
      for (const index of dirty) {
        dirty.delete(index);
        if (!updateLine(type, index)) return { type, index };
      }
    }
    return null;
  };

  /** マスの値を仮定し、論理推論を変化がなくなるまで進める。矛盾すれば false。 */
  const assign = (cell: number, value: Filled): boolean => {
    cells[cell] = value;
    trail.push(cell);
    dirtyRows.add(Math.floor(cell / width));
    dirtyCols.add(cell % width);
    while (dirtyRows.size > 0 || dirtyCols.size > 0) {
      if (runPass()) {
        dirtyRows.clear();
        dirtyCols.clear();
        return false;
      }
    }
    return true;
  };

  const undoTo = (trailLength: number) => {
    while (trail.length > trailLength) cells[trail.pop()!] = -1;
  };

  const assume = (cell: number, value: Filled, depth: number): boolean => {
    assumptionCount++;
    maxDepth = Math.max(maxDepth, depth);
    return assign(cell, value);
  };

  /** 上下左右のうち、確定しているマス（または盤面の端）の数。 */
  const countKnownNeighbors = (cell: number): number => {
    const col = cell % width;
    return (
      Number(col === 0 || cells[cell - 1] !== -1) +
      Number(col === width - 1 || cells[cell + 1] !== -1) +
      Number(cell < width || cells[cell - width] !== -1) +
      Number(cell >= cells.length - width || cells[cell + width] !== -1)
    );
  };

  /**
   * 未確定のマスに両方の値を試す。片方だけ矛盾したマスは確定させ、
   * 1つも確定できなくなるまで繰り返す。
   * 戻り値は、矛盾したら 'contradiction'、全マスが決まったら 'filled'、
   * どちらでもなければ次に分岐するマス。
   */
  const probe = function* (
    depth: number
  ): Generator<void, 'contradiction' | 'filled' | { cell: number; value: Filled }, void> {
    for (;;) {
      // 周りが決まっているマスほど矛盾が見つかりやすいので、先に試す。
      const targets: { cell: number; known: number }[] = [];
      cells.forEach((value, cell) => {
        if (value === -1) targets.push({ cell, known: countKnownNeighbors(cell) });
      });
      if (targets.length === 0) return 'filled';
      targets.sort((a, b) => b.known - a.known);

      let progressed = false;
      let best: { cell: number; value: Filled } | null = null;
      let bestMin = -1;
      let bestMax = -1;

      for (const { cell } of targets) {
        if (cells[cell] !== -1) continue;

        const start = trail.length;
        const canFill = assume(cell, 1, depth + 1);
        const filledGain = trail.length - start;
        undoTo(start);
        const canEmpty = assume(cell, 0, depth + 1);
        const emptyGain = trail.length - start;
        undoTo(start);

        if (!canFill && !canEmpty) return 'contradiction';
        if (!canFill || !canEmpty) {
          assign(cell, canFill ? 1 : 0);
          progressed = true;
          yield;
          continue;
        }

        const min = Math.min(filledGain, emptyGain);
        const max = Math.max(filledGain, emptyGain);
        if (min > bestMin || (min === bestMin && max > bestMax)) {
          bestMin = min;
          bestMax = max;
          best = { cell, value: filledGain >= emptyGain ? 1 : 0 };
        }
      }

      if (!progressed && best) return best;
    }
  };

  let firstSolution: SolvedGrid | null = null;

  const solved = (grid: SolvedGrid, solvedBy: SolvedBy, uniqueness: SolveUniqueness) =>
    ({
      type: 'solved',
      grid,
      solvedBy,
      uniqueness,
      phase: solvedBy,
      count: passCount + assumptionCount,
      stats: makeStats(),
    }) as const;

  const progress = (phase: SolvedBy) =>
    ({
      type: 'progress',
      grid: snapshot(),
      count: passCount + assumptionCount,
      phase,
      stats: makeStats(),
    }) as const;

  try {
    // --- フェーズ1: 論理推論 ---
    while (dirtyRows.size > 0 || dirtyCols.size > 0) {
      const before = trail.length;
      passCount++;
      const target = runPass();
      if (target) {
        yield {
          type: 'contradiction',
          message: `${target.type === 'row' ? '行' : '列'}${target.index + 1}で矛盾`,
          target,
          grid: snapshot(),
          count: passCount,
          phase: 'humanistic',
          stats: makeStats(),
        };
        return;
      }
      if (trail.length > before) yield progress('humanistic');
    }

    // 論理だけで全マスが決まれば、ほかの解はない。
    if (trail.length === cells.length) {
      yield solved(snapshot() as SolvedGrid, 'humanistic', 'unique');
      return;
    }

    // --- フェーズ2: 試し置きと分岐 ---
    const branches: Branch[] = [];

    for (;;) {
      const probing = probe(branches.length);
      let step = probing.next();
      while (!step.done) {
        if (!firstSolution) yield progress('backtrack');
        step = probing.next();
      }
      const result = step.value;

      if (typeof result === 'object') {
        // 試し置きで両方とも矛盾しないと分かっているので、失敗しない。
        const { cell, value } = result;
        branches.push({ trailLength: trail.length, cell, alternative: value === 1 ? 0 : 1 });
        assume(cell, value, branches.length);
        if (!firstSolution) yield progress('backtrack');
        continue;
      }

      if (result === 'filled') {
        if (firstSolution) {
          yield solved(firstSolution, 'backtrack', 'multiple');
          return;
        }
        firstSolution = snapshot() as SolvedGrid;
        yield {
          type: 'found',
          grid: firstSolution,
          solvedBy: 'backtrack',
          phase: 'backtrack',
          count: passCount + assumptionCount,
          stats: makeStats(),
        };
      }

      // まだ試していない側が残る、最も新しい分岐点まで戻る。
      while (branches.length > 0 && branches[branches.length - 1].alternative === null) {
        branches.pop();
      }
      const branch = branches.at(-1);
      if (!branch || branch.alternative === null) {
        if (firstSolution) {
          yield solved(firstSolution, 'backtrack', 'unique');
        } else {
          yield {
            type: 'unsolvable',
            count: passCount + assumptionCount,
            phase: 'backtrack',
            stats: makeStats(),
          };
        }
        return;
      }
      undoTo(branch.trailLength);
      assume(branch.cell, branch.alternative, branches.length);
      branch.alternative = null;
      if (!firstSolution) yield progress('backtrack');
    }
  } catch (error) {
    if (!(error instanceof TimeLimitError)) throw error;
    if (firstSolution) {
      yield solved(firstSolution, 'backtrack', 'unknown');
    } else {
      yield {
        type: 'timeout',
        count: passCount + assumptionCount,
        phase: 'backtrack',
        stats: makeStats(),
      };
    }
  }
}
