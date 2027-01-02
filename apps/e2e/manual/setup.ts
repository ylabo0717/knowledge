import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type FullConfig, type Page } from '@playwright/test';
import { call } from '../tests/awkward-data.ts';
import { requestCode, watchPagesIn } from '../tests/people.ts';
import { samples } from './samples.ts';

interface MailSettings {
  host: string;
  managedByEnv: boolean;
}
interface LoginSettings {
  emailDomains: string[];
  managedByEnv: string[];
}

/** ログインしたあとの Cookie を置くファイル。置き場所は、撮影のプロセスに環境変数で伝える */
export const sessionFile = (address: string) =>
  join(process.env.MANUAL_SESSIONS ?? '', `${address}.json`);

/** コードでログインし、前のセッションは消えるので、あとの撮影には新しい Cookie を渡す */
export async function signIn(page: Page, address: string, path = '/login') {
  await page.goto(path);
  await (await requestCode(page, address))();
  await page.waitForURL((url) => url.pathname !== '/login');
  await page.context().storageState({ path: sessionFile(address) });
}

/**
 * メールとログインを、撮る前に管理画面と同じ API で設定する。環境変数で決めてあると、設定の画面に入力欄が出ず、撮れない。
 * まだメールを送れないので、最初の管理者はサーバーで発行するリンクでログインする。
 * 続けて、写る人をログインさせておく。1 人に送れるコードの数には上限があるので、ページごとにはログインし直さない
 */
export default async function setup({ projects: [project] }: FullConfig) {
  const { baseURL, locale, launchOptions } = project?.use ?? {};
  const sessions = mkdtempSync(join(tmpdir(), 'manual-'));
  process.env.MANUAL_SESSIONS = sessions;
  // ログインしたままの Cookie を手元に残さない。準備の途中で失敗しても消す
  process.on('exit', () => rmSync(sessions, { recursive: true }));
  const admin = samples.ja.admin.address;
  const issued = execFileSync(
    'pnpm',
    ['--silent', '--filter', '@knowledge/api', 'exec', 'tsx', 'src/login-link.ts', admin],
    { encoding: 'utf8' },
  );
  const browser = await chromium.launch(launchOptions);
  watchPagesIn(browser);
  try {
    const page = await browser.newPage({ baseURL, locale });
    await page.goto(issued.split('\n')[0] ?? '');
    await page.getByRole('button', { name: 'ログイン' }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));

    const mail = await call<MailSettings>(page, 'GET', '/admin/settings/mail');
    const login = await call<LoginSettings>(page, 'GET', '/admin/settings/login');
    if (mail.managedByEnv || login.managedByEnv.length > 0) {
      throw new Error(
        'メールかログインの設定が環境変数で決まっている。VERIFY_SMTP_URL= と VERIFY_LOGIN_EMAIL_DOMAINS= を付けて起動し直す',
      );
    }
    await call(page, 'PATCH', '/admin/settings/mail', {
      data: {
        base: mail,
        host: 'localhost',
        port: 1025,
        security: 'opportunistic',
        username: '',
        fromAddress: 'knowledge@example.com',
        fromName: 'Knowledge',
      },
    });
    await call(page, 'PATCH', '/admin/settings/login', {
      data: { base: login, emailDomains: ['example.com'], requireApproval: false, emailGuide: '' },
    });
    await page.context().storageState({ path: sessionFile(admin) });

    const people = Object.values(samples).flatMap((sample) => [
      sample.reader,
      sample.writer,
      sample.member,
    ]);
    await Promise.all(
      people.map(async ({ name, address }) => {
        const person = await browser.newPage({ baseURL, locale });
        await signIn(person, address);
        await call(person, 'PATCH', '/me', {
          data: {
            baseDisplayName: (await call<{ displayName: string }>(person, 'GET', '/me'))
              .displayName,
            displayName: name,
          },
        });
      }),
    );
  } finally {
    await browser.close();
  }
}
