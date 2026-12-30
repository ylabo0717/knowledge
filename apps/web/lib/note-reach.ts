import type { Words } from '../i18n/words';
import type { NoteInsight } from './api';

/** 「N 人に計 M 回読まれました」。読み返した人がいなければ、人数と同じ回数は出さない。自分のノートの読む画面と一覧で使う */
export function readBy(
  { readers, views }: Pick<NoteInsight, 'readers' | 'views'>,
  t: Words<'NoteReach'>,
): string {
  return views > readers ? t('reread', { readers, views }) : t('readers', { readers });
}

/**
 * 自分のノートの読む画面に出す、読まれたことの文。0 の数は出さず、すべて 0 なら null。
 * readers が主な文で、まだだれも読んでいなければ null（AI の参照だけがあるとき）。
 * いいねと、このノートへのリンクの数は、同じ画面のいいねのボタンとコメントの見出しの横に出ているので、ここには出さない
 */
export function noteReach(
  {
    readers,
    readersToday,
    views,
    aiReferences,
  }: Pick<NoteInsight, 'readers' | 'readersToday' | 'views' | 'aiReferences'>,
  t: Words<'NoteReach'>,
): { readers: string | null; details: string[] } | null {
  const details = [
    readersToday > 0 && t('readersToday', { readersToday }),
    aiReferences > 0 && t('aiReferences', { aiReferences }),
  ].filter((text) => text !== false);
  if (readers === 0 && details.length === 0) return null;
  return { readers: readers === 0 ? null : readBy({ readers, views }, t), details };
}
