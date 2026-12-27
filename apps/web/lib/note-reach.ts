import type { Words } from '../i18n/words';
import type { NoteInsight } from './api';

/** 「N 人に読まれました」。自分のノートの読む画面と一覧で使う */
export function readBy(readers: number, t: Words<'NoteReach'>): string {
  return t('readers', { readers });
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
    aiReferences,
  }: Pick<NoteInsight, 'readers' | 'readersToday' | 'aiReferences'>,
  t: Words<'NoteReach'>,
): { readers: string | null; details: string[] } | null {
  const details = [
    readersToday > 0 && t('readersToday', { readersToday }),
    aiReferences > 0 && t('aiReferences', { aiReferences }),
  ].filter((text) => text !== false);
  if (readers === 0 && details.length === 0) return null;
  return { readers: readers === 0 ? null : readBy(readers, t), details };
}
