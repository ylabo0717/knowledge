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
  redirect(await forPage(TODAY_NOTE_PATH, findTodayNote(await serverApi(), new Date())));
}
