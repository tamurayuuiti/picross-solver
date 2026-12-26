// 計算中も画面を操作できるように、ソルバーを別スレッドで動かす。
import { runSolver } from '@/solver/runSolver';
import type { PicrossHints, SolverWorkerMessage } from '@/types';

const send = (message: SolverWorkerMessage) => self.postMessage(message);

self.addEventListener('message', (event: MessageEvent<PicrossHints>) => {
  const result = runSolver(event.data, (found) => send({ type: 'found', event: found }));
  send({ type: 'result', result });
});
