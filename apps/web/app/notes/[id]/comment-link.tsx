'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { CheckIcon, LinkIcon } from '../../../components/ui/icons';
import { Input } from '../../../components/ui/input';
import { commentLinkPath } from '../../../lib/comment-link';
import { COMMENTS_ID, commentAnchor } from '../../../lib/note-sections';
import { Failure } from '../../failure-message';
import { FreshOnOpen } from '../../fresh-on-open';
import { arrival } from '../../new-note-link';
import { alert } from '../../styles';
import { showLanded } from './section-link-landing';

/** ボタンに「コピーしました」を出しておく時間 */
const COPIED_MS = 2_000;

/** コメントのリンクをクリップボードに写す操作と、その結果。url は、写したか写せなかったリンク */
export function useCopyCommentLink(noteId: string, commentId: string) {
  const [result, setResult] = useState<{ copied: boolean; url: string } | null>(null);
  useEffect(() => {
    if (!result?.copied) return;
    const timer = setTimeout(() => setResult(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [result]);
  const copy = async () => {
    const url = `${window.location.origin}${commentLinkPath(noteId, commentId)}`;
    try {
      await navigator.clipboard.writeText(url);
      setResult({ copied: true, url });
    } catch {
      setResult({ copied: false, url });
    }
  };
  return { result, copy };
}

type CopyState = ReturnType<typeof useCopyCommentLink>;

/** コメントの「リンクをコピー」。1 回押すとコピーし、少しの間ボタンの文字とアイコンで知らせる。狭い画面では、操作が 1 行に収まるようアイコンだけにする */
export function CopyCommentLink({
  state: { result, copy },
  target,
}: {
  state: CopyState;
  target: string;
}) {
  const copied = result?.copied ?? false;
  const t = useTranslations('Comments');
  const label = t(copied ? 'linkCopied' : 'copyLink');
  return (
    <>
      <Button
        size="small"
        aria-label={t(copied ? 'copiedTarget' : 'copyTarget', { target })}
        title={t('copyLink')}
        onClick={copy}
      >
        {copied ? <CheckIcon /> : <LinkIcon />}
        <span className="max-sm:sr-only">{label}</span>
      </Button>
      <span role="status" className="sr-only">
        {copied && t('linkCopied')}
      </span>
    </>
  );
}

/** コピーできなかった（クリップボードを使えない環境の）ときに、手でコピーできるよう、ボタンの並びの下に出すリンク */
export function CopyLinkFailed({ state: { result } }: { state: CopyState }) {
  const t = useTranslations('Comments');
  if (result === null || result.copied) return null;
  return (
    <>
      <Failure className="m-0">{t('linkCopyFailed')}</Failure>
      <Input
        readOnly
        aria-label={t('link')}
        value={result.url}
        className="w-full"
        onFocus={(event) => event.currentTarget.select()}
      />
    </>
  );
}

/**
 * コメントのリンク（?comment=。linked はその ID）で来たときに、そのコメントへ移る。loaded は、コメントの最新の一覧を読み込めているか。
 * 見つからなければコメントの欄の見出しへ移り、そのことを知らせる。一覧を読み込めなければ、ひとまず見出しへ移り、読み込み直せたらコメントへ移る。
 * コメントの欄は書きかけを残すために作り直さないので、リンクで来るたびに、これだけを作り直して 1 回だけ移る（SectionLinkLanding と同じ）
 */
export function CommentLanding(props: LandingProps) {
  return (
    <FreshOnOpen>
      <Landing {...props} />
    </FreshOnOpen>
  );
}

interface LandingProps {
  linked: string | null;
  loaded: boolean;
}

const isInView = (element: Element): boolean => {
  const { top, bottom } = element.getBoundingClientRect();
  return bottom >= 0 && top <= window.innerHeight;
};

function Landing({ linked, loaded }: LandingProps) {
  const t = useTranslations('Comments');
  const [missing, setMissing] = useState(false);
  /** heading は、一覧を読み込めずに見出しへ移ったところ */
  const progress = useRef<'before' | 'heading' | 'done'>('before');
  useEffect(() => {
    if (linked === null || progress.current === 'done') return;
    const heading = document.getElementById(COMMENTS_ID);
    const first = progress.current === 'before';
    // 読む人が選んだ位置は動かさない。開いたときは、もう送っていたか、URL の # か、戻る・進むで戻した位置。
    // 読み込み直しを待つ間は、コメントの欄から離れたか
    const movable = first
      ? location.hash === '' && window.scrollY === 0 && arrival.current() !== 'traverse'
      : heading !== null && isInView(heading);
    // 読み込み直せずに前の一覧を出しているときも、その中にあれば移る
    const target = document.getElementById(commentAnchor(linked));
    progress.current = loaded || target !== null || !movable ? 'done' : 'heading';
    if (loaded) setMissing(target === null);
    if (!movable) return;
    if (target !== null) showLanded(target);
    else if (first) heading?.scrollIntoView();
  }, [linked, loaded]);
  if (!missing) return null;
  return (
    <p role="status" className={alert}>
      {t('linkedMissing')}
    </p>
  );
}
