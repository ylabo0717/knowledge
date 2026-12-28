import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { call, type Places } from './awkward-data.ts';

/** 全ページの巡回と、同じ管理者のログインを使って設定を変えずに操作するテストに付ける印。先にデータを用意する（playwright.config.ts） */
export const SWEEP_TAG = '@sweep';

// 走らせるたびに Playwright が空にするフォルダー
const file = (name: string) => fileURLToPath(new URL(`../test-results/${name}`, import.meta.url));

/** 管理者のログイン（Cookie） */
export const ADMIN_STATE = file('admin.json');
const PLACES = file('places.json');

export const savePlaces = (places: Places) => writeFileSync(PLACES, JSON.stringify(places));
export const savedPlaces = () => JSON.parse(readFileSync(PLACES, 'utf8')) as Places;

const SSO_PATH = '/admin/settings/sso';
const NO_SSO = { issuer: '', clientId: '', trustEmail: false };
/** つなげない ID プロバイダー。画面に出すだけで、ここへは移らない */
const SSO = { ...NO_SSO, issuer: 'https://idp.example.com/e2e', clientId: 'e2e' };

const ssoIssuer = async (admin: Page) =>
  (await call<{ issuer: string }>(admin, 'GET', SSO_PATH)).issuer;

/**
 * SSO を設定する。設定してあるときだけ出る画面（ログインの SSO のボタンと、連携の前にコードを入れる段）を巡回で開くため。
 * 巡回の途中で変えると、開く順番で画面が変わるので、始める前に決める。手元の DB にもう設定があれば、そのまま使う
 */
export async function useSso(admin: Page) {
  if ((await ssoIssuer(admin)) !== '') return;
  const data = { ...SSO, clientSecret: 'e2e-secret', base: NO_SSO };
  await call(admin, 'PATCH', SSO_PATH, { data });
}

/** useSso で足した設定を消す。手元の DB に前からある設定は残す */
export async function stopSso(admin: Page) {
  if ((await ssoIssuer(admin)) !== SSO.issuer) return;
  await call(admin, 'PATCH', SSO_PATH, { data: { ...NO_SSO, base: SSO } });
}
