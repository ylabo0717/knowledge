import { safe } from '@orpc/client';
import { browserApi } from './api';
import { writerSignedIn } from './signed-in';

/** いまログインしている人を読み直して覚える（lib/signed-in.ts）。読めなければ、分かっていることを変えない */
export async function refreshSignedIn(): Promise<void> {
  const { data } = await safe(browserApi.me.get());
  if (data !== undefined) writerSignedIn(data.id, true);
}
