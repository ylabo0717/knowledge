import { useTranslations } from 'next-intl';
import { card, noteList } from './styles';

/** 形だけの棒。読み込みが済むまで、来る中身のおおよその形を見せる。動きを減らす設定の人には点滅させない */
const bar = 'rounded-tag bg-dim-bg motion-safe:animate-pulse';

const paragraphs = [0, 1].map((i) => (
  <div key={i} className="mt-8 grid gap-2.5">
    <div className={`${bar} h-4 w-full`} />
    <div className={`${bar} h-4 w-full`} />
    <div className={`${bar} h-4 w-3/4`} />
  </div>
));

/** 読み込み中に見せる形。list はノートのカードの一覧、page は題と本文の段落、note は読む画面の記事（白い面の上に、真ん中にそろえた絵文字・題・書いた人と、本文の段落）、comments は読む画面のコメントの吹き出し、rows は区切り線で並べる一覧 */
const shapes = {
  list: (
    <ul className={noteList} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <li key={i} className={card}>
          <div className={`${bar} h-5 w-2/3`} />
          <div className={`${bar} mt-2 h-3.5 w-1/3`} />
        </li>
      ))}
    </ul>
  ),
  page: (
    <div aria-hidden="true">
      <div className={`${bar} h-8 w-1/2`} />
      <div className={`${bar} mt-3 h-3.5 w-1/4`} />
      {paragraphs}
    </div>
  ),
  note: (
    <div aria-hidden="true" className="surface">
      <div className="grid justify-items-center border-b border-b-border pb-6 max-sm:pb-4">
        <div className={`${bar} size-[1em] text-emoji-hero`} />
        <div className={`${bar} my-5 h-10 max-sm:my-3 w-1/2`} />
        <div className={`${bar} h-3.5 w-1/3`} />
      </div>
      {paragraphs}
    </div>
  ),
  comments: (
    <div aria-hidden="true" className="my-7 grid gap-7">
      {[0, 1].map((i) => (
        <div key={i} className="flex gap-3">
          {/* 地の上に直に置くので、bar の色では地に紛れる */}
          <div className="size-9 shrink-0 rounded-full bg-border motion-safe:animate-pulse" />
          <div className="grid w-2/3 gap-2 rounded-card border border-border bg-bg px-4 py-3">
            <div className={`${bar} h-4 w-full`} />
            <div className={`${bar} h-4 w-1/2`} />
          </div>
        </div>
      ))}
    </div>
  ),
  rows: (
    <div aria-hidden="true">
      {[0, 1].map((i) => (
        <div key={i} className="border-t border-t-border py-3">
          <div className={`${bar} h-3.5 w-1/4`} />
          <div className={`${bar} mt-2 h-4 w-3/4`} />
        </div>
      ))}
    </div>
  ),
};

/**
 * 読み込み中の表示。文字だけの「読み込み中…」の代わりに、中身の形を先に見せて、出たときに画面が跳ねないようにする。
 * 読み上げには「読み込み中」とだけ伝える
 */
export function LoadingSkeleton({ kind }: { kind: keyof typeof shapes }) {
  const t = useTranslations('Common');
  return (
    <div role="status" aria-label={t('loading')}>
      {shapes[kind]}
    </div>
  );
}
