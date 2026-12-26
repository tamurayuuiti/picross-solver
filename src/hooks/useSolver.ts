// ============================================================================
// useSolver.ts
// ソルバーを Web Worker で動かし、React の状態として公開するフック。
//
// - 解くたびに Worker を作り、終わるか中止したら破棄する。計算の途中でも
//   Worker ごと止められるため、ソルバー側に中止の仕組みは要らない。
// - 解が1つ見つかった時点で盤面を表示し、ほかの解の確認を続ける。
//   確認中に中止した場合は、見つかった解を残す。
// ============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import SolverWorker from '@/solver/solver.worker?worker';
import type { PicrossHints, SolverWorkerMessage, UseSolverResult, UseSolverState } from '@/types';

const INITIAL_STATE: UseSolverState = {
  status: 'idle',
  grid: null,
  count: 0,
  frames: [],
};

export function useSolver(): UseSolverResult {
  const [state, setState] = useState<UseSolverState>(INITIAL_STATE);
  const workerRef = useRef<Worker | null>(null);

  const stopWorker = useCallback(() => {
    workerRef.current?.terminate();
    workerRef.current = null;
  }, []);

  useEffect(() => stopWorker, [stopWorker]);

  const solve = useCallback(
    (hints: PicrossHints) => {
      stopWorker();
      setState({ ...INITIAL_STATE, status: 'running' });

      const worker = new SolverWorker();
      workerRef.current = worker;

      worker.addEventListener('message', ({ data }: MessageEvent<SolverWorkerMessage>) => {
        // 破棄した Worker から遅れて届いた結果は使わない。
        if (workerRef.current !== worker) return;
        if (data.type === 'found') {
          const { grid, count, stats, solvedBy } = data.event;
          setState({ status: 'running', grid, count, stats, solvedBy, frames: [] });
          return;
        }
        stopWorker();
        setState(data.result);
      });

      worker.addEventListener('error', () => {
        if (workerRef.current !== worker) return;
        stopWorker();
        setState({
          ...INITIAL_STATE,
          status: 'failed',
          message: '解析中に問題が発生しました。もう一度お試しください',
        });
      });

      worker.postMessage(hints);
    },
    [stopWorker]
  );

  const cancel = useCallback(() => {
    stopWorker();
    setState((prev) => {
      if (prev.status !== 'running') return prev;
      return prev.grid ? { ...prev, status: 'solved', uniqueness: 'unknown' } : INITIAL_STATE;
    });
  }, [stopWorker]);

  const reset = useCallback(() => {
    stopWorker();
    setState(INITIAL_STATE);
  }, [stopWorker]);

  return { ...state, solve, cancel, reset };
}
