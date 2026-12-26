import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import { ownNotesPath, ownNotesQuery } from '../../lib/own-notes';

/** 前にあった下書きの一覧の URL。ブックマークや履歴から開いた人を、一覧をまとめた先の自分のノートへ移す */
export function GET(request: NextRequest) {
  const { q, match } = ownNotesQuery(Object.fromEntries(request.nextUrl.searchParams));
  redirect(ownNotesPath({ state: 'all', q, match }));
}
