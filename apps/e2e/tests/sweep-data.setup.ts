import { fillWithAwkwardData } from './awkward-data.ts';
import { signInAsAdmin, test } from './people.ts';
import { ADMIN_STATE, savePlaces } from './sweep-data.ts';

test('全ページの巡回のデータを用意する', async ({ page, reader }) => {
  await signInAsAdmin(page);
  savePlaces(await fillWithAwkwardData(page, reader));
  await page.context().storageState({ path: ADMIN_STATE });
});
