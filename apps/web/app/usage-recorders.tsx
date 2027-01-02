'use client';

import { USAGE_SECONDS_MAX, type usageStumble } from '@knowledge/contract';
import type { InferSchemaInput } from '@orpc/contract';
import { useEffect, useRef } from 'react';
import { measureAttention } from '../lib/attention';
import { opensInThisTab } from '../lib/same-tab-click';
import type { UsageEntrance } from '../lib/usage';
import {
  newUsageId,
  noteLinkPressed,
  searchShown,
  sendUsage,
  takeEntrance,
} from '../lib/usage-recorder';
import { recordVisits } from '../lib/visit-recorder';

/**
 * 利用の記録を送る部品。どれも何も描かない
 */

/** このサービスを開いたことと、そのきっかけを送る。レイアウトに 1 つだけ置く */
export function VisitUsage() {
  useEffect(recordVisits, []);
  return null;
}

/** 画面のどこかで記事へのリンクを押したことを受け取る。レイアウトに 1 つだけ置く */
export function NoteLinkUsage() {
  useEffect(() => {
    // リンクの側の処理（ダイアログを閉じるなど）で要素がなくなる前に受け取る
    const onClick = (event: MouseEvent) => {
      if (event.button > 1 || !(event.target instanceof Element)) return;
      noteLinkPressed(event.target, opensInThisTab(event));
    };
    // auxclick は中央のボタン（新しいタブで開く）
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
    };
  }, []);
  return null;
}

/**
 * 記事を開いたことと、見ていた時間を送る。開いたときに 1 回送り、タブを離れたとき・ほかの画面へ移ったときに、同じ ID で秒数を送り直す。
 * 「戻る」で画面がそのまま戻ってきたら、前の続きとして数える
 */
export function NoteOpenUsage({ id }: { id: string }) {
  const opened = useRef<{ id: string; from: UsageEntrance; ms: number; sent: number } | null>(null);
  useEffect(() => {
    const send = (seconds: number) => {
      if (opened.current === null) return;
      const { id: openId, from } = opened.current;
      opened.current.sent = seconds;
      sendUsage({ id: openId, kind: 'note_open', noteId: id, from, seconds });
    };
    if (opened.current === null) {
      opened.current = {
        id: newUsageId(),
        from: takeEntrance(window.location.pathname),
        ms: 0,
        sent: 0,
      };
      send(0);
    }
    const open = opened.current;
    const before = open.ms;
    const report = (ms: number) => {
      open.ms = before + ms;
      const seconds = Math.min(Math.round(open.ms / 1000), USAGE_SECONDS_MAX);
      if (seconds > open.sent) send(seconds);
    };
    const stop = measureAttention(document, report);
    return () => report(stop());
  }, [id]);
  return null;
}

/** 書く画面で公開の確認を開いたことを送る。開いている間だけ置く。まだノートを作り終えていなければ（noteId が null）、作り終えたときに送る */
export function PublishCheckUsage({ noteId }: { noteId: string | null }) {
  useEffect(() => {
    if (noteId !== null) sendUsage({ id: newUsageId(), kind: 'publish_check', noteId });
  }, [noteId]);
  return null;
}

/** 検索のページに結果が出たことを送る。searchKey は検索の条件（続きの位置を除く）、results は先頭のページの件数（続きのページなら null） */
export function SearchUsage({
  searchKey,
  q,
  results,
}: {
  searchKey: string;
  q: string;
  results: number | null;
}) {
  useEffect(() => searchShown(searchKey, q, results), [searchKey, q, results]);
  return null;
}

/** 進めなかったことを知らせる画面（見つからない・表示できない）を出したことを送る */
export function StumbleUsage({ code }: { code: InferSchemaInput<typeof usageStumble> }) {
  useEffect(() => sendUsage({ id: newUsageId(), kind: 'stumble', code }), [code]);
  return null;
}
