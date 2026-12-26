// ============================================================================
// solvePicross.ts
// Picrossソルバーのコアロジック（純粋関数 + ジェネレーター）。
//
// 設計方針:
// - window や DOM には一切触れない。入力はヒントのみ、出力は SolverEvent の列。
// - ヒントの形式と1行/1列ごとの長さは hintValidation.ts が事前に検証する。
//   行と列の合計の不一致だけは、探索前にここで検出して invalid-hints を返す。
// - 試行回数の上限判定・タイマー駆動・段階的yieldの間引きはUI/駆動層の責務。
//   このファイルが持つのは「何手ごとにprogressイベントを出すか」という
//   progressInterval オプションのみ。
// - Web Worker化する場合、このファイルをそのまま worker 側にバンドルし、
//   呼び出し側で `for (const event of solvePicross(hints)) postMessage(event)`
//   のように橋渡しするだけで済むよう、yield する値は構造化複製可能な
//   プレーンオブジェクトのみで構成している。
// ============================================================================

import type {
  CellValue,
  Line,
  Grid,
  SolvedGrid,
  LineHint,
  PicrossHints,
  SolverEvent,
  SolverStats,
  SolvePicrossOptions,
  PicrossSolverGenerator,
} from '@/types';

const DEFAULT_PROGRESS_INTERVAL = 10;

// ----------------------------------------------------------------------------
// ラインがヒントと完全一致するか判定
// ----------------------------------------------------------------------------
function isValidLine(line: Line, hints: LineHint): boolean {
  const segments: number[] = [];
  let count = 0;
  for (const cell of line) {
    if (cell === 1) {
      count++;
    } else if (count > 0) {
      segments.push(count);
      count = 0;
    }
  }
  if (count > 0) segments.push(count);
  if (segments.length !== hints.length) return false;
  return segments.every((seg, i) => seg === hints[i]);
}

// ----------------------------------------------------------------------------
// 途中まで埋まったラインがヒントに矛盾しないか判定（前方一致チェック）
// ----------------------------------------------------------------------------
function isValidSoFarLine(line: Line, hints: LineHint): boolean {
  const segments: number[] = [];
  let count = 0;
  for (const cell of line) {
    if (cell === 1) {
      count++;
    } else if (count > 0) {
      segments.push(count);
      count = 0;
    }
  }
  if (count > 0) segments.push(count);
  for (let i = 0; i < segments.length; i++) {
    if (i >= hints.length || segments[i] > hints[i]) return false;
  }
  return segments.length <= hints.length;
}

// ----------------------------------------------------------------------------
// 指定された長さとヒントから、可能なラインの全パターンを生成
// ----------------------------------------------------------------------------
function getLinePossibilities(length: number, hints: LineHint): CellValue[][] {
  function helper(remainingHints: readonly number[], idx: number, line: CellValue[]): CellValue[][] {
    if (remainingHints.length === 0) {
      if (line.length <= length) {
        const padded = line.concat(Array(length - line.length).fill(0 as CellValue));
        return [padded];
      }
      return [];
    }
    const result: CellValue[][] = [];
    const sumRest = remainingHints.reduce((a, b) => a + b, 0);
    const maxStart = length - sumRest - (remainingHints.length - 1);
    for (let i = idx; i <= maxStart; i++) {
      const gap: CellValue[] = Array(i - line.length).fill(0 as CellValue);
      const block: CellValue[] = Array(remainingHints[0]).fill(1 as CellValue);
      let newLine: CellValue[] = line.concat(gap, block);
      if (newLine.length < length) newLine = newLine.concat([0 as CellValue]);
      result.push(...helper(remainingHints.slice(1), newLine.length, newLine));
    }
    return result;
  }
  return helper(hints, 0, []);
}

// ----------------------------------------------------------------------------
// 既に確定しているセル情報で候補を絞り込む
// fixed の各要素: -1 (未確定) または 0/1 (確定値)
// ----------------------------------------------------------------------------
function filterPossibilitiesByFixed(
  possibilities: readonly CellValue[][],
  fixed: Line
): CellValue[][] {
  return possibilities.filter((poss) =>
    poss.every((v, i) => fixed[i] === undefined || fixed[i] === -1 || fixed[i] === v)
  );
}

// ----------------------------------------------------------------------------
// 候補リストから、全候補で同じ値になるセルを確定値として抽出
// 戻り値の各要素: -1 (未確定/まだ全候補で一致していない) または 0/1 (確定)
// ----------------------------------------------------------------------------
function getCertaintiesFromPoss(possList: readonly CellValue[][]): CellValue[] | null {
  if (!possList || possList.length === 0 || possList[0].length === 0) return null;
  const length = possList[0].length;
  return Array.from({ length }, (_, i) => {
    const values = new Set(possList.map((row) => row[i]));
    return values.size === 1 ? (values.values().next().value as CellValue) : (-1 as CellValue);
  });
}

interface HumanisticResultBase {
  readonly grid: Grid;
  readonly rowPoss: readonly CellValue[][][];
  readonly colPoss: readonly CellValue[][][];
  readonly count: number;
}

interface HumanisticOkResult extends HumanisticResultBase {
  readonly error?: undefined;
  readonly errorTarget?: undefined;
}

interface HumanisticErrorResult extends HumanisticResultBase {
  readonly error: string;
  readonly errorTarget: { type: 'row' | 'col'; index: number };
}

type HumanisticResult = HumanisticOkResult | HumanisticErrorResult;

// ----------------------------------------------------------------------------
// ヒューマンスティック法（人間的な論理）で確定できるセルを埋める
// 1巡ごとに、その時点の盤面を途中経過として yield する。
// ----------------------------------------------------------------------------
function* applyHumanistic(
  rowHints: readonly LineHint[],
  colHints: readonly LineHint[]
): Generator<{ readonly grid: Grid; readonly count: number }, HumanisticResult, void> {
  const height = rowHints.length;
  const width = colHints.length;
  const grid: CellValue[][] = Array.from({ length: height }, () =>
    Array(width).fill(-1 as CellValue)
  );

  const rowPoss: CellValue[][][] = rowHints.map((h) => getLinePossibilities(width, h));
  const colPoss: CellValue[][][] = colHints.map((h) => getLinePossibilities(height, h));

  let changed = true;
  let count = 0;
  let dirtyRows = Array(height).fill(true);
  let dirtyCols = Array(width).fill(true);

  while (changed) {
    changed = false;
    count++;

    for (let i = 0; i < height; i++) {
      if (dirtyRows[i]) {
        rowPoss[i] = filterPossibilitiesByFixed(rowPoss[i], grid[i]);
        if (rowPoss[i].length === 0) {
          return {
            grid,
            rowPoss,
            colPoss,
            count,
            error: `行${i + 1}で矛盾`,
            errorTarget: { type: 'row', index: i },
          };
        }
      }
    }

    const rowCerts: (CellValue[] | null)[] = Array(height).fill(null);
    for (let i = 0; i < height; i++) {
      if (dirtyRows[i]) {
        rowCerts[i] = getCertaintiesFromPoss(rowPoss[i]);
      }
    }
    for (let i = 0; i < height; i++) {
      const cert = rowCerts[i];
      if (!cert) continue;
      for (let j = 0; j < width; j++) {
        if (cert[j] !== -1 && grid[i][j] === -1) {
          grid[i][j] = cert[j];
          changed = true;
          dirtyCols[j] = true;
        }
      }
    }

    // ここで消す。列の処理で付く印は、次の巡回で行を見直すために残す。
    dirtyRows = dirtyRows.map(() => false);

    for (let j = 0; j < width; j++) {
      if (dirtyCols[j]) {
        const col = grid.map((row) => row[j]);
        colPoss[j] = filterPossibilitiesByFixed(colPoss[j], col);
        if (colPoss[j].length === 0) {
          return {
            grid,
            rowPoss,
            colPoss,
            count,
            error: `列${j + 1}で矛盾`,
            errorTarget: { type: 'col', index: j },
          };
        }
      }
    }

    const colCerts: (CellValue[] | null)[] = Array(width).fill(null);
    for (let j = 0; j < width; j++) {
      if (dirtyCols[j]) {
        colCerts[j] = getCertaintiesFromPoss(colPoss[j]);
      }
    }
    for (let j = 0; j < width; j++) {
      const cert = colCerts[j];
      if (!cert) continue;
      for (let i = 0; i < height; i++) {
        if (cert[i] !== -1 && grid[i][j] === -1) {
          grid[i][j] = cert[i];
          changed = true;
          dirtyRows[i] = true;
        }
      }
    }

    dirtyCols = dirtyCols.map(() => false);

    if (changed) yield { grid: grid.map((row) => [...row]), count };
  }

  return { grid, rowPoss, colPoss, count };
}

/** 全ヒントの合計（塗るマスの総数）。 */
function sumHints(lines: readonly LineHint[]): number {
  return lines.reduce((total, line) => total + line.reduce((a, b) => a + b, 0), 0);
}

// ----------------------------------------------------------------------------
// solvePicross: ピクロスを解くジェネレーター本体
//
// 公開API:
//   for (const event of solvePicross({ rowHints, colHints })) { ... }
//
// 呼び出し側がジェネレーターを自分のペースで .next() することで、
// 同期的にも・タイマー/rAFで間引いても・Worker内で回しても利用できる。
//
// 各イベントは stats（SolverStats）を持つ。stats.count は従来の count と
// 同値であり、トップレベルの count フィールドは後方互換のために残している。
// ----------------------------------------------------------------------------
export function* solvePicross(
  hints: PicrossHints,
  options: SolvePicrossOptions = {}
): PicrossSolverGenerator {
  const { rowHints, colHints } = hints;
  const progressInterval = options.progressInterval ?? DEFAULT_PROGRESS_INTERVAL;

  const height = rowHints.length;
  const width = colHints.length;

  const startTime = performance.now();
  const elapsedMs = (): number => performance.now() - startTime;

  // 仮定（バックトラックでの分岐試行）回数と、到達した最大深度を通算で追跡する。
  const assumptionCount = { value: 0 };
  const maxDepth = { value: 0 };

  const makeStats = (count: number): SolverStats => ({
    count,
    assumptionCount: assumptionCount.value,
    maxDepth: maxDepth.value,
    elapsedMs: elapsedMs(),
  });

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

  // --- フェーズ1: ヒューマンスティック法で埋められるだけ埋める ---
  const humanistic = applyHumanistic(rowHints, colHints);
  let step = humanistic.next();
  while (!step.done) {
    if (progressInterval > 0) {
      yield {
        type: 'progress',
        grid: step.value.grid,
        count: step.value.count,
        phase: 'humanistic',
        stats: makeStats(step.value.count),
      };
    }
    step = humanistic.next();
  }
  const humanisticResult = step.value;
  if (humanisticResult.error) {
    const event: SolverEvent = {
      type: 'contradiction',
      message: humanisticResult.error,
      target: humanisticResult.errorTarget,
      grid: humanisticResult.grid,
      count: humanisticResult.count,
      phase: 'humanistic',
      stats: makeStats(humanisticResult.count),
    };
    yield event;
    return;
  }

  const humanisticCount = humanisticResult.count;

  // 全マスが確定していれば、全候補がヒントを満たすことも確認済みなので探索は不要。
  if (humanisticResult.grid.every((row) => row.every((cell) => cell !== -1))) {
    yield {
      type: 'solved',
      grid: humanisticResult.grid as SolvedGrid,
      count: humanisticCount,
      phase: 'humanistic',
      stats: makeStats(humanisticCount),
      solvedBy: 'humanistic',
    };
    return;
  }

  // --- フェーズ2: バックトラック探索 ---
  const grid: CellValue[][] = humanisticResult.grid.map((row) => [...row]);
  const rowCandidates: CellValue[][][] = humanisticResult.rowPoss.map((poss, i) =>
    filterPossibilitiesByFixed(poss, grid[i])
  );

  function* backtrack(currentGrid: CellValue[][], rowIdx: number): Generator<SolverEvent, boolean, void> {
    if (rowIdx > maxDepth.value) {
      maxDepth.value = rowIdx;
    }

    if (rowIdx === height) {
      for (let j = 0; j < width; j++) {
        const col = currentGrid.map((row) => row[j]);
        if (!isValidLine(col, colHints[j])) {
          return false;
        }
      }
      const solved: SolvedGrid = currentGrid.map((row) => row.map((c) => (c === -1 ? 0 : c) as 0 | 1));
      const count = humanisticCount + assumptionCount.value;
      yield {
        type: 'solved',
        grid: solved,
        count,
        phase: 'backtrack',
        stats: makeStats(count),
        solvedBy: 'backtrack',
      };
      return true;
    }

    // 候補が1つしかない行は確定済みなので、仮定として数えない。
    const isAssumption = rowCandidates[rowIdx].length > 1;

    for (const candidate of rowCandidates[rowIdx]) {
      const newGrid = currentGrid.map((row) => [...row]);
      newGrid[rowIdx] = [...candidate];

      let valid = true;
      for (let j = 0; j < width; j++) {
        const colSoFar = newGrid.slice(0, rowIdx + 1).map((row) => row[j]);
        if (!isValidSoFarLine(colSoFar, colHints[j])) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;

      if (isAssumption) assumptionCount.value++;

      const result = yield* backtrack(newGrid, rowIdx + 1);
      if (result) return true;

      if (isAssumption && progressInterval > 0 && assumptionCount.value % progressInterval === 0) {
        const count = humanisticCount + assumptionCount.value;
        yield {
          type: 'progress',
          grid: newGrid,
          count,
          phase: 'backtrack',
          stats: makeStats(count),
        };
      }
    }

    return false;
  }

  let found = false;
  for (const event of backtrack(grid, 0)) {
    yield event;
    if (event.type === 'solved') {
      found = true;
      break;
    }
  }

  if (!found) {
    const count = humanisticCount + assumptionCount.value;
    yield {
      type: 'unsolvable',
      count,
      phase: 'backtrack',
      stats: makeStats(count),
    };
  }
}