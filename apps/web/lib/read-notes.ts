import { browserApi } from './api';
import { createSharedToggles } from './shared-toggles';

/**
 * 画面（タブ）に 1 つの、読んで既読になったノートの状態。Next.js は前の画面を隠して残すので、
 * 「戻る」で開く未読の一覧から、読んだノートを消すのに使う（app/reread-after-reading.tsx）
 */
export const noteReads = createSharedToggles();

/** id のノートを読んだことを API に記録し、済んだら既読として覚える。5 秒ちょうどに戻って、一覧に移ったあとで済むこともある */
export async function recordRead(id: string): Promise<void> {
  await noteReads.send(id, true, async () => {
    await browserApi.notes.recordView({ params: { id }, body: {} });
    return true;
  });
}
