import { fillWithAwkwardData } from './awkward-data.ts';
import { signInAsAdmin, test } from './people.ts';
import { ADMIN_STATE, savePlaces, useSso } from './sweep-data.ts';

test('全ページの巡回のデータを用意する', async ({ page, reader }) => {
  await signInAsAdmin(page);
  await useSso(page);
  const places = await fillWithAwkwardData(page, reader);
  // 保存先のフォルダーがなければ、ここで作られる
  await page.context().storageState({ path: ADMIN_STATE });
  savePlaces(places);
});
