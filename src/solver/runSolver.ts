// ============================================================================
// runSolver.ts
// solvePicross を最後まで進め、画面に出す結果と解答再生用のコマにまとめる。
// ============================================================================

import { solvePicross } from '@/solver/solvePicross';
import type {
  Grid,
  PicrossHints,
  ReplayFrame,
  SolvePicrossOptions,
  SolverFoundEvent,
  SolverResult,
} from '@/types';

/** 解答再生用に保持するコマ数の上限。 */
export const MAX_REPLAY_FRAMES = 300;

/**
 * コマを等間隔に間引きながら記録する。上限に達するたびに1つおきに捨て、
 * 以後の記録間隔を2倍にするため、探索が長引いてもメモリは増え続けない。
 */
function createFrameRecorder(maxFrames: number) {
  let frames: ReplayFrame[] = [];
  let interval = 1;
  let seen = 0;

  return {
    add(createFrame: () => ReplayFrame) {
      if (seen++ % interval !== 0) return;
      if (frames.length >= maxFrames - 1) {
        frames = frames.filter((_, i) => i % 2 === 0);
        interval *= 2;
        if ((seen - 1) % interval !== 0) return;
      }
      frames.push(createFrame());
    },
    /** 間引かれずに必ず残る、最後のコマを付けて返す。 */
    finish(last?: ReplayFrame): readonly ReplayFrame[] {
      return last ? [...frames, last] : frames;
    },
  };
}

/** onFound は、解が1つ見つかり、ほかの解を確認し始めるときに呼ばれる。 */
export function runSolver(
  hints: PicrossHints,
  onFound: (event: SolverFoundEvent) => void,
  options?: SolvePicrossOptions
): SolverResult {
  const recorder = createFrameRecorder(MAX_REPLAY_FRAMES);
  let lastGrid: Grid | null = null;
  let foundFrame: ReplayFrame | undefined;

  for (const event of solvePicross(hints, options)) {
    switch (event.type) {
      case 'progress':
        lastGrid = event.grid;
        recorder.add(() => event);
        break;
      case 'found':
        foundFrame = event;
        onFound(event);
        break;
      case 'solved':
        return {
          status: 'solved',
          grid: event.grid,
          count: event.count,
          stats: event.stats,
          solvedBy: event.solvedBy,
          uniqueness: event.uniqueness,
          frames: recorder.finish(foundFrame ?? event),
        };
      case 'contradiction':
        return {
          status: 'contradiction',
          grid: event.grid,
          message: event.message,
          target: event.target,
          count: event.count,
          stats: event.stats,
          frames: recorder.finish(event),
        };
      case 'unsolvable':
      case 'timeout':
        return {
          status: event.type,
          grid: lastGrid,
          count: event.count,
          stats: event.stats,
          frames: recorder.finish(),
        };
      case 'invalid-hints':
        return {
          status: 'invalid-hints',
          grid: null,
          message: event.errors.join(' / '),
          count: 0,
          frames: [],
        };
    }
  }
  throw new Error('ソルバーが結果を返さずに終了しました');
}
