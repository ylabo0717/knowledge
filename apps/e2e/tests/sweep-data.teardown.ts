import { signInAsAdmin, test } from './people.ts';
import { stopSso } from './sweep-data.ts';

test('巡回のために入れた SSO の設定を消す', async ({ page }) => {
  // 設定を変えるには、最近のログインが要る。巡回が長くかかっても消せるよう、ログインし直す
  await signInAsAdmin(page);
  await stopSso(page);
});
