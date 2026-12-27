'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { ArrowDownIcon } from '../../../components/ui/icons';
import type { Note } from '../../../lib/api';
import {
  lastRead,
  type ResumeOffer,
  readingEnded,
  recordRead,
  resumeOffer,
} from '../../../lib/reading-marks';
import { readingStorage } from '../../../lib/reading-storage';
import type { SectionLanding } from '../../../lib/section-link';
import { useNoteWords } from '../../../lib/use-note-words';
import { afterVisibleFor } from '../../../lib/visible-time';
import { hint, notice, textLink } from '../../styles';
import { measureCurrentAnchor, openToc } from './note-toc';
import { landOn, sectionChoices } from './section-link-landing';
import { READ_AFTER_MS } from './view-recorder';

interface ResumeProps {
  id: string;
  /** 出している公開中の版の番号 */
  revision: number;
  headings: Note['headings'];
  /** 読んでいる人の ID。端末の記録はこの人の分だけを読み書きする */
  userId: string;
  /** 節へのリンク（?revision=&heading=）かコメントのリンク（?comment=）で来たか。来たならそのリンクに任せ、続きからは案内しない */
  linked: boolean;
  hasToc: boolean;
}

/**
 * 読む画面の「続きから」と、直近の読み位置の記録（lib/reading-marks.ts。この端末の localStorage にだけ残し、サーバーには送らない）。
 * 入口の優先は、明示のリンク（節へのリンク・コメントのリンク・URL の #）、戻る・進むで戻した位置、本人が選ぶ「続きから」の順で、画面は勝手に途中へ移らない。
 * 前回読んでいた節は本文の上で案内し、押したときだけその節へ移る。前回読んだ版から公開し直されていれば「前回から更新あり」と
 * 変更点・目次を案内し、旧位置は同じ節と決めつけずに当てはめない（節へのリンクで版が違うときと同じ決まり。section-link.ts）。
 * 読み位置は、ページが前面にある時間が合わせて数秒になってから（閲覧を数えるのと同じ）、いま読んでいる節（目次で強める節と同じく、選んだ見出しも使う）が変わるたびに残す。
 * 別のタブでログアウトして記録が消えたら（ほかの人に替わったときも）、この画面はもう残さない。
 * 案内は、リンクで移るたびに 1 回決める（SectionLinkLanding と同じく、戻る・進むでは残した状態を使う）
 */
export function ReadingResume(props: ResumeProps) {
  const { bfcacheId } = useRouter();
  return <Resume key={bfcacheId} {...props} />;
}

function Resume({ id, revision, headings, userId, linked, hasToc }: ResumeProps) {
  const t = useTranslations('ReadingResume');
  const { formatDateTime } = useNoteWords();
  const [offer, setOffer] = useState<
    (ResumeOffer & { choices: ReturnType<typeof sectionChoices> }) | null
  >(null);
  const [read, setRead] = useState<number | null>(null);
  const decided = useRef(false);
  // 案内は、記録を書き直す前に、開いたときの記録から決める
  useEffect(() => {
    if (decided.current) return;
    decided.current = true;
    const storage = readingStorage();
    // 明示のリンクで来たとき、戻る・進むなどですでに途中の位置にいるときは案内しない
    if (storage === null || linked || location.hash !== '' || window.scrollY !== 0) return;
    const now = Date.now();
    const before = lastRead(storage, userId, id, now);
    const next = resumeOffer(before, { id, revision, headings });
    setRead(before?.at ?? null);
    if (next)
      setOffer({
        ...next,
        choices: next.read?.kind === 'revised' ? sectionChoices(headings, next.read.text) : [],
      });
  }, [id, revision, headings, userId, linked]);
  // 更新されていたら、狭い画面の畳んだ目次も開いて選べるようにする。目次が開くのを待てるよう、案内を出したあとに開く
  const updated = offer?.updatedFrom != null;
  useEffect(() => {
    if (updated) openToc();
  }, [updated]);
  useEffect(() => {
    const storage = readingStorage();
    if (storage === null) return;
    const anchors = headings.map((heading) => heading.anchor);
    let frame = 0;
    let recorded: string | undefined | null = null;
    const record = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const current = measureCurrentAnchor(anchors);
        if (current === recorded) return;
        recorded = current;
        recordRead(storage, userId, { noteId: id, revision, heading: current ?? null }, Date.now());
      });
    };
    const stopWaiting = afterVisibleFor(document, READ_AFTER_MS, () => {
      record();
      window.addEventListener('scroll', record, { passive: true });
    });
    const stop = () => {
      stopWaiting();
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', record);
      window.removeEventListener('storage', onStorage);
    };
    // 別のタブでログアウトした・ほかの人に替わったら、この画面はもう残さない（前の人の記録を作り直さない）
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === storage && readingEnded(event, userId)) stop();
    };
    window.addEventListener('storage', onStorage);
    return stop;
  }, [id, revision, headings, userId]);
  if (offer === null) return null;
  const textOf = (anchor: string) =>
    headings.find((heading) => heading.anchor === anchor)?.text ?? anchor;
  const readAt = read === null ? null : formatDateTime(new Date(read).toISOString());
  const revisionsPath = `/notes/${encodeURIComponent(id)}/revisions`;
  return (
    // 題の下の操作の行に付かないよう、上を空ける（notice は上の余白を持たない）
    <div className="pt-3">
      <section aria-label={t('resume')} data-reading-resume className={`${notice} grid gap-2`}>
        {offer.updatedFrom !== null && (
          <>
            <p className="m-0 font-semibold">{t('updated')}</p>
            <p className="m-0">
              {t('revised', {
                from: offer.updatedFrom,
                to: revision,
                ...dateOf(readAt),
                toc: hasToc ? 'yes' : 'no',
              })}
            </p>
            <p className="m-0">
              {t.rich('changes', {
                from: offer.updatedFrom,
                changes: (text) => (
                  <Link
                    href={`${revisionsPath}/${revision}?from=${offer.updatedFrom}`}
                    className={textLink}
                  >
                    {text}
                  </Link>
                ),
                history: (text) => (
                  <Link href={revisionsPath} className={textLink}>
                    {text}
                  </Link>
                ),
              })}
            </p>
          </>
        )}
        {offer.read !== null && (
          <Choice landing={offer.read} choices={offer.choices} textOf={textOf} readAt={readAt} />
        )}
        <p className={`m-0 ${hint}`}>
          {t.rich('device', {
            a: (text) => (
              <Link href="/settings#reading-records" className={textLink}>
                {text}
              </Link>
            ),
          })}
        </p>
      </section>
    </div>
  );
}

/** 文言に差し込む、前回読んだ日時。分からなければ日時の部分を出さない */
const dateOf = (readAt: string | null) =>
  readAt === null ? { dated: 'no', date: '' } : { dated: 'yes', date: readAt };

/** 前回の続き。同じ版ならその節へ移るボタン、違えば更新ありと、いまの版の同じ名前の節を選べるボタン */
function Choice({
  landing,
  choices,
  textOf,
  readAt,
}: {
  landing: SectionLanding;
  choices: ReturnType<typeof sectionChoices>;
  textOf: (anchor: string) => string;
  /** 前回読んだ日時。分からなければ null */
  readAt: string | null;
}) {
  const t = useTranslations('ReadingResume');
  if (landing.kind === 'same') {
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{t('same', { heading: textOf(landing.heading), ...dateOf(readAt) })}</span>
        <Button size="small" onClick={() => landOn(landing.heading)}>
          <ArrowDownIcon />
          {t('resume')}
        </Button>
      </p>
    );
  }
  if (landing.kind === 'revised') {
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>
          {t('maybe', {
            from: landing.from,
            heading: landing.heading,
            to: landing.to,
            ...dateOf(readAt),
          })}
        </span>
        {choices.map(({ anchor, label, excerpt }) => (
          <Button key={anchor} size="small" onClick={() => landOn(anchor)}>
            <ArrowDownIcon />
            {t('goTo', { to: landing.to, text: label })}
            {excerpt && `　${excerpt}`}
          </Button>
        ))}
      </p>
    );
  }
  if (landing.kind === 'missing') {
    return (
      <p className="m-0">
        {t('missing', {
          from: landing.from,
          heading: landing.heading,
          to: landing.to,
          ...dateOf(readAt),
        })}
      </p>
    );
  }
  return null;
}
