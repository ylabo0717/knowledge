import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { forPage, serverApi } from '../../../../lib/api-server';
import { findTodayNote, TODAY_NOTE_PATH } from '../../../../lib/own-notes';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';

/**
 * 今日のメモへ移る（findTodayNote。開いただけでは作らない）。画面の中のリンクは、押したときに自分で行き先を調べるので、ここを通らない
 */
export default function TodayNotePage() {
  return (
    <main>
      <SkeletonWhenSlow kind="page" content={TodayNote()} />
    </main>
  );
}

async function TodayNote(): Promise<never> {
  // 日付は、組み立てたときではなく開いたときのもの
  await connection();
  const api = await serverApi();
  // getTimeZone は読めないと初期値を返す。違う時間帯の日のメモに書かせないよう、ここでは API から読み、読めなければ失敗にする
  const { timeZone } = await forPage(TODAY_NOTE_PATH, api.me.get());
  redirect(await forPage(TODAY_NOTE_PATH, findTodayNote(api, new Date(), timeZone)));
}
