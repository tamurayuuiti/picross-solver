// ============================================================================
// HintEditor.tsx
// 行ヒント/列ヒントの「テキストボックス入力」を担うコンポーネント。
//
// 役割の再定義（ヒントセル側がHintLineUnitへ再構築されたことに伴う整理）:
// - テキストボックスの主用途は「大量入力・コピペ・一括編集」。
//   1行1行をセル側で編集する手間をかけず、複数行をまとめて書き換えたい
//   場面（プリセット貼り付け、大規模盤面の一括入力等）に最適化する。
// - 補助用途として「行番号表示」と「エラー行へのスクロールジャンプ」を
//   新たに追加した。これにより、テキストボックスを見ているだけでも
//   「何行目に何の問題があるか」が一目で分かり、エラー一覧からワンクリックで
//   該当行へカーソルを移動できる。
//
// 行番号表示の実装方針:
// - textareaに行番号オーバーレイを重ねる一般的な手法（行番号用の<div>を
//   textareaの左に固定し、スクロールを同期させる）を採用する。
// - 行番号列とtextareaは同一のフォント・行高（leading）・パディングを
//   共有しないと行がズレるため、両者で共通のCSS定数を使う。
//
// エラージャンプの実装方針:
// - 「エラーがある行番号」をクリックすると、その行にカーソルを移動し
//   textareaをフォーカスする（setSelectionRange）。これは「テキスト側で
//   該当行を把握する」という補助用途を実現する最小限の実装であり、
//   盤面側ヒントセルへも同時にジャンプ＋一時ハイライトさせる部分は
//   onRequestFocus を通じて App.tsx の useErrorFocus（エラージャンプ・
//   ハイライトを一元管理する共通フック）にそのまま委譲する。
//   これにより、テキスト側のエラークリックも、SolverPanel側の矛盾アラート
//   のクリックも、最終的に同じ仕組みで同じように振る舞う。
//
// 単一の状態管理方針:
// - 真の状態（ヒントのテキスト）は親（App.tsx）が保持し、ここでは props として
//   受け取って編集結果を返すだけにする。盤面側での編集も同じテキストを
//   書き換えるため、テキスト⇔盤面は常に一致する。
//
// デザイン改修メモ（ロジック・状態管理は無変更）:
// - エラー件数バッジを ui.tsx の Badge（danger tone）に統一。盤面側
//   （PicrossBoard）やSolverPanel側のエラー表示と同じ赤トーンで揃える。
// - 行番号ガター・テキストエリアの枠線色・角丸を共通トークンに統一
//   （slate-200の通常枠、エラー時はred-200+red-50背景）。
// ============================================================================

import { useRef } from 'react';
import type { ClipboardEvent } from 'react';
import type { HintCellError, HintLineError, HintLineFocusTarget } from '@/types';
import { findLineError } from '@/validation/hintValidation';
import { Badge } from './ui';

interface HintEditorProps {
  readonly title: string;
  readonly text: string;
  readonly orientation: 'row' | 'col';
  readonly onChange: (text: string) => void;
  /** このヒント（行ヒント or 列ヒント）に属するセル単位エラー。App.tsxのvalidateHintsから配布される。 */
  readonly cellErrors?: readonly HintCellError[];
  /** 行/列単位エラー（総和オーバー等）。row/col両方を含むため、自分のorientationに合致するものだけを使う。 */
  readonly lineErrors?: readonly HintLineError[];
  /**
   * エラー行番号がクリックされたときに呼ばれる。App.tsx 側はこれを使って
   * PicrossBoard の focusTarget を更新し、盤面側ヒントセルへも同時に
   * スクロールジャンプさせる（テキスト側・盤面側の両方が連動する）。
   */
  readonly onRequestFocus?: (target: HintLineFocusTarget) => void;
}

/** 行番号オーバーレイとtextareaで共有する行高（px）。フォントサイズと合わせて固定する。 */
const LINE_HEIGHT_PX = 20;

function cellErrorLabel(kind: HintCellError['kind']): string {
  switch (kind) {
    case 'not-a-number':
      return '数字以外の文字';
    case 'not-integer':
      return '小数は使えません';
    case 'non-positive':
      return '0以下の値は使えません';
    default:
      return '不正な値';
  }
}

/** orientationに対応するラインラベル（"行"/"列"）+ 1-based の番号。 */
function lineLabel(orientation: 'row' | 'col', lineIndex: number): string {
  return orientation === 'row' ? `行${lineIndex + 1}` : `列${lineIndex + 1}`;
}

export function HintEditor({
  title,
  text,
  orientation,
  onChange,
  cellErrors = [],
  lineErrors = [],
  onRequestFocus,
}: HintEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lineNumberRef = useRef<HTMLDivElement>(null);

  // 末尾の改行は「空のヒントが1行ある」ことを意味するため、行の終わりとして
  // 改行が付いたテキストを末尾に貼り付けると、空の行が1つ増えてしまう。
  // 貼り付け時に改行を1つ取り除き、コピー時には1つ足すことで、末尾に空の行が
  // あるヒントもコピーして貼り付ければ元どおりになる。
  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = e.clipboardData.getData('text/plain');
    const pastesAtEnd = e.currentTarget.selectionEnd === text.length;
    if (!pastesAtEnd || !/[^\r\n]\s*\n$/.test(pasted)) return;
    // 通常の貼り付けが終わった直後に、末尾の改行だけを消す。値を直接
    // 書き換えると、元に戻す操作（Ctrl+Z）の履歴が失われる。
    window.setTimeout(() => document.execCommand('delete'), 0);
  };

  const handleCopy = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const { selectionStart, selectionEnd } = e.currentTarget;
    const selected = text.slice(selectionStart, selectionEnd);
    if (selectionEnd !== text.length || !selected.endsWith('\n')) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', `${selected}\n`);
  };

  // textareaのスクロールに行番号オーバーレイを追従させる（縦スクロール同期）。
  const handleScrollSync = () => {
    if (lineNumberRef.current && textareaRef.current) {
      lineNumberRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  // ----------------------------------------------------------------------------
  // エラー集約: 形式エラー（数字以外・小数・0以下）と「ヒント総和オーバー」の
  // 2系統をまとめ、行番号ごとに表示する。1つのtextareaで複数行を編集する
  // 構造上、セル単位のピンポイント強調はできないため、「どの行に何の問題が
  // あるか」を一覧として示す方式を取る。
  // ----------------------------------------------------------------------------
  const errorLineIndexes = new Set<number>();
  cellErrors.forEach((e) => errorLineIndexes.add(e.lineIndex));
  lineErrors
    .filter((e) => e.type === orientation)
    .forEach((e) => errorLineIndexes.add(e.index));

  const hasError = errorLineIndexes.size > 0;
  const lineCount = Math.max(1, text.split('\n').length);

  /**
   * 指定した行番号(0-based)へジャンプする。
   * - テキスト側: その行の先頭〜末尾を selectionRange で選択し、textareaへ
   *   フォーカスする（「この行を見ている」ことが視覚的に伝わる）。
   * - 盤面側: onRequestFocus を呼び、App.tsx の useErrorFocus 経由で
   *   PicrossBoard 側の対象行/列までスクロールジャンプ＋一時ハイライトさせる。
   */
  const jumpToLine = (lineIndex: number) => {
    const textLines = text.split('\n');
    let offset = 0;
    for (let i = 0; i < lineIndex && i < textLines.length; i++) {
      offset += textLines[i].length + 1; // +1 は改行文字
    }
    const targetLine = textLines[lineIndex] ?? '';
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(offset, offset + targetLine.length);
    }
    onRequestFocus?.({ type: orientation, index: lineIndex });
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium text-slate-700">{title}</h3>
        {hasError && <Badge tone="danger">{errorLineIndexes.size}件のエラー</Badge>}
      </div>

      {/* テキストボックス本体 + 行番号オーバーレイ。
          行番号列はテキストと同じ行高(LINE_HEIGHT_PX)・フォントで描画し、
          textareaのスクロールに追従させることで行のズレを防ぐ。
          エラー行の番号は赤背景にし、クリックでその行へジャンプできる。 */}
      <div className="flex">
        <div
          ref={lineNumberRef}
          className="h-40 w-7 flex-none select-none overflow-hidden rounded-l-md border border-r-0 border-slate-200 bg-slate-50 py-2 text-right font-mono text-[11px] text-slate-400"
        >
          {Array.from({ length: lineCount }, (_, i) => {
            const isErrorLine = errorLineIndexes.has(i);
            return (
              <button
                key={i}
                type="button"
                onClick={() => jumpToLine(i)}
                title={isErrorLine ? `${lineLabel(orientation, i)}のエラー箇所へ移動` : undefined}
                style={{ height: LINE_HEIGHT_PX, lineHeight: `${LINE_HEIGHT_PX}px` }}
                className={`block w-full px-1 hover:bg-slate-200 ${
                  isErrorLine ? 'bg-red-100 font-bold text-red-600' : ''
                }`}
              >
                {i + 1}
              </button>
            );
          })}
        </div>
        <textarea
          ref={textareaRef}
          className={`h-40 w-32 resize-none rounded-r-md border p-2 font-mono text-sm outline-none ${
            hasError
              ? 'border-red-200 bg-red-50 focus:border-red-400'
              : 'border-slate-200 focus:border-slate-400'
          }`}
          style={{ lineHeight: `${LINE_HEIGHT_PX}px` }}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          onPaste={handlePaste}
          onCopy={handleCopy}
          onScroll={handleScrollSync}
          placeholder={orientation === 'row' ? '例: 3 1\n2\n1 1 2' : '例: 1\n2 3\n1 1 2'}
        />
      </div>

      {hasError && (
        <ul className="space-y-1 text-xs text-red-700">
          {Array.from(errorLineIndexes)
            .sort((a, b) => a - b)
            .map((lineIndex) => {
              const cellMessages = cellErrors
                .filter((e) => e.lineIndex === lineIndex)
                .map((e) => cellErrorLabel(e.kind));
              const lineErr = findLineError(lineErrors, orientation, lineIndex);
              const messages = [...new Set(cellMessages)];
              if (lineErr) messages.push(lineErr.message.replace(/^[^:]+:\s*/, ''));
              return (
                <li key={lineIndex} className="flex items-start gap-1.5">
                  <button
                    type="button"
                    onClick={() => jumpToLine(lineIndex)}
                    className="flex-none font-medium text-red-600 underline-offset-2 hover:underline"
                  >
                    {lineLabel(orientation, lineIndex)}:
                  </button>
                  <span>{messages.join(' / ')}</span>
                </li>
              );
            })}
        </ul>
      )}
    </div>
  );
}