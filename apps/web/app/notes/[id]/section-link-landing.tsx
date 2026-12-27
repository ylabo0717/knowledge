'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { browserApi, type Note } from '../../../lib/api';
import { readBodyText } from '../../../lib/body-quote';
import {
  parseSearchOrigin,
  recheckedHeading,
  revisionTextPath,
  SEARCH_ORIGIN_KEY,
  type SectionLanding,
  type SectionLink,
  sectionLanding,
} from '../../../lib/section-link';
import { headingLabels } from '../../../lib/toc';
import { alert, textLink } from '../../styles';
import { openToc, selectHeading } from './note-toc';

/** 確かめ直すときに読む検索の件数。書いた人で絞るので、ふつうはこのノートが最初のページに入る */
const RECHECK_LIMIT = 100;

/** 移らずに本文の上で知らせること。lost は、検索から来て確かめ直したが、どの節か分からなかったとき */
type Notice =
  | (Extract<SectionLanding, { kind: 'revised' }> & {
      choices: ReturnType<typeof sectionChoices>;
    })
  | Extract<SectionLanding, { kind: 'missing' }>
  | { kind: 'lost'; back: string };

export function sectionChoices(headings: Note['headings'], name: string) {
  const candidates = headings.filter((h) => h.text === name);
  const names = headingLabels(candidates.map((h) => h.text));
  return candidates.map(({ anchor, text }, i) => ({
    anchor,
    label: names[i] ?? text,
    excerpt: candidates.length > 1 ? sectionExcerpt(anchor) : '',
  }));
}

function sectionExcerpt(anchor: string) {
  const heading = document.getElementById(anchor);
  if (!heading?.closest('.note-body[data-heading-links]')) return '';
  let next = heading.nextElementSibling;
  while (next && !next.matches('h1,h2,h3,h4,h5,h6,section[data-footnotes],.note-connections')) {
    if (!next.matches('.section-connections,details,[hidden]')) {
      const text = readBodyText(next).text.trim();
      if (text) return text.slice(0, 80);
    }
    next = next.nextElementSibling;
  }
  return '';
}

/**
 * 節へのリンク（最新のこの節のリンク /notes/{ID}?revision=&heading=）で着いたときの扱い。見出しからコピーしたリンクも、
 * 検索の結果の「該当箇所へ」も同じリンクで、どうするかは sectionLanding が 1 か所で決める。
 * 同じ版でその節があれば、その節へ移り、見出しを少しの間だけ塗って、キーボードのフォーカスを見出しに置く。
 * リンクに # を付けていないので、ブラウザーは自分では移らない。
 * 検索から来て版が違えば、古い節へは移らず、書いた人で絞って同じ言葉と一致のしかたで検索し直し、いまの版で一致した節へ移る。
 * それ以外で版が違うか、いまの版にその節がなければ（確かめ直して分からなかったときも）、移らずに本文の上で知らせ、
 * 目次から選ばせる（狭い画面の畳んだ目次は開く）。版が違うときに同じアンカーの節へ黙って移ると、
 * 前に同じ名前の見出しを足したときに別の節を見せてしまうため。
 * どうするかは、リンクで移るたびに 1 回決める。cacheComponents では移る前のページを部品ごと残し（Activity）、
 * 同じノートへまた移ると同じ部品を使い回すので、新しく移るたび（push・replace）に作り直し、戻る・進むでは残した状態を使う
 */
export function SectionLinkLanding(props: LandingProps) {
  const { bfcacheId } = useRouter();
  return <Landing key={bfcacheId} {...props} />;
}

interface LandingProps {
  id: string;
  /** 出している公開中の版の番号 */
  revision: number;
  headings: Note['headings'];
  /** 書いた人のユーザー名 */
  author: string;
  link: SectionLink;
  hasToc: boolean;
}

/**
 * 1 回の移動での着地。公開範囲の切り替えなどで画面を読み直すと（router.refresh）、中身が同じ見出しも別の配列で届くが、
 * 同じ版なら決め直さない。確かめ直しを終えてタブの記録を消したあとなので、決め直すと誤って知らせてしまう。
 * 読み直して新しい版が届いたら、その版で決め直す
 */
function Landing({ id, revision, headings, author, link, hasToc }: LandingProps) {
  const t = useTranslations('SectionLink');
  const [notice, setNotice] = useState<Notice | null>(null);
  /** 着いた所を決め終えた版とリンク（ノート・出している版・リンクの版・見出し）。同じなら決め直さない */
  const decided = useRef<string | null>(null);
  const { revision: linkRevision, heading: linkHeading } = link;
  useEffect(() => {
    const key = JSON.stringify([id, revision, linkRevision, linkHeading]);
    if (decided.current === key) return;
    const landing = sectionLanding(
      { revision: linkRevision, heading: linkHeading },
      { id, revision, headings },
      readSearchOrigin(),
    );
    if (landing.kind !== 'recheck') {
      decided.current = key;
      // 検索から残したものは、着いた所が決まったら捨てる（確かめ直す間は残し、途中で離れても同じリンクで戻れば確かめ直せる）
      forgetSearchOrigin();
      if (landing.kind === 'same') {
        // URL に # があれば（ページの中で移ってから読み込み直したなど）そちらを優先し、読む人がもう送っていれば移らない
        if (location.hash === '' && window.scrollY === 0) landOn(landing.heading);
      } else if (landing.kind === 'revised') {
        setNotice({ ...landing, choices: sectionChoices(headings, landing.text) });
      } else {
        setNotice(landing);
      }
      return;
    }
    let active = true;
    browserApi
      .search({ q: landing.q, match: landing.match, author, limit: RECHECK_LIMIT })
      .then(
        (page) =>
          recheckedHeading(
            page.results.find((result) => result.id === id),
            revision,
          ),
        () => null,
      )
      .then((anchor) => {
        if (!active) return;
        decided.current = key;
        forgetSearchOrigin();
        if (anchor !== null && landOn(anchor)) return;
        setNotice({ kind: 'lost', back: landing.back });
      });
    return () => {
      active = false;
    };
  }, [id, revision, headings, author, linkRevision, linkHeading]);
  // 知らせるときは、狭い画面の畳んだ目次も開いて選べるようにする
  useEffect(() => {
    if (notice !== null) openToc();
  }, [notice]);
  if (notice === null) return null;
  const history = (text: ReactNode) => (
    <Link href={`/notes/${encodeURIComponent(id)}/revisions`} className={textLink}>
      {text}
    </Link>
  );
  return (
    <div role="status" data-section-link className={`${alert} my-4 grid gap-2`}>
      {notice.kind === 'lost' ? (
        <p className="m-0">
          {t.rich(hasToc ? 'lost' : 'lostWithoutToc', {
            a: (text) => (
              <Link href={notice.back} className={textLink}>
                {text}
              </Link>
            ),
          })}
        </p>
      ) : notice.kind === 'revised' ? (
        <>
          <p className="m-0">
            {t('revised', { from: notice.from, heading: notice.heading, to: notice.to })}
          </p>
          <Link className={textLink} href={revisionTextPath(id, notice.from)}>
            {t('original', { from: notice.from })}
          </Link>
          {notice.choices.map(({ anchor, label, excerpt }) => (
            <a key={anchor} href={`#${anchor}`}>
              {t('goTo', { to: notice.to, text: label })}
              {excerpt && `　${excerpt}`}
            </a>
          ))}
          <p className="m-0">{t.rich(hasToc ? 'choose' : 'history', { a: history })}</p>
        </>
      ) : (
        <>
          <p className="m-0">
            {t(notice.from === notice.to ? 'missing' : 'missingFrom', {
              from: notice.from,
              heading: notice.heading,
              to: notice.to,
              toc: hasToc ? 'yes' : 'no',
            })}
          </p>
          <p className="m-0">{t.rich('changes', { a: history })}</p>
        </>
      )}
    </div>
  );
}

function readSearchOrigin() {
  try {
    return parseSearchOrigin(sessionStorage.getItem(SEARCH_ORIGIN_KEY));
  } catch {
    return null;
  }
}

function forgetSearchOrigin() {
  try {
    sessionStorage.removeItem(SEARCH_ORIGIN_KEY);
  } catch {
    // 読めなかったのなら、残ってもいない
  }
}

/**
 * anchor の見出しへ移り、着いたことを見せてフォーカスを置く。見出しがページになければ何もせず false。
 * 移った見出しは読む人が選んだ見出しにし（selectHeading）、本文の終わりの短い節でも目次と読み位置の記録がその節にする
 */
export function landOn(anchor: string): boolean {
  const heading = document.getElementById(anchor);
  if (!heading) return false;
  selectHeading(anchor);
  showLanded(heading);
  return true;
}

/** リンクで着いた要素（見出し・コメント）へ移り、着いたことを見せてフォーカスを置く */
export function showLanded(element: HTMLElement): void {
  element.scrollIntoView();
  // ふだんはフォーカスを受けないので、移った先として受けられるようにする（Tab で止まる所は増やさない）
  element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
  // 少しの間だけ塗る（globals.css の [data-landed]）。塗り終えたら外す。
  // 途中で取り消されたとき（着いてすぐコメントの「編集」を開いたときなど）も外す。残すと、閉じたときにもう一度光る
  element.setAttribute('data-landed', '');
  const clear = () => element.removeAttribute('data-landed');
  element.addEventListener('animationend', clear, { once: true });
  element.addEventListener('animationcancel', clear, { once: true });
}
