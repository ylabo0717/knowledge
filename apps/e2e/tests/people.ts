import {
  type APIRequestContext,
  type Browser,
  test as base,
  expect,
  type Page,
} from '@playwright/test';
import { recordBrowserRequest } from '../outbound.ts';

const MAILPIT = 'http://localhost:8025/api/v1';

/** address に届いたログインのコードのメールの ID。新しいものが先。ほかのテストが公開したノートの知らせも届くので、題で分ける */
async function codeMailsTo(request: APIRequestContext, address: string): Promise<string[]> {
  const search = await request.get(`${MAILPIT}/search`, {
    params: { query: `to:${address} subject:ログインコード` },
  });
  const { messages } = (await search.json()) as { messages: { ID: string }[] };
  return messages.map(({ ID }) => ID);
}

/** address に届いたログインのコード。old（送る前からあったメール）のほかに届くまで待つ */
async function loginCode(
  request: APIRequestContext,
  address: string,
  old: string[],
): Promise<string> {
  let code: string | undefined;
  await expect(async () => {
    const id = (await codeMailsTo(request, address)).find((mail) => !old.includes(mail));
    const mail = await request.get(`${MAILPIT}/message/${id}`);
    const { Text } = (await mail.json()) as { Text: string };
    code = /ログインコードは (\d{6})/.exec(Text)?.[1];
    expect(code).toBeDefined();
  }).toPass();
  return code as string;
}

/** ログインの画面でアドレスを送り、コードを入れる段まで進む。返した関数を呼ぶと、届いたコードを入れてログインする */
export async function requestCode(page: Page, address: string): Promise<() => Promise<void>> {
  const old = await codeMailsTo(page.request, address);
  await page.getByRole('textbox', { name: 'メールアドレス' }).fill(address);
  await page.getByRole('button', { name: 'コードを送る' }).click();
  const code = page.getByRole('textbox', { name: 'コード' });
  await expect(code).toBeVisible();
  // 6 桁を入れると、ボタンを押さなくても送られる
  return async () => code.fill(await loginCode(page.request, address, old));
}

const start = (page: Page) => page.getByRole('button', { name: 'はじめる' });

/** ログインの画面から、初めての人としてログインし、表示名を決めるまで */
export async function signUp(page: Page) {
  const enterCode = await requestCode(page, `${unique('e2e')}@example.com`);
  await enterCode();
  await start(page).click();
}

/** 初めての人としてログインし、トップに着くまで */
export async function signUpToTop(page: Page) {
  await page.goto('/login');
  await signUp(page);
  await page.waitForURL('/');
}

/** 管理者としてログインし、トップに着くまで。前に走らせたときに表示名を決めていれば、はじめの画面は出ない */
export async function signInAsAdmin(page: Page) {
  const [address = ''] = (process.env.ADMIN_EMAILS ?? '').split(',');
  await page.goto('/login');
  const enterCode = await requestCode(page, address);
  await enterCode();
  await page.waitForURL((url) => url.pathname !== '/login');
  if (new URL(page.url()).pathname === '/welcome') await start(page).click();
  await page.waitForURL('/');
}

/** 画面の言語を選んだことにする。画面の「English」「日本語」で選んだときに残る Cookie を置く */
export async function chooseLocale(page: Page, locale: 'ja' | 'en') {
  await page
    .context()
    .addCookies([{ name: 'knowledge-locale', value: locale, domain: 'localhost', path: '/' }]);
}

/** ほかのテストや前に走らせたときのデータと重ならない名前 */
export const unique = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;

/** ページのボタンが動き出すまで待つ。本文（.note-body）とエディター（.cm-editor）の中のボタンは React が作らないので、待たない */
const buttonsReady = (page: Page) =>
  page.waitForFunction(
    () =>
      [...document.querySelectorAll('button')].every(
        (button) =>
          button.closest('.note-body, .cm-editor') !== null ||
          Object.keys(button).some((key) => key.startsWith('__reactProps$')),
      ),
    undefined,
    // 動き出さないとき、テストの上限より先に、ここで待っていたと分かる形で落とす
    { timeout: 30_000 },
  );

/**
 * page を開いたとき、読み直したとき、移った先の URL を待つときに、ボタンが動き出すまで待つようにする。
 * 初期 HTML のボタンは、JavaScript が動き出す（React が印を付ける）まで押しても何も起きず、遅い機械では押した操作が消える
 */
function waitForButtons(page: Page) {
  const thenReady =
    <A extends unknown[], R>(open: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      const response = await open(...args);
      await buttonsReady(page);
      return response;
    };
  page.goto = thenReady(page.goto.bind(page));
  page.reload = thenReady(page.reload.bind(page));
  // ログインや初回の画面は location.replace で次のページを読み込む
  page.waitForURL = thenReady(page.waitForURL.bind(page));
}

/**
 * path を開き、画面の時計を time で止める。進めるのはテスト（page.clock の fastForward と resume）。
 * 止めるのは開き終えてから。遅い機械では、あとから届いた中身を React が requestAnimationFrame と setTimeout で画面に出すので、
 * 先に止めると、いつまでも出ない
 */
export async function openAt(page: Page, path: string, time: Date) {
  await page.clock.install({ time: new Date(time.getTime() - 30 * 60_000) });
  await page.goto(path);
  await page.clock.pauseAt(time);
}

/** browser でこれから開くすべてのタブで、ボタンが動き出すまで待ち、外への要求を書き残すようにする */
export const watchPagesIn = (browser: Browser) =>
  browser.on('context', (context) => {
    context.on('page', (page) => {
      waitForButtons(page);
      // WebSocket は request では届かない
      page.on('websocket', (socket) => recordBrowserRequest(socket.url()));
    });
    context.on('request', (request) => recordBrowserRequest(request.url()));
  });

/** ログイン済みの 2 人。writer が書き、reader が別のブラウザーで読む */
export const test = base.extend<{ writer: Page; reader: Page }>({
  browser: [
    async ({ browser }, use) => {
      watchPagesIn(browser);
      await use(browser);
    },
    { scope: 'worker' },
  ],
  writer: async ({ page }, use) => {
    await signUpToTop(page);
    await use(page);
  },
  reader: async ({ browser, contextOptions }, use) => {
    const context = await browser.newContext(contextOptions);
    const page = await context.newPage();
    await signUpToTop(page);
    await use(page);
    await context.close();
  },
});
export { expect };
