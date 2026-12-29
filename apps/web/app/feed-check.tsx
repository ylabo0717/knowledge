'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/ui/button';
import { CheckIcon, UndoIcon } from '../components/ui/icons';
import type { Words } from '../i18n/words';
import {
  arrivedAfterCheck,
  checkLineIndex,
  confirmFeed,
  feedChecked,
  undoFeedCheck,
} from '../lib/feed-check';
import { isReadingOff } from '../lib/reading-marks';
import { readingStorage } from '../lib/reading-storage';
import { useFocusWhenGone } from '../lib/use-focus-when-gone';
import { hint, textLink } from './styles';

/**
 * 端末の確認位置を読んだ結果。reading は描いた直後でまだ読んでいない。off は端末で残さない設定。
 * unavailable はストレージを使えないか、だれが見ているかを取れなかった（確認位置を扱わない）。ready の checked は確認した番号（初回は null）
 */
type Loaded =
  | { kind: 'reading' }
  | { kind: 'off' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; checked: number | null };

/** このタブで押した操作の結果。confirmed は取り消しに使う */
type Done =
  | { kind: 'confirmed'; from: number | null; to: number }
  | { kind: 'already' }
  | { kind: 'undone' }
  | { kind: 'changed' }
  | { kind: 'failed' };

interface FeedCheckValue {
  loaded: Loaded;
  done: Done | null;
  /** 一覧の先頭の項目の番号。項目がなければ null */
  top: number | null;
  continued: boolean;
  /** 前回の確認位置の線を上に引く項目の届いた順の番号（lib/feed-check.ts の checkLineIndex の位置の項目） */
  lineSeq: number | null;
  confirm: () => void;
  undo: () => void;
}

const FeedCheckContext = createContext<FeedCheckValue | null>(null);

/**
 * フィードの前回の確認位置（lib/feed-check.ts）。この端末に残した確認位置を、一覧を開いたときに 1 回読み、
 * 前回の確認より後に届いた項目と確認済みの項目のあいだに線を引き（FeedCheckLine）、先頭のページの上に「ここまで確認」を出す（FeedCheckBar）。
 * 一覧の上端は開いたときのままで、「ここまで確認」は並べた先頭の項目までを確認済みにする（開いたあとに届いた項目は含めない）。
 * 戻る・進むで出し直したときは、開いたときと押したあとの状態のまま出す（線を動かさない）。一覧を取り直して先頭が変われば読み直す。
 * seqs は並べた項目の届いた順の番号（一覧の並び）、continued は続きのページか、userId は見ている人（取れなければ null）
 */
export function FeedCheck({
  userId,
  seqs,
  continued,
  children,
}: {
  userId: string | null;
  seqs: readonly number[];
  continued: boolean;
  children: ReactNode;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'reading' });
  const [done, setDone] = useState<Done | null>(null);
  const top = seqs[0] ?? null;
  // Next.js が隠して残した画面をまた出すとエフェクトが動き直すので、同じ一覧なら読み直さない
  const readFor = useRef<{ userId: string | null; top: number | null } | null>(null);
  useEffect(() => {
    if (readFor.current?.userId === userId && readFor.current.top === top) return;
    readFor.current = { userId, top };
    const storage = readingStorage();
    setDone(null);
    setLoaded(
      userId === null || storage === null
        ? { kind: 'unavailable' }
        : isReadingOff(storage)
          ? { kind: 'off' }
          : { kind: 'ready', checked: feedChecked(storage, userId) },
    );
  }, [userId, top]);

  const confirm = () => {
    const storage = readingStorage();
    if (storage === null || userId === null || top === null) return;
    const result = confirmFeed(storage, userId, top);
    switch (result.kind) {
      case 'off':
        setLoaded({ kind: 'off' });
        setDone(null);
        return;
      case 'failed':
        setDone(result);
        return;
      case 'already':
        setLoaded({ kind: 'ready', checked: result.checked });
        setDone({ kind: 'already' });
        return;
      case 'confirmed':
        setLoaded({ kind: 'ready', checked: result.to });
        setDone(result);
        return;
    }
  };
  const undo = () => {
    const storage = readingStorage();
    if (storage === null || userId === null || done?.kind !== 'confirmed') return;
    const result = undoFeedCheck(storage, userId, done);
    if (result.kind === 'failed') {
      setDone(result);
      return;
    }
    setLoaded({ kind: 'ready', checked: result.checked });
    setDone({ kind: result.kind });
  };

  const lineIndex =
    loaded.kind === 'ready' ? checkLineIndex(seqs, loaded.checked, continued) : null;
  const lineSeq = lineIndex === null ? null : (seqs[lineIndex] ?? null);
  return (
    <FeedCheckContext value={{ loaded, done, top, continued, lineSeq, confirm, undo }}>
      {children}
    </FeedCheckContext>
  );
}

/**
 * 一覧の行の境目に使う、前回の確認位置（確認した番号）。線と同じ値で、読む前・初回・端末で残さない設定・扱えないときは null。
 * 「ここまで確認」と取り消しで変わる（lib/feed-rows.ts は線をまたいでまとめない）
 */
export function useFeedChecked(): number | null {
  const loaded = useContext(FeedCheckContext)?.loaded;
  return loaded?.kind === 'ready' ? loaded.checked : null;
}

/** バーに出す文。押した操作の結果があればそれを、なければ前回の確認からの状態を書く */
function message(
  loaded: Extract<Loaded, { kind: 'ready' }>,
  done: Done | null,
  top: number,
  t: Words<'FeedCheck'>,
) {
  if (done !== null) return t(done.kind);
  if (loaded.checked === null) return t('never');
  return arrivedAfterCheck(top, loaded.checked) ? t('fresh') : t('noFresh');
}

/**
 * 先頭のページの一覧の上に置く、前回の確認からの状態と「ここまで確認」・取り消し。件数は数えない（読めない項目を除くので、
 * 正確な数を出せない）。初回は案内だけを出し、新しい更新があるとは言わない。端末で残さない設定なら確認位置を示さない。
 * ストレージを使えない・だれが見ているかを取れないときは何も出さない
 */
export function FeedCheckBar() {
  const t = useTranslations('FeedCheck');
  const value = useContext(FeedCheckContext);
  const statusId = useId();
  if (value === null || value.continued || value.top === null) return null;
  const { loaded, done, top, confirm, undo } = value;
  // 読む前も同じ高さを空けておき、読んだあとに一覧を押し下げない
  const row = 'mb-3 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-meta';
  if (loaded.kind === 'reading') return <div className={row} />;
  // 確認位置を扱えないときは、設定のせいにせず何も出さない（一覧はそのまま使える）
  if (loaded.kind === 'unavailable') return null;
  if (loaded.kind === 'off') {
    return (
      <div className={`${row} ${hint}`}>
        <p className="m-0">
          {t.rich('off', {
            a: (text) => (
              <Link href="/settings#reading-records" className={textLink}>
                {text}
              </Link>
            ),
          })}
        </p>
      </div>
    );
  }
  const confirmed = done?.kind === 'confirmed';
  const fresh = loaded.checked === null || arrivedAfterCheck(top, loaded.checked);
  return (
    <div className={row}>
      <p id={statusId} role="status" tabIndex={-1} className="m-0">
        {message(loaded, done, top, t)}
      </p>
      {!fresh && (
        <Link href="/" className={textLink}>
          {t('allUpdates')}
        </Link>
      )}
      {(confirmed || fresh) && (
        <CheckButton
          confirmed={confirmed}
          onPress={confirmed ? undo : confirm}
          statusId={statusId}
        />
      )}
      {loaded.checked === null && done === null && (
        <p className={`m-0 w-full ${hint}`}>{t('guide')}</p>
      )}
    </div>
  );
}

/**
 * 「ここまで確認」と、押したあとの「取り消す」。ほかのタブの確認が進んでいて、押すとどちらも消えるときは、フォーカスを結果の文（statusId）へ移す
 */
function CheckButton({
  confirmed,
  onPress,
  statusId,
}: {
  confirmed: boolean;
  onPress: () => void;
  statusId: string;
}) {
  const t = useTranslations('FeedCheck');
  const gone = useFocusWhenGone(statusId);
  return (
    <Button
      size="small"
      onClick={() => {
        gone();
        onPress();
      }}
    >
      {confirmed ? <UndoIcon /> : <CheckIcon />}
      {t(confirmed ? 'undo' : 'confirm')}
    </Button>
  );
}

/**
 * 前回の確認位置の線。seq（届いた順の番号）の項目の上のすきまに重ねて描き、カードの大きさを変えないので、出しても消しても一覧の行は動かない
 * （途中までスクロールした位置を保つ）。カード（NoteItem）の mark に渡す
 */
export function FeedCheckLine({ seq }: { seq: number }) {
  const t = useTranslations('FeedCheck');
  const value = useContext(FeedCheckContext);
  if (value?.lineSeq !== seq) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 -top-1 flex h-0 items-center gap-2">
      <span className="h-px flex-1 bg-accent" />
      <span className="rounded-full bg-accent-soft px-2 font-semibold text-accent text-label">
        {t('line')}
      </span>
      <span className="h-px flex-1 bg-accent" />
    </div>
  );
}
