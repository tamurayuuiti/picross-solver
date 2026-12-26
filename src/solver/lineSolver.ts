// ============================================================================
// lineSolver.ts
// 1ラインの確定マスを、候補の全パターンを並べずに求める。
//
// 「先頭 i マスに先頭 j 個のブロックを置けるか」（prefix）と
// 「i マス目以降に残りのブロックを置けるか」（suffix）の2つの表を作り、
// 両方が成り立つ置き方だけをたどる。計算量は（ラインの長さ × ブロック数）に
// 比例し、候補の数には左右されない。
// ============================================================================

import type { LineHint } from '@/types';

export interface LineSolver {
  /**
   * 呼び出し側が現在の値（-1: 未確定 / 0: 空 / 1: 塗り）を書き込む作業領域。
   * solve が確定したマスを上書きする。
   */
  readonly line: Int8Array;
  /** 確定できるマスを line に書き込む。ヒントを満たす置き方がなければ false。 */
  readonly solve: (hint: LineHint, length: number) => boolean;
}

/** 作業領域を使い回すため、盤面ごとに1つ作って全ラインで共有する。 */
export function createLineSolver(maxLength: number, maxBlocks: number): LineSolver {
  const stride = maxBlocks + 1;
  const line = new Int8Array(maxLength);
  const prefix = new Uint8Array((maxLength + 1) * stride);
  const suffix = new Uint8Array((maxLength + 1) * stride);
  /** emptyCount[i]: 先頭 i マスのうち、空と確定しているマスの数。 */
  const emptyCount = new Int32Array(maxLength + 1);
  /** 塗れるマスの範囲を差分で記録する。 */
  const fillDelta = new Int32Array(maxLength + 1);

  const canFill = (start: number, end: number) => emptyCount[start] === emptyCount[end];

  /** 先頭 blocks 個を start より前に置き、start の直前を空けられるか。 */
  const fitsBefore = (start: number, blocks: number) =>
    start === 0
      ? blocks === 0
      : line[start - 1] !== 1 && prefix[(start - 1) * stride + blocks] === 1;

  /** blocks 個目以降を end より後ろに置き、end のマスを空けられるか。 */
  const fitsAfter = (end: number, blocks: number, hint: LineHint, length: number) =>
    end === length
      ? blocks === hint.length
      : line[end] !== 1 && suffix[(end + 1) * stride + blocks] === 1;

  const solve = (hint: LineHint, length: number): boolean => {
    const blockCount = hint.length;

    for (let i = 0; i < length; i++) {
      emptyCount[i + 1] = emptyCount[i] + (line[i] === 0 ? 1 : 0);
    }

    for (let i = 0; i <= length; i++) {
      for (let j = 0; j <= blockCount; j++) {
        let fits = i === 0 && j === 0;
        if (i > 0 && line[i - 1] !== 1) fits = prefix[(i - 1) * stride + j] === 1;
        if (!fits && j > 0) {
          const start = i - hint[j - 1];
          fits = start >= 0 && canFill(start, i) && fitsBefore(start, j - 1);
        }
        prefix[i * stride + j] = fits ? 1 : 0;
      }
    }
    if (prefix[length * stride + blockCount] === 0) return false;

    for (let i = length; i >= 0; i--) {
      for (let j = blockCount; j >= 0; j--) {
        let fits = i === length && j === blockCount;
        if (i < length && line[i] !== 1) fits = suffix[(i + 1) * stride + j] === 1;
        if (!fits && j < blockCount) {
          const end = i + hint[j];
          fits = end <= length && canFill(i, end) && fitsAfter(end, j + 1, hint, length);
        }
        suffix[i * stride + j] = fits ? 1 : 0;
      }
    }

    fillDelta.fill(0, 0, length + 1);
    for (let j = 0; j < blockCount; j++) {
      for (let start = 0; start + hint[j] <= length; start++) {
        const end = start + hint[j];
        if (canFill(start, end) && fitsBefore(start, j) && fitsAfter(end, j + 1, hint, length)) {
          fillDelta[start]++;
          fillDelta[end]--;
        }
      }
    }

    // 表は line の元の値から作ってあるので、ここからは上書きしてよい。
    let fillable = 0;
    for (let i = 0; i < length; i++) {
      fillable += fillDelta[i];
      if (line[i] !== -1) continue;
      if (fillable === 0) {
        line[i] = 0;
        continue;
      }
      let canBeEmpty = false;
      for (let j = 0; j <= blockCount && !canBeEmpty; j++) {
        canBeEmpty = prefix[i * stride + j] === 1 && suffix[(i + 1) * stride + j] === 1;
      }
      if (!canBeEmpty) line[i] = 1;
    }
    return true;
  };

  return { line, solve };
}
