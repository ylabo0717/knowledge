import type { Locator, Page, Route } from '@playwright/test';
import { attachHtml, call, draft, PDF, published, trashDraft } from './awkward-data.ts';
import { rivalPrimaries } from './design.ts';
import { overflowing, overflowingPanels } from './layout.ts';
import { expect, signUpToTop, test, unique } from './people.ts';

const saved = (page: Page) => page.getByRole('status').filter({ hasText: /^保存済み/ });

/** 編集画面を開き、公開範囲のダイアログを開く。選択肢を返す */
async function openVisibility(page: Page, path: string) {
  await page.goto(`${path}/edit`);
  await page.getByRole('button', { name: '公開範囲' }).click();
  return page.getByRole('dialog').getByRole('radiogroup', { name: '公開範囲' });
}

/** url への要求を release するまで止める。held は、最初の 1 件が止まったら終わる。いくつもの url を同時に止められる */
async function holdRequests(page: Page, url: string) {
  const first = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    first.resolve();
    await gate.promise;
    await route.continue();
  });
  return { held: first.promise, release: gate.resolve };
}

/** 新しいノートを書き、保存されるのを待つ。ノートの読む画面のパスを返す */
async function write(page: Page, title: string, body: string): Promise<string> {
  await page.goto('/notes/new');
  await page.getByRole('textbox', { name: 'タイトル' }).fill(title);
  await page.getByRole('textbox', { name: '本文' }).click();
  // WebKit では行頭の描き直し中に次の文字を送ると、最初の文字が末尾に回ることがある。
  // 公開や編集の前提になる原稿は、確定した文字列として一度に入れる。
  await page.keyboard.insertText(body);
  await page.waitForURL(/\/notes\/[^/]+\/edit$/);
  await expect(saved(page)).toBeVisible();
  const path = new URL(page.url()).pathname.replace(/\/edit$/, '');
  const draft = await call<{ markdown: string }>(page, 'GET', `${path}/draft`);
  expect(draft.markdown).toBe(body);
  return path;
}

/** 公開の確認を開いて公開し、書く画面に戻る。open は確認を開くボタンの名前 */
async function publish(page: Page, open: '公開設定へ' | '変更を確認') {
  await page.getByRole('button', { name: open }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '全員に公開' }).click();
  await page.getByRole('button', { name: '編集を続ける' }).click();
}

/** 見えている要素の、画面の中の位置 */
async function boxOf(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate((element) => {
    const { top, right, bottom, left } = element.getBoundingClientRect();
    return { top, right, bottom, left };
  });
}

test('用語を後から公開したときだけ、索引の新規作成リンクを読み替える', async ({
  writer,
  reader,
}) => {
  const title = unique('荷揃率');
  const index = await published(writer, { title: unique('索引'), markdown: `[[${title}]]` });
  await reader.goto(`/notes/${index}`);
  const article = reader.getByRole('article');
  await expect(article.getByRole('link', { name: /新規作成/ })).toBeVisible();
  const target = await published(writer, { title, markdown: '定義' });
  await reader.reload();
  await expect(article.getByRole('link', { name: title, exact: true })).toHaveAttribute(
    'href',
    `/notes/${target}`,
  );
  await published(writer, { title, markdown: '別の定義' });
  await reader.reload();
  await expect(article.getByRole('link', { name: new RegExp(`${title} #`) })).toHaveCount(2);
});

test('非公開とゴミ箱のリンクに同じ案内を出し、戻したリンクは点検に残さない', async ({
  writer,
  reader,
}) => {
  const title = unique('点検用語');
  const target = await published(writer, { title, markdown: '定義' });
  const index = await published(writer, {
    title: unique('リンク点検'),
    markdown: `[[${title}]] と [用語](/notes/${target})`,
  });
  await trashDraft(writer, target);
  await reader.goto(`/notes/${index}`);
  const missing = reader.getByRole('article').getByRole('link', { name: /現在開けません/ });
  const original = reader.getByRole('article').locator(`a[href="/notes/${target}"]`);
  await expect(missing).toHaveCount(2);
  await expect(original).toHaveCount(0);
  await expect(missing.last()).toHaveAttribute(
    'href',
    new RegExp(`^/search[?]q=${encodeURIComponent('用語')}(&|$)`),
  );
  await writer.goto(`/notes/${index}`);
  const check = writer.getByText('確認が必要なリンク 2 件');
  await expect(check).toBeVisible();
  await call(writer, 'POST', `/notes/${target}/restore`, { data: { trashGeneration: 1 } });
  await writer.reload();
  await expect(check).toHaveCount(0);
  await reader.reload();
  await expect(original).toHaveCount(2);
  await call(writer, 'PUT', `/notes/${target}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  await reader.reload();
  await expect(missing).toHaveCount(2);
  await expect(original).toHaveCount(0);
});

test('同名のノートは手入力で決めず、全文を別のタブで確かめた番号のリンクを公開する', async ({
  writer,
  reader,
}) => {
  const title = unique('製造用語');
  const introduction = '共通の書き出しです。'.repeat(50);
  const target = await published(writer, { title, markdown: `${introduction}成形の定義` });
  const other = await published(writer, { title, markdown: `${introduction}研磨の定義` });
  const { number } = await call<{ number: number }>(writer, 'GET', `/notes/${target}`);
  const second = await call<{ number: number }>(writer, 'GET', `/notes/${other}`);
  const path = await write(writer, unique('用語の索引'), `[[${title}]]`);
  const open = writer.getByRole('button', { name: '公開設定へ' });
  const dialog = writer.getByRole('dialog');
  const preview = dialog.getByRole('region', { name: '公開したときの見た目' });
  const pending = Promise.withResolvers<Route>();
  await writer.route('**/api/v1/preview', (route) => pending.resolve(route), { times: 1 });
  await open.click();
  const route = await pending.promise;
  const publish = dialog.getByRole('button', { name: '全員に公開' });
  await expect(publish).toBeDisabled();
  await route.abort();
  const retry = dialog.getByRole('button', { name: '本文を再確認' });
  await expect(retry).toBeVisible();
  await expect(publish).toBeDisabled();
  await retry.click();
  await expect(dialog).toContainText(`${title}のリンク先を選んでください`);
  await expect(preview.getByRole('link', { name: title })).toHaveCount(0);
  await expect(publish).toBeEnabled();
  await writer.keyboard.press('Escape');

  const body = writer.getByRole('textbox', { name: '本文' });
  await writer.setViewportSize({ width: 320, height: 800 });
  const label = `#${number} ${title}`;
  const candidate = writer.getByRole('option', { name: label });
  // 索引に両方が載るまで検索し直す
  await expect(async () => {
    await body.press('ControlOrMeta+a');
    await writer.keyboard.insertText(`[[${title}`);
    await expect(candidate).toBeVisible({ timeout: 1000 });
    await expect(writer.getByRole('option', { name: `#${second.number} ${title}` })).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
  const tab = writer.context().waitForEvent('page');
  await candidate.getByTitle(/全文を別のタブで開く/).click();
  const full = await tab;
  await expect(full).toHaveURL(`/notes/${target}`);
  await expect(full.getByRole('article')).toContainText('成形の定義');
  await full.close();
  await expect(body).toHaveText(`[[${title}`);
  const selected = writer.getByRole('option', { selected: true });
  await expect(selected).toBeVisible();
  if (!(await selected.textContent())?.includes(label)) await body.press('ArrowDown');
  await expect(selected).toContainText(label);
  const byKey = writer.context().waitForEvent('page');
  await body.press('Alt+Enter');
  const opened = await byKey;
  await expect(opened).toHaveURL(`/notes/${target}`);
  await opened.close();
  await expect(body).toHaveText(`[[${title}`);
  await expect(selected).toContainText(label);
  await body.press('Enter');
  await expect(saved(writer)).toBeVisible();
  await open.click();
  await expect(preview.getByRole('link', { name: title })).toHaveAttribute(
    'href',
    `/notes/${target}`,
  );
  await dialog.getByRole('button', { name: '全員に公開' }).click();
  await expect(dialog.getByRole('link', { name: '公開したノートを読む' })).toBeVisible();
  await reader.goto(path);
  await reader.getByRole('article').getByRole('link', { name: title }).click();
  await expect(reader).toHaveURL(`/notes/${target}`);
});

test('公開したノートを、ほかの人が読める', async ({ writer, reader }) => {
  const title = unique('公開するノート');
  const path = await write(
    writer,
    title,
    '# 使い方\n読んでほしい本文です。\n# 注意\n気をつけることです。',
  );
  await publish(writer, '公開設定へ');

  await reader.goto(path);
  await expect(reader.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  // 絵文字を付けていないノートでも、題の上に既定の絵文字を出す
  await expect(reader.getByRole('main').getByText('📝', { exact: true })).toBeVisible();
  // 広い画面で目次（見出しが 2 つ以上）があれば、目次の下にだけ出す
  await expect(reader.getByRole('button', { name: '表示を調整' })).toHaveCount(1);
  await expect(reader.getByRole('article')).toContainText('読んでほしい本文です。');
  await expect(reader).toHaveTitle(`${title} | knowledge`);

  // ロゴの左端は記事の面の左端にそろえる。目次を面の右の外に置く幅でも、置かない幅でも同じ
  const size = reader.viewportSize();
  if (size === null) throw new Error('画面の大きさがない');
  for (const width of [1440, 1100]) {
    await reader.setViewportSize({ ...size, width });
    const logo = await boxOf(reader.getByRole('banner').getByRole('link', { name: 'knowledge' }));
    expect(logo.left).toBe((await boxOf(reader.locator('main .surface'))).left);
  }
  await reader.setViewportSize(size);
  // 「書く」は自分のメニューの右に置く
  const writeLink = await boxOf(reader.getByRole('banner').getByRole('link', { name: '書く' }));
  const menuButton = await boxOf(
    reader.getByRole('banner').getByRole('button', { name: /^メニュー/ }),
  );
  expect(menuButton.right).toBeLessThan(writeLink.left);

  // コメントは記事の面の下に置き、自分のものは右に、ほかの人のものは左に寄せる
  const { url } = await attachHtml(writer, 'report.html');
  await Promise.all([
    call(writer, 'POST', `${path}/comments`, { data: { body: '書いた人から' } }),
    call(writer, 'POST', `${path}/comments`, { data: { body: `[report.html](${url})` } }),
    call(reader, 'POST', `${path}/comments`, { data: { body: '読んだ人から' } }),
    call(writer, 'PUT', `${path}/status`, { data: { status: 'outdated' } }),
  ]);
  await reader.reload();
  const area = await boxOf(reader.getByRole('region', { name: 'コメント' }));
  expect(area.top).toBeGreaterThanOrEqual((await boxOf(reader.locator('main .surface'))).bottom);
  const theirs = await boxOf(reader.getByText('書いた人から'));
  expect(theirs.left - area.left).toBeLessThan(area.right - theirs.right);
  const mine = await boxOf(reader.getByText('読んだ人から'));
  expect(mine.left - area.left).toBeGreaterThan(area.right - mine.right);
  // その場に表示する HTML は、吹き出しの中でも縮めず、欄の幅の大半を使う
  const embed = await boxOf(reader.getByRole('region', { name: 'コメント' }).locator('iframe'));
  expect(embed.right - embed.left).toBeGreaterThan((area.right - area.left) * 0.75);

  // 印刷では、題と本文と、情報が古いという知らせだけを残し、ヘッダーとコメントの欄を出さない
  const header = reader.getByRole('banner');
  const comments = reader.getByRole('region', { name: 'コメント' });
  await expect(header).toBeVisible();
  await expect(comments).toBeVisible();
  await reader.emulateMedia({ media: 'print' });
  await expect(header).toBeHidden();
  await expect(comments).toBeHidden();
  await expect(reader.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  await expect(reader.getByText('読んでほしい本文です。')).toBeVisible();
  await expect(reader.getByRole('note')).toBeVisible();
  await expect(reader.getByRole('main').getByText('📝', { exact: true })).toBeHidden();
});

// Cookie のパスと履歴の書き換えの関わりは本物のブラウザーでしか再現しないので、ここで確かめる
test('トップからリンクで開いたノートでも、本文の表示を調整でき、読み込み直しても残る', async ({
  writer,
  reader,
}) => {
  const title = unique('表示を変えるノート');
  await write(writer, title, '読みやすくしたい本文です。');
  await publish(writer, '公開設定へ');

  await reader.goto('/');
  await reader.getByRole('link', { name: title }).click();
  await reader.getByRole('button', { name: '表示を調整' }).click();
  const size = reader.getByRole('radiogroup', { name: '文字の大きさ' });
  await size.getByText('特大').click();
  await expect(size.getByRole('radio', { name: '特大' })).toBeChecked();
  const body = reader.getByText('読みやすくしたい本文です。');
  await expect(body).toHaveCSS('font-size', '20px');

  await reader.reload();
  await expect(body).toHaveCSS('font-size', '20px');
});

/**
 * 上下左右のうち、いちばん大きく隠れている辺の、隠れた幅（px）。
 * WebKit は、はみ出しを隠す範囲の大きさを 1px 単位に丸めて答えるので、全部描かれていても 1px 未満は隠れたことになる。
 * 割合（toBeInViewport の ratio）だと、同じ 1px でも要素の大きさで値が変わり、基準を決められない
 */
const hiddenEdge = (target: Locator) =>
  target.evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          if (!entry?.isIntersecting) return resolve(Number.POSITIVE_INFINITY);
          const { boundingClientRect: all, intersectionRect: seen } = entry;
          resolve(
            Math.max(
              seen.top - all.top,
              all.right - seen.right,
              all.bottom - seen.bottom,
              seen.left - all.left,
            ),
          );
        });
        observer.observe(el);
        // Firefox は、描き直すきっかけがないと答えを返さないことがある（Playwright の toBeInViewport も同じことをしている）
        requestAnimationFrame(() => {});
      }),
  );

test('特大で表を右端まで送っても、申請番号と同じ行の氏名が見える', async ({ writer, reader }) => {
  const id = await published(writer, {
    // 題の折り返しで表の位置の端数が変わるので、固定して毎回同じ配置で確かめる
    title: '申請一覧',
    markdown: [
      '| 氏名 | 所属 | 受付年月日 | 研修会場 | 申請状況 | 申請番号 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| 田中 | 管理部 | 2026/12/27 | 東京本社 | 承認済み | 1234567 |',
    ].join('\n'),
  });
  await reader.goto(`/notes/${id}`);
  await reader.getByRole('button', { name: '表示を調整' }).click();
  await reader.getByRole('radiogroup', { name: '文字の大きさ' }).getByText('特大').click();
  await reader.keyboard.press('Escape');
  const table = reader.getByRole('table', { name: /申請番号/ });
  // 表の位置の端数は、画面の幅でも変わる
  for (const width of [320, 390]) {
    await reader.setViewportSize({ width, height: 640 });
    await expect(table).toHaveCSS('font-size', '19px');
    await table.evaluate((el) => {
      el.scrollLeft = 0;
    });
    await table.scrollIntoViewIfNeeded();
    await table.focus();
    // 1 回で進む幅や連続したキー入力の扱いはブラウザーによって違う
    await expect(async () => {
      await reader.keyboard.press('ArrowRight');
      expect(
        await table.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft),
      ).toBeLessThan(1);
    }).toPass({ intervals: [100] });
    for (const cell of [
      table.getByRole('cell', { name: '1234567' }),
      table.getByRole('columnheader', { name: '申請番号' }),
      table.getByRole('cell', { name: '田中' }),
    ]) {
      await expect
        .poll(() => hiddenEdge(cell), { message: `幅 ${width}px: ${cell}` })
        .toBeLessThan(1);
    }
  }
});

// だれでも気軽に公開できることを守る（SCOPE.md）。押す回数か必須の入力が増えるとここで落ちる。手順を足して通さず、増えない形に変える
test('トップから 3 回押して本文だけを書けば、全員に公開できる', async ({ writer, reader }) => {
  await writer.getByRole('banner').getByRole('link', { name: '書く' }).click();
  const body = unique('本文だけのノート');
  await writer.getByRole('textbox', { name: '本文' }).fill(body);
  await writer.getByRole('button', { name: '公開設定へ' }).click();
  await writer.getByRole('dialog').getByRole('button', { name: '全員に公開' }).click();
  await expect(writer.getByRole('button', { name: '編集を続ける' })).toBeVisible();

  const path = new URL(writer.url()).pathname.replace(/\/edit$/, '');
  await reader.goto(path);
  await expect(reader.getByRole('article')).toContainText(body);
});

// 戻る・進むと、隠れて残った前の画面の関わりは本物のブラウザーでしか再現しないので、ここで確かめる
test('新しく書いたノートが、「戻る」で来た自分のノートの一覧に出る', async ({ writer }) => {
  await writer.goto('/me/notes');
  await writer.getByRole('banner').getByRole('link', { name: '書く' }).click();
  await writer.waitForURL('/notes/new');
  const title = unique('戻って探すノート');
  await writer.getByRole('textbox', { name: 'タイトル' }).fill(title);
  await writer.waitForURL(/\/notes\/[^/]+\/edit$/);
  await expect(saved(writer)).toBeVisible();

  await writer.goBack();
  await expect(writer).toHaveURL('/me/notes');
  await expect(writer.getByRole('link', { name: title })).toBeVisible();
});

for (const again of [false, true]) {
  test(`${again ? '「書く」を押し直して書き、' : ''}新規保存を待つ間に一覧に移っても、確定後に「戻る」で作った原稿が開く`, async ({
    writer,
  }) => {
    const title = unique('戻って書き足すノート');
    const create = Promise.withResolvers<void>();
    await writer.route('**/api/v1/notes', async (route) => {
      if (route.request().method() === 'POST') await create.promise;
      await route.continue();
    });
    await writer.goto('/notes/new');
    if (again) {
      // 同じ URL への移動では、Next.js が履歴の項目を自分の値だけに書き換える。目印が消えたら移り終えている
      await writer.evaluate(() => history.replaceState({ ...history.state, before: true }, ''));
      await writer.getByRole('banner').getByRole('link', { name: '書く' }).click();
      await writer.waitForFunction(() => !('before' in history.state));
    }
    const input = writer.getByRole('textbox', { name: 'タイトル' });
    const sent = writer.waitForRequest(
      (request) => request.method() === 'POST' && request.url().endsWith('/api/v1/notes'),
    );
    await input.fill(title);
    const request = await sent;
    await writer.getByRole('banner').getByRole('link', { name: '自分のノート' }).click();
    await expect(writer.getByRole('link', { name: /今日のメモ/ })).toBeVisible();
    const item = writer.getByRole('link', { name: title });
    await expect(item).toHaveCount(0);
    // 応答のあと、移った先の一覧を読み直し、新しいノートが出てから戻る
    create.resolve();
    const response = await request.response();
    expect(response?.status(), request.failure()?.errorText ?? '一覧に移った後の新規保存').toBe(
      201,
    );
    await expect(item).toBeVisible();
    await expect(writer).toHaveURL('/me/notes');
    await writer.goBack();
    await expect(writer).toHaveURL(/\/notes\/[^/]+\/edit$/);
    await expect(saved(writer)).toBeVisible();
    await expect(input).toHaveValue(title);
    await writer.getByRole('banner').getByRole('link', { name: '書く' }).click();
    await expect(writer).toHaveURL('/notes/new');
    await expect(input).toHaveValue('');
  });
}

test('自動保存の応答を待つ間に別のタブが保存しても、手元の追記を別に残して「戻る」で元の原稿を開ける', async ({
  writer,
}) => {
  const path = await write(writer, unique('元の原稿'), '本文');
  const title = (page: Page) => page.getByRole('textbox', { name: 'タイトル' });
  const first = unique('応答待ち');
  const local = unique('手元の追記');
  const latest = unique('別のタブ');
  // サーバーには保存し、最初のタブが成功を知るのは別のタブの保存後にする。
  const pending = Promise.withResolvers<Route>();
  await writer.route(`**/api/v1${path}`, (route) => pending.resolve(route), { times: 1 });
  await title(writer).fill(first);
  const route = await pending.promise;
  expect(route.request().method()).toBe('PATCH');
  const response = await route.fetch();
  expect(response.status()).toBe(200);
  await title(writer).fill(local);
  await writer.getByRole('textbox', { name: '本文' }).click();
  await writer.keyboard.press('ControlOrMeta+End');
  await writer.keyboard.insertText('に追記');

  const other = await writer.context().newPage();
  await other.goto(`${path}/edit`);
  // 題だけなら初期 HTML にもある。本文の欄が動き出してから題を書き換える。
  await expect(other.getByRole('textbox', { name: '本文' })).toHaveText('本文');
  await expect(title(other)).toHaveValue(first);
  const competing = other.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().endsWith(`/api/v1${path}`),
  );
  await title(other).fill(latest);
  await expect(title(other)).toHaveValue(latest);
  expect((await competing).status()).toBe(200);
  await expect(saved(other)).toBeVisible();
  await other.close();
  await route.fulfill({ response });

  const conflict = writer.getByRole('alert').filter({ hasText: '自動保存を停止しています' });
  await expect(conflict).toContainText(local);
  await expect(conflict).toContainText(latest);
  await conflict.getByRole('button', { name: '別の下書きに保存' }).click();
  const fork = conflict.getByRole('link', { name: '別の下書き' });
  await expect(fork).toBeVisible();
  const href = await fork.getAttribute('href');
  if (!href) throw new Error('別の下書きのリンク先がない');
  expect(href).toMatch(/^\/notes\/[^/]+\/edit$/);
  expect(href).not.toBe(`${path}/edit`);
  await conflict.getByRole('button', { name: '最新の内容を読み込む' }).click();
  await expect(title(writer)).toHaveValue(latest);
  await writer.getByRole('banner').getByRole('link', { name: '自分のノート' }).click();
  await expect(writer.getByRole('link', { name: local })).toBeVisible();
  await expect(writer.getByRole('link', { name: latest })).toBeVisible();
  await writer.goBack();
  await expect(writer).toHaveURL(`${path}/edit`);
  await expect(title(writer)).toHaveValue(latest);
  await expect(saved(writer)).toBeVisible();
  expect(await call(writer, 'GET', `${path}/draft`)).toMatchObject({
    title: latest,
    markdown: '本文',
  });
  expect(await call(writer, 'GET', href.replace(/\/edit$/, '/draft'))).toMatchObject({
    title: local,
    markdown: '本文に追記',
  });
});

test('共同編集者を選ぶと、本人に通知が届き、交代で書けて、変更履歴に書いた人が残る', async ({
  writer,
  reader,
}) => {
  const title = unique('交代で書くノート');
  const path = await write(writer, title, '持ち主の文');
  const me = await call<{ handle: string; displayName: string }>(reader, 'GET', '/me');

  await writer.getByText('共同編集者: なし').click();
  await writer.getByRole('combobox', { name: '共同編集者を追加' }).click();
  await writer.getByRole('combobox', { name: '共同編集者を追加' }).fill(me.handle);
  await writer.getByRole('option', { name: `@${me.handle}` }).click();
  await expect(writer.getByText('共同編集者: 1 人')).toBeVisible();

  await writer.getByRole('button', { name: '公開設定へ' }).click();
  await expect(writer.getByRole('dialog')).toBeVisible();
  await writer.keyboard.press('Escape');
  await expect(writer.getByRole('textbox', { name: '本文' })).toBeFocused();

  // まだ公開していないノートでも通知が届き、開くと既読になる
  const invited = reader.getByRole('listitem').filter({ hasText: `「${title}」の共同編集者に` });
  await expect(async () => {
    await reader.goto('/notifications');
    await expect(invited).toContainText('未読', { timeout: 1000 });
  }).toPass();
  const read = reader.waitForResponse((response) => response.url().endsWith('/notifications/read'));
  await invited.getByRole('link').click();
  await expect(reader).toHaveURL(path);
  await read;
  await reader.getByText('下書きを読む', { exact: true }).click();
  await expect(reader.locator('.note-body')).toContainText('持ち主の文');
  await reader.getByRole('link', { name: '編集に参加' }).click();
  await expect(reader.getByRole('button', { name: '編集を引き継ぐ' })).toBeVisible();
  expect(await reader.evaluate(rivalPrimaries)).toEqual([]);
  await reader.goto('/notifications');
  await expect(invited).toBeVisible();
  await expect(invited).not.toContainText('未読');

  const body = (page: Page) => page.getByRole('textbox', { name: '本文' });
  // 編集中の人がいる間は書けず、引き継ぐと、その人の書いた分に続けて書ける。引き継げると、本文にフォーカスが移る
  const takeOver = async (page: Page) => {
    await page.goto(`${path}/edit`);
    await page.getByRole('button', { name: '編集を引き継ぐ' }).click();
    await expect(body(page)).toBeFocused();
  };
  await takeOver(reader);
  await reader.keyboard.press('ControlOrMeta+End');
  await reader.keyboard.type('、共同編集者の文');
  await expect(saved(reader)).toBeVisible();
  await expect(body(reader)).toHaveText('持ち主の文、共同編集者の文');

  await expect(writer.getByText(`${me.displayName}さんが編集しています`)).toBeVisible();
  await takeOver(writer);
  await writer.keyboard.press('ControlOrMeta+End');
  await writer.keyboard.type('、もう一度持ち主');
  await expect(body(writer)).toHaveText('持ち主の文、共同編集者の文、もう一度持ち主');
  await publish(writer, '公開設定へ');

  await writer.goto(`${path}/revisions`);
  const taken = writer.getByRole('listitem').filter({ hasText: '編集途中の下書き' });
  await expect(taken.getByRole('link', { name: me.displayName })).toBeVisible();
});

test('公開ノートで送信中に共同編集者から外されると、再試行しても追記は手元にだけ残る', async ({
  writer,
  reader,
}) => {
  const id = await published(writer, { title: unique('編集の交代'), markdown: '初版' });
  const path = `/notes/${id}`;
  const { handle } = await call<{ handle: string }>(reader, 'GET', '/me');
  const member = `${path}/co-editors/${handle}`;
  await call(writer, 'PUT', member, { data: {} });
  await reader.goto(`${path}/edit`);
  const body = reader.getByRole('textbox', { name: '本文' });
  await body.click();
  await reader.keyboard.press('ControlOrMeta+End');
  await reader.keyboard.insertText('、共同編集者の文');
  await expect(saved(reader)).toBeVisible();
  const draft = () => call<{ markdown: string; version: number }>(writer, 'GET', `${path}/draft`);
  const { markdown, version } = await draft();
  expect(markdown).toBe('初版、共同編集者の文');

  // 2 回目の保存は、持ち主が共同編集者を外してからサーバーに届ける。
  const pending = Promise.withResolvers<Route>();
  await reader.route(`**/api/v1${path}`, (route) => pending.resolve(route), { times: 1 });
  await reader.keyboard.insertText('、手元の追記');
  const route = await pending.promise;
  expect(route.request().method()).toBe('PATCH');
  await call(writer, 'DELETE', member);
  await route.continue();

  expect((await route.request().response())?.status()).toBe(403);
  expect(await draft()).toMatchObject({ markdown, version });

  const failed = reader.getByRole('button', { name: '保存できていません' });
  await failed.click();
  const dialog = reader.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: '手元の原稿をコピー' })).toBeVisible();
  const retry = reader.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().endsWith(`/api/v1${path}`),
  );
  await dialog.getByRole('button', { name: '再試行' }).click();
  expect((await retry).status()).toBe(403);
  await expect(failed).toBeVisible();
  await expect(body).toHaveText(`${markdown}、手元の追記`);
  expect(await draft()).toMatchObject({ markdown, version });
  expect((await reader.request.get(`/api/v1${path}/draft`)).status()).toBe(404);
  const note = await reader.request.get(`/api/v1${path}?format=markdown`);
  expect(note.status()).toBe(200);
  expect(await note.json()).toMatchObject({ markdown: '初版' });
});

test('言葉で探して選んだ絵文字が、公開したノートに出る', async ({ writer, reader }) => {
  const path = await write(writer, unique('絵文字のノート'), '本文です。');
  await writer.getByRole('button', { name: '絵文字を選ぶ' }).click();
  await writer.getByRole('searchbox', { name: '絵文字を検索' }).fill('らくだ');
  await writer.getByRole('button', { name: 'ラクダ', exact: true }).click();
  await expect(writer.getByRole('button', { name: '絵文字を選ぶ' })).toHaveText('🐪');
  await publish(writer, '公開設定へ');

  await reader.goto(path);
  await expect(reader.getByRole('main').getByText('🐪', { exact: true })).toBeVisible();
});

test('検索欄に貼り付けた、一覧にない絵文字が、公開したノートに出る', async ({ writer, reader }) => {
  const path = await write(writer, unique('国旗のノート'), '本文です。');
  await writer.getByRole('button', { name: '絵文字を選ぶ' }).click();
  await writer.getByRole('searchbox', { name: '絵文字を検索' }).fill('🇯🇵');
  await writer.getByRole('button', { name: '旗: 日本', exact: true }).click();
  await expect(writer.getByRole('button', { name: '絵文字を選ぶ' })).toHaveText('🇯🇵');
  await publish(writer, '公開設定へ');

  await reader.goto(path);
  await expect(reader.getByRole('main').getByText('🇯🇵', { exact: true })).toBeVisible();
});

test('公開していない下書きは、ほかの人には見えない', async ({ writer, reader }) => {
  const path = await write(writer, unique('下書き'), 'まだ見せない本文です。');

  await reader.goto(path);
  await expect(reader.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible();
  await expect(reader.getByText('まだ見せない本文です。')).toHaveCount(0);
  // 読めないノートの題は、ブラウザーのタブにも出さない
  await expect(reader).toHaveTitle('ページが見つかりません | knowledge');
});

test('公開したあとの書き直しは、公開し直すまでほかの人には見えない', async ({ writer, reader }) => {
  const path = await write(writer, unique('書き直すノート'), '初めの本文です。');
  await publish(writer, '公開設定へ');
  await writer.getByRole('textbox', { name: '本文' }).press('ControlOrMeta+End');
  await writer.keyboard.type('書き足した一文です。');
  await expect(writer.getByRole('button', { name: '変更を確認' })).toBeVisible();
  await expect(saved(writer)).toBeVisible();

  await reader.goto(path);
  await expect(reader.getByRole('article')).toContainText('初めの本文です。');
  await expect(reader.getByRole('article')).not.toContainText('書き足した一文です。');

  await publish(writer, '変更を確認');
  await reader.reload();
  await expect(reader.getByRole('article')).toContainText('書き足した一文です。');
});

// 読む画面は公開した本文を共有のキャッシュから出すので、読めなくなることは画面まで通して確かめる
test('公開したノートを非公開に戻すと、読んでいた人も読めなくなる', async ({ writer, reader }) => {
  const path = await write(writer, unique('非公開に戻すノート'), '見せるのをやめる本文です。');
  await publish(writer, '公開設定へ');
  await reader.goto(path);
  await expect(reader.getByRole('article')).toContainText('見せるのをやめる本文です。');

  await (await openVisibility(writer, path)).getByText('非公開', { exact: true }).click();
  await writer.getByRole('button', { name: '変更を反映' }).click();
  await expect(writer.getByText('非公開にしました。')).toBeVisible();

  await reader.reload();
  await expect(reader.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible();
  await expect(reader.getByText('見せるのをやめる本文です。')).toHaveCount(0);
});

test('公開したノートを、ほかの人が検索で見つけて開ける', async ({ writer, reader }) => {
  const title = unique('探すノート');
  await write(writer, title, '検索で見つけてほしい本文です。');
  await publish(writer, '公開設定へ');

  // 索引にはジョブ処理が少し遅れて入れるので、出るまで探し直す
  // 結果がない間に出る「「題」を書く」のリンクは、結果と取り違えない
  const found = reader.getByRole('main').getByRole('link', { name: title, exact: true });
  await expect(async () => {
    await reader.goto(`/search?q=${encodeURIComponent(title)}`);
    await expect(found).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await found.click();
  await expect(reader.getByRole('article')).toContainText('検索で見つけてほしい本文です。');
});

test('ひな形を読み込めなくても /etc の行で Enter を押すと改行できる', async ({ writer }) => {
  await writer.goto('/notes/new');
  const editor = writer.getByRole('textbox', { name: '本文' });
  await editor.click();
  const failed = () =>
    writer.waitForEvent('requestfailed', (request) =>
      new URL(request.url()).pathname.endsWith('/me/notes'),
    );
  await writer.route(
    (url) => url.pathname.endsWith('/me/notes') && url.searchParams.get('tag') === 'ひな形',
    (route) => route.abort(),
  );
  await Promise.all([failed(), writer.keyboard.insertText('/etc')]);
  const retry = writer.getByRole('option', { name: /自分のひな形を読み込めませんでした.*再試行/ });
  await expect(retry).toBeVisible();
  await expect(retry).not.toHaveAttribute('aria-selected', 'true');
  await expect(saved(writer)).toBeVisible();
  await writer.keyboard.press('ArrowDown');
  await expect(retry).toHaveAttribute('aria-selected', 'true');
  await Promise.all([failed(), writer.keyboard.press('Enter')]);
  await expect(retry).not.toHaveAttribute('aria-selected', 'true');
  await expect(retry).toBeVisible();
  await writer.keyboard.press('Enter');
  await writer.keyboard.insertText('次の行');
  await expect(editor.locator('.cm-line')).toHaveText(['/etc', '次の行']);
});

test('自分のひな形だけを読み直す間も、標準の候補と入力を残す', async ({ writer }) => {
  await published(writer, { title: '離島見積', tags: ['ひな形'], markdown: '船賃' });
  await writer.goto('/notes/new');
  const editor = writer.getByRole('textbox', { name: '本文' });
  await editor.click();
  await writer.route(
    (url) => url.pathname.endsWith('/me/notes') && url.searchParams.get('tag') === 'ひな形',
    (route) => route.abort(),
    { times: 1 },
  );
  await writer.keyboard.insertText('/ひな形');
  const retry = writer.getByRole('option', { name: /自分のひな形を読み込めませんでした.*再試行/ });
  await expect(retry).toBeVisible();
  await expect(writer.getByRole('option', { name: /ひな形：入門・解説/ })).toBeVisible();
  await retry.click();
  const choice = writer.getByRole('option', { name: /ひな形：離島見積/ });
  await expect(choice).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(editor).toHaveText('/ひな形');
  await choice.click();
  await expect(editor).toHaveText('船賃');
});

test('狭い画面でも同じ題のひな形を案件と金額で見分け、未公開の下書きを選べる', async ({
  writer,
}) => {
  const title = '商談定例';
  const id = await published(writer, { title, tags: ['ひな形', 'A社'], markdown: '上限は60万円' });
  const { version } = await call<{ version: number }>(writer, 'GET', `/notes/${id}/draft`);
  await call(writer, 'PATCH', `/notes/${id}`, {
    headers: { 'If-Match': String(version) },
    data: { markdown: '上限は35万円' },
  });
  await published(writer, { title, tags: ['ひな形', 'B社'], markdown: '上限は80万円' });
  await writer.setViewportSize({ width: 320, height: 800 });
  await writer.goto('/notes/new');
  const editor = writer.getByRole('textbox', { name: '本文' });
  await editor.click();
  await writer.keyboard.insertText('/商談定例');
  await expect(writer.getByRole('option', { name: /商談定例.*B社.*80万円/ })).toBeVisible();
  const selected = writer.getByRole('option', {
    name: /商談定例.*下書き.*未公開の変更あり.*A社.*35万円/,
  });
  await expect(selected).toBeVisible();
  // 読み上げ名には含まれていても、幅を超えた金額は画面では読めない。
  expect(await selected.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
  await selected.click();
  await expect(editor).toHaveText('上限は35万円');
});

test('読む画面で同じ版の引用から二つ目の単価へ移る', async ({ writer }) => {
  const id = await published(writer, { title: unique('単価'), markdown: 'A百円\n\nB百円' });
  const path = `/notes/${id}`;
  const quote = {
    exact: '百円',
    prefix: 'A百円\nB',
    suffix: '',
    start: 5,
    revision: 1,
    strikes: [],
  };
  await call(writer, 'POST', `${path}/comments`, { data: { body: '確認', quote } });
  await writer.goto(path);
  await writer.getByRole('button', { name: /本文のこの文へ移動/ }).click();
  await expect(writer.locator('.note-body p').filter({ hasText: 'B百円' })).toBeFocused();
});

test('持ち主がコメントの補足を本文に加えて公開すると、読者が検索で見つけられる', async ({
  writer,
  reader,
}) => {
  const title = unique('操作手順');
  const path = await write(writer, title, '青いボタンを押します。');
  await publish(writer, '公開設定へ');
  await reader.goto(path);
  const term = unique('水色ボタン');
  const comment = `現場での通称は${term}です。`;
  await reader.getByRole('textbox', { name: 'コメント', exact: true }).click();
  await reader.keyboard.insertText(comment);
  await reader.getByRole('button', { name: 'コメントする' }).click();
  await expect(reader.getByRole('article', { name: /のコメント .* #1$/ })).toContainText(comment);

  await writer.getByRole('button', { name: 'コメントから追記' }).click();
  const dialog = writer.getByRole('dialog');
  await expect(dialog).toContainText(comment);
  await dialog.getByRole('button', { name: '本文の末尾に追加' }).click();
  await expect(writer.getByRole('textbox', { name: '本文' })).toContainText(comment);
  await expect(saved(writer)).toBeVisible();
  await reader.reload();
  const article = reader.locator('.note-body[data-heading-links]');
  await expect(article).toContainText('青いボタンを押します。');
  await expect(article).not.toContainText(comment);
  await publish(writer, '変更を確認');

  const found = reader.getByRole('main').getByRole('link', { name: title });
  await expect(async () => {
    await reader.goto(`/search?q=${encodeURIComponent(term)}`);
    await expect(found).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await found.click();
  await expect(article).toContainText('青いボタンを押します。');
  await expect(article).toContainText(comment);
});

test('図を描いて本文に入れ、描き直して公開すると、ほかの人が見られる', async ({
  writer,
  reader,
}) => {
  const path = await write(writer, unique('図のあるノート'), '図を入れます。');
  const editor = writer.frameLocator('iframe[title="図のエディター"]');
  const dialog = writer.getByRole('dialog', { name: /^図を/ });
  const image = writer.getByRole('textbox', { name: '本文' }).getByText(/\/files\/.+\.svg/);
  const done = dialog.getByRole('button', { name: /^(本文に挿入|変更を反映)$/ });
  /** 図形に書いた文字。エディターは選んだ図形を「出荷, 長方形」のように読み上げの文にも書くので、部分で探すと両方に当たる */
  const label = (text: string) => editor.getByText(text, { exact: true });
  /** 図形の一覧の先頭の図形を足して文字を書く。図形が入って確定できるようになってから、ダブルクリックで文字の欄を開く */
  const draw = async (text: string) => {
    await expect(done).toBeDisabled();
    await editor.locator('.geSidebar a.geItem').first().click();
    await expect(done).toBeEnabled();
    await editor.locator('.geDiagramContainer rect[fill="#ffffff"]').last().dblclick();
    await expect(editor.locator('.mxCellEditor')).toBeVisible();
    await writer.keyboard.type(text);
    await writer.keyboard.press('Escape');
    await expect(label(text)).toBeVisible();
  };

  await writer.getByRole('button', { name: '図を描く' }).click();
  await draw('受注');
  await done.click();
  await expect(dialog).toHaveCount(0);
  const first = await image.innerText();

  await writer.getByText('図を編集').click();
  await expect(label('受注')).toBeVisible();
  await draw('出荷');
  await done.click();
  await expect(dialog).toHaveCount(0);
  await expect(image).not.toHaveText(first);
  await expect(saved(writer)).toBeVisible();
  await publish(writer, '公開設定へ');

  await reader.goto(path);
  const shown = reader.getByRole('article').getByRole('img', { name: '図' });
  // 読み込めた画像だけが、代わりの文字ではなく図形の大きさ（幅 120px）で出る
  await expect.poll(async () => (await shown.boundingBox())?.width).toBeGreaterThan(100);
});

test('本文の画像を切り抜いてぼかすと、その画像だけが替わり、1 回の取り消しで戻る', async ({
  writer,
}) => {
  await write(writer, unique('画像のあるノート'), '画像を入れます。');
  const body = writer.getByRole('textbox', { name: '本文' });
  await writer.locator('input[type="file"]').setInputFiles({
    name: '画面.png',
    mimeType: 'image/png',
    buffer: await writer.screenshot({
      scale: 'css',
      clip: { x: 0, y: 0, width: 800, height: 400 },
    }),
  });
  const edit = writer.getByRole('button', { name: '画像を編集' });
  await expect(edit).toBeVisible();
  const imageUrl = async () => (await body.innerText()).match(/\/files\/[^)\s]+/)?.[0] ?? '';
  const original = await imageUrl();
  await body.press('ControlOrMeta+End');
  await writer.keyboard.insertText(`\n\n![再掲](${original})`);
  await expect(edit).toHaveCount(2);
  await writer.setViewportSize({ width: 390, height: 844 });
  await edit.first().click();
  const dialog = writer.getByRole('dialog', { name: '画像を編集' });
  const image = dialog.getByRole('img', { name: '編集中の画像' });
  /** 画像の幅と高さに対する割合で、from から to まで引く */
  const draw = async (tool: string, from: [number, number], to: [number, number]) => {
    await dialog.getByRole('button', { name: tool, exact: true }).click();
    const box = await image.boundingBox();
    if (box === null) throw new Error('画像が見えていない');
    await writer.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height);
    await writer.mouse.down();
    await writer.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 3 });
    await writer.mouse.up();
    return box;
  };
  const before = await draw('ぼかし', [0.1, 0.1], [0.6, 0.4]);
  await expect(dialog.getByText('ぼかしがかかるのは、編集した画像だけです')).toBeVisible();
  expect(await image.boundingBox()).toEqual(before);
  await draw('ぼかし', [0.5, 0.5], [0.7, 0.8]);
  await dialog.getByRole('button', { name: '原寸で確認' }).click();
  const frame = dialog.getByRole('region', { name: '原寸で確認' });
  for (const [width, height] of [
    [390, 844],
    [844, 390],
  ] as const) {
    await writer.setViewportSize({ width, height });
    await expect.poll(async () => (await image.boundingBox())?.width).toBe(800);
    // 縦では横、横では縦にスクロールできる。最後にぼかした範囲の中心（480, 260）に、指の座標の丸めを許して合わせる。
    await expect
      .poll(() =>
        frame.evaluate((el, portrait) => {
          const offset = portrait
            ? 480 - el.scrollLeft - el.clientWidth / 2
            : 260 - el.scrollTop - el.clientHeight / 2;
          return Math.abs(offset);
        }, width < height),
      )
      .toBeLessThan(4);
  }
  await dialog.getByRole('button', { name: '編集に戻る' }).click();
  // 小さな画面で道具とぼかしの案内が場所を取っても、画像は残り、確定のボタンまで送れる
  await writer.setViewportSize({ width: 320, height: 568 });
  await dialog.getByRole('button', { name: '吹き出し' }).click();
  await expect.poll(async () => (await image.boundingBox())?.height ?? 0).toBeGreaterThan(100);
  await dialog.getByRole('button', { name: '変更を反映' }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button', { name: '変更を反映' })).toBeInViewport({ ratio: 1 });
  await writer.setViewportSize({ width: 390, height: 844 });
  await draw('切り抜き', [0.25, 0.25], [0.75, 0.75]);
  await dialog.getByRole('button', { name: '変更を反映' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(imageUrl).not.toBe(original);

  await expect(writer.getByText('元画像のパスが本文に 1 か所残っています')).toBeVisible();
  await writer.getByRole('button', { name: '次の元画像へ' }).click();
  await expect(body).toBeFocused();
  await expect(body).toContainText(`![再掲](${original})`);
  // PNG の幅と高さは、先頭の IHDR のチャンクにある
  const png = await (await writer.request.get(await imageUrl())).body();
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([400, 200]);

  await body.press('ControlOrMeta+z');
  await expect.poll(imageUrl).toBe(original);
});

test('横向きの写真を回し、選んだ色で丸を描き、番号と文字を置いて動かすと、回した向きの画像に替わる', async ({
  writer,
}) => {
  await write(writer, unique('写真の手順'), '写真を入れます。');
  const body = writer.getByRole('textbox', { name: '本文' });
  await writer.locator('input[type="file"]').setInputFiles({
    name: '写真.png',
    mimeType: 'image/png',
    buffer: await writer.screenshot({
      scale: 'css',
      clip: { x: 0, y: 0, width: 800, height: 400 },
    }),
  });
  const imageUrl = async () => (await body.innerText()).match(/\/files\/[^)\s]+/)?.[0] ?? '';
  await writer.setViewportSize({ width: 390, height: 844 });
  await writer.getByRole('button', { name: '画像を編集' }).click();
  const original = await imageUrl();
  const dialog = writer.getByRole('dialog', { name: '画像を編集' });
  const image = dialog.getByRole('img', { name: '編集中の画像' });
  const at = async (x: number, y: number) => {
    const box = await image.boundingBox();
    if (box === null) throw new Error('画像が見えていない');
    return [box.x + x * box.width, box.y + y * box.height] as const;
  };

  await dialog.getByRole('button', { name: '右に 90 度回転' }).click();
  await expect(image).toHaveAttribute('width', '400');
  await dialog.getByRole('button', { name: '丸' }).click();
  await dialog.getByRole('button', { name: '太い線' }).click();
  await dialog.getByRole('button', { name: '緑' }).click();
  // 400×800 の画像の (40, 40) から、縦横がほぼ同じ長さの 160×150 を囲む。
  // WebKit はポインターの位置の端数を捨て、捨てる分は画面の高さで変わるので、端数のない位置を引いて、囲んだ画素を求める
  const box = await image.boundingBox();
  if (box === null) throw new Error('画像が見えていない');
  const scale = 400 / box.width;
  const [left, top] = [Math.ceil(box.x + 40 / scale), Math.ceil(box.y + 40 / scale)];
  const [right, bottom] = [left + Math.round(160 / scale), top + Math.round(150 / scale)];
  await writer.mouse.move(left, top);
  await writer.mouse.down();
  await writer.mouse.move(right, bottom, { steps: 3 });
  await writer.mouse.up();
  /** 編集中の画像の、その位置の画素の色 */
  const colorAt = (x: number, y: number) =>
    image.evaluate(
      (canvas: HTMLCanvasElement, [x, y]) =>
        [...(canvas.getContext('2d')?.getImageData(x, y, 1, 1).data ?? [])].join(),
      [x, y] as const,
    );
  // 高さを直径にした円の、左と右の端の線（太さ 6）の中ほど。囲んだ範囲いっぱいの楕円なら、右の端は 10 画素先になる
  const diameter = (bottom - top) * scale;
  const circle = { left: (left - box.x) * scale, middle: (top - box.y) * scale + diameter / 2 };
  await expect
    .poll(() =>
      Promise.all(
        [3, diameter - 3].map((x) =>
          colorAt(Math.floor(circle.left + x), Math.floor(circle.middle)),
        ),
      ),
    )
    .toEqual(Array(2).fill('26,127,55,255'));
  await dialog.getByRole('button', { name: '番号' }).click();
  await writer.mouse.click(...(await at(0.5, 0.2)));
  await dialog.getByRole('button', { name: '文字' }).click();
  // 何も書かずに押すと、文字の欄へ移る
  await writer.mouse.click(...(await at(0.5, 0.5)));
  const label = dialog.getByRole('textbox', { name: '画像に入れる文字' });
  await expect(label).toBeFocused();
  await writer.keyboard.type('ここを押す');
  await writer.mouse.click(...(await at(0.5, 0.5)));
  await expect(label).toHaveValue('');
  // 置いた文字を引いて動かすのは、1 回の編集
  await writer.mouse.move(...(await at(0.5, 0.5)));
  await writer.mouse.down();
  await writer.mouse.move(...(await at(0.5, 0.8)), { steps: 3 });
  await writer.mouse.up();
  const undo = dialog.getByRole('button', { name: '元に戻す' });
  const redo = dialog.getByRole('button', { name: 'やり直す' });
  for (let edits = 5; edits > 0; edits--) await undo.click();
  await expect(undo).toBeDisabled();
  await expect(image).toHaveAttribute('width', '800');
  for (let edits = 5; edits > 0; edits--) await redo.click();
  await expect(redo).toBeDisabled();

  // 描いた矢印は、「選択」に替えて真ん中を引くと曲がる
  await dialog.getByRole('button', { name: '矢印' }).click();
  await writer.mouse.move(...(await at(0.2, 0.6)));
  await writer.mouse.down();
  await writer.mouse.move(...(await at(0.8, 0.6)), { steps: 3 });
  await writer.mouse.up();
  await expect.poll(() => colorAt(200, 480)).toBe('26,127,55,255');
  await dialog.getByRole('button', { name: '選択' }).click();
  await writer.mouse.move(...(await at(0.5, 0.6)));
  await writer.mouse.down();
  await writer.mouse.move(...(await at(0.5, 0.5)), { steps: 3 });
  await writer.mouse.up();
  await expect
    .poll(async () => [await colorAt(200, 400), (await colorAt(200, 480)) === '26,127,55,255'])
    .toEqual(['26,127,55,255', false]);

  // 左右反転すると、左にあった円が右へ移る
  await dialog.getByRole('button', { name: '左右反転' }).click();
  await expect
    .poll(() => colorAt(399 - Math.floor(circle.left + 3), Math.floor(circle.middle)))
    .toBe('26,127,55,255');
  // 1:1 を選ぶと真ん中に範囲ができ、上へ引いて動かしてから反映する
  await dialog.getByRole('button', { name: '切り抜き' }).click();
  await dialog.getByRole('combobox', { name: '比率' }).click();
  await writer.getByRole('option', { name: '1:1' }).click();
  await writer.mouse.move(...(await at(0.5, 0.5)));
  await writer.mouse.down();
  await writer.mouse.move(...(await at(0.5, 0.1)), { steps: 3 });
  await writer.mouse.up();

  // 余白を足すと、切り抜いた画像の外に白い所が増え、そこに吹き出しを置ける。canvas の高さは 800 のまま、上の 500 が見える
  await dialog.getByRole('button', { name: '余白' }).click();
  await dialog.getByRole('button', { name: '下に足す' }).click();
  await expect.poll(() => colorAt(200, 480)).toBe('255,255,255,255');
  await dialog.getByRole('button', { name: '吹き出し' }).click();
  await label.fill('ここ');
  await writer.mouse.click(...(await at(0.5, 0.6)));
  await dialog.getByRole('button', { name: '選択' }).click();
  await label.fill('ここを長押し');
  // 引いた点を通る線になる
  await dialog.getByRole('button', { name: 'ペン' }).click();
  await writer.mouse.move(...(await at(0.1, 0.575)));
  await writer.mouse.down();
  await writer.mouse.move(...(await at(0.3, 0.575)), { steps: 5 });
  await writer.mouse.up();
  await expect.poll(() => colorAt(80, 460)).toBe('26,127,55,255');

  // 半分の大きさにすると、反映する前に縦横と容量の目安が出て、本文を変えずにファイルにも保存できる
  await dialog.getByRole('button', { name: 'サイズと形式' }).click();
  await writer.getByRole('combobox', { name: '大きさ' }).click();
  await writer.getByRole('option', { name: '50%' }).click();
  await expect(writer.getByText(/^200 × 250 px ・ 約 [\d.]+ K?B$/)).toBeVisible();
  const saving = writer.waitForEvent('download');
  await writer.getByRole('button', { name: 'ファイルに保存' }).click();
  expect((await saving).suggestedFilename()).toBe('写真.png');
  expect(await imageUrl()).toBe(original);
  await writer.keyboard.press('Escape');

  await dialog.getByRole('button', { name: '変更を反映' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(imageUrl).not.toBe(original);
  // PNG の幅と高さは、先頭の IHDR のチャンクにある
  const png = await (await writer.request.get(await imageUrl())).body();
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([200, 250]);

  // 開き直すと、もとの画像と編集に戻り、反映したあとでも 1 つずつ取り消せる
  await writer.getByRole('button', { name: '画像を編集' }).click();
  await expect(image).toHaveAttribute('height', '800');
  await expect(dialog.getByRole('button', { name: '変更を反映' })).toBeDisabled();
  await expect.poll(() => colorAt(80, 460)).toBe('26,127,55,255');
  await dialog.getByRole('button', { name: '元に戻す' }).click();
  await expect.poll(() => colorAt(80, 460)).toBe('255,255,255,255');
  await expect(dialog.getByRole('button', { name: '変更を反映' })).toBeEnabled();
});

test('公開範囲を広げる前に、見える版と未公開の変更とコメントを確かめられ、広げても確定した版だけが見える', async ({
  writer,
  reader,
}) => {
  const path = await write(writer, unique('鍵の案内'), '赤印のキーを使います。');
  await writer.getByRole('button', { name: '公開設定へ' }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByRole('radio', { name: '非公開' }).click();
  await dialog.getByRole('button', { name: '非公開で確定' }).click();
  await writer.getByRole('button', { name: '編集を続ける' }).click();
  await call(writer, 'POST', `${path}/comments`, { data: { body: '内覧中の指摘事項です' } });
  await writer.getByRole('textbox', { name: '本文' }).press('ControlOrMeta+End');
  await writer.keyboard.type('青印のキーに変えます。');
  await expect(writer.getByRole('button', { name: '変更を確認' })).toBeVisible();
  await expect(saved(writer)).toBeVisible();

  // いちばん狭い幅でも、確かめるものが横にはみ出さない
  await writer.setViewportSize({ width: 320, height: 800 });
  const audience = await openVisibility(writer, path);
  const choose = (name: string) => audience.getByText(name, { exact: true }).click();
  await choose('公開');
  await expect(writer.getByText('見えるようになるのは、バージョン 1 の内容です。')).toBeVisible();
  await expect(writer.getByText('確定していない変更は反映しても見えません。')).toBeVisible();
  await expect(writer.getByText('コメント 1 件も見えるようになります。')).toBeVisible();
  expect(await writer.evaluate(overflowing)).toEqual([]);
  await writer.getByRole('button', { name: 'キャンセル' }).click();
  await reader.goto(path);
  await expect(reader).toHaveTitle('ページが見つかりません | knowledge');

  await choose('公開');
  await writer.getByRole('button', { name: '変更を反映' }).click();
  await expect(writer.getByText('公開にしました。')).toBeVisible();
  await reader.reload();
  await expect(reader.getByRole('article').first()).toContainText('赤印のキーを使います。');
  await expect(reader.getByText('青印')).toHaveCount(0);
  await expect(reader.getByText('内覧中の指摘事項です')).toBeVisible();
});

test('限定コメントを確認後に編集すると、もう一度反映するまで指定外の人には見えない', async ({
  writer,
  reader,
  browser,
  contextOptions,
}) => {
  const { handle } = await call<{ handle: string }>(reader, 'GET', '/me');
  const id = await published(writer, {
    title: unique('限定コメント'),
    markdown: '打ち合わせの案内です',
  });
  const path = `/notes/${id}`;
  await call(writer, 'PUT', `${path}/visibility`, {
    data: { visibility: 'restricted', readers: [handle], publishedRevision: 1 },
  });
  const otherContext = await browser.newContext(contextOptions);
  const other = await otherContext.newPage();
  await signUpToTop(other);
  const comment = await call<{ id: string; version: number }>(reader, 'POST', `${path}/comments`, {
    data: { body: '当初の確認です' },
  });
  await (await openVisibility(writer, path)).getByText('公開', { exact: true }).click();
  await expect(writer.getByText('コメント 1 件も見えるようになります。')).toBeVisible();
  const body = '書き換えた打ち合わせ内容です';
  await call(reader, 'PATCH', `/comments/${comment.id}`, {
    data: { body, baseVersion: comment.version },
  });
  const apply = writer.getByRole('button', { name: '変更を反映' });
  await apply.click();
  await expect(writer.getByText('コメントや返信が変わったため', { exact: false })).toBeVisible();
  await other.goto(path);
  await expect(other).toHaveTitle('ページが見つかりません | knowledge');
  await apply.click();
  await expect(writer.getByText('公開にしました。')).toBeVisible();
  await other.reload();
  await expect(other.getByRole('article').first().getByText('打ち合わせの案内です')).toBeVisible();
  await expect(other.getByRole('region', { name: 'コメント' }).getByText(body)).toBeVisible();
  await otherContext.close();
});

test('指定した人だけに公開したノートは、選んだ人だけが読め、外すと読めなくなる', async ({
  writer,
  reader,
  browser,
  contextOptions,
}) => {
  // 確認のいちばん狭い幅で、長い名前の人を選んでも横にはみ出さないことも見る
  const name = `${unique('長い名前の人')}${'あ'.repeat(30)}`;
  const { handle } = await call<{ handle: string }>(reader, 'PATCH', '/me', {
    data: {
      baseDisplayName: (await call<{ displayName: string }>(reader, 'GET', '/me')).displayName,
      displayName: name,
    },
  });
  const otherContext = await browser.newContext(contextOptions);
  const other = await otherContext.newPage();
  await signUpToTop(other);

  const title = unique('相談中の案');
  const path = await write(writer, '', `## ${title}\n相談したい本文です。`);
  await writer.setViewportSize({ width: 320, height: 800 });
  await writer.getByRole('button', { name: '公開設定へ' }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByRole('radio', { name: '指定した人だけ' }).click();
  await expect(dialog.getByRole('button', { name: '共有せずに確定' })).toBeVisible();
  await dialog.getByRole('combobox', { name: '読める人を追加' }).fill(handle);
  await writer.getByRole('option', { name }).click();
  const remove = dialog.getByRole('button', { name: `${name}さんを外す` });
  await expect(remove).toBeVisible();
  await dialog.getByRole('button', { name: `「${title}」をタイトルにする` }).click();
  await expect(dialog.locator('[data-note-title]')).toHaveText(title);
  expect(await writer.evaluate(overflowing)).toEqual([]);
  expect(await writer.evaluate(overflowingPanels)).toEqual([]);
  await dialog.getByRole('button', { name: '指定した人だけに公開' }).click();
  await expect(dialog.getByRole('link', { name: '公開したノートを読む' })).toBeVisible();

  await reader.goto(path);
  await expect(reader.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(reader.getByRole('article')).toContainText('相談したい本文です。');
  await other.goto(path);
  await expect(other).toHaveTitle('ページが見つかりません | knowledge');
  await otherContext.close();

  await writer.goto(`${path}/edit`);
  await writer.getByRole('textbox', { name: '本文' }).fill('未公開の追記');
  await expect(saved(writer)).toBeVisible();
  await reader.reload();
  await expect(reader.getByRole('article')).toContainText('相談したい本文です。');
  await expect(reader.getByText('下書きを読む')).toHaveCount(0);
  await expect(reader.getByText('未公開の追記')).toHaveCount(0);

  await writer.goto(path);
  await writer.getByText('下書きを読む', { exact: true }).click();
  await expect(writer.getByText('未公開の追記', { exact: true })).toBeVisible();
  await expect(writer.getByRole('article')).toContainText('相談したい本文です。');
  await openVisibility(writer, path);
  await writer.getByRole('button', { name: `${name}さんを外す` }).click();
  await expect(
    writer.getByRole('region', { name: '指定読者' }).getByText('なし', { exact: true }),
  ).toBeVisible();
  await expect(writer.getByText(`読める人から外れる人: 1 人（${name}）`)).toBeVisible();
  expect(await writer.evaluate(overflowing)).toEqual([]);
  await writer.getByRole('button', { name: '変更を反映' }).click();
  await expect(writer.getByText('指定した人だけが読めるようにしました。')).toBeVisible();
  await reader.reload();
  await expect(reader).toHaveTitle('ページが見つかりません | knowledge');
});

test('共有せずに確定したあとで、指定読者から外しても共同編集者には読める', async ({
  writer,
  reader,
}) => {
  const name = unique('田中 彩香');
  const { handle } = await call<{ handle: string }>(reader, 'PATCH', '/me', {
    data: {
      baseDisplayName: (await call<{ displayName: string }>(reader, 'GET', '/me')).displayName,
      baseIntroduction: { affiliation: '', bio: '', interests: [] },
      displayName: name,
      introduction: { affiliation: '開発部', bio: '', interests: [] },
    },
  });
  const path = await write(writer, unique('限定公開の確認'), '相談したい本文です。');
  await writer.getByRole('button', { name: '公開設定へ' }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByRole('radio', { name: '指定した人だけ' }).click();
  const confirm = dialog.getByRole('button', { name: '共有せずに確定' });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog.getByRole('heading')).toContainText('共有せずに確定しました');
  await reader.goto(path);
  await expect(reader).toHaveTitle('ページが見つかりません | knowledge');
  const choices = await openVisibility(writer, path);
  await writer.getByRole('combobox', { name: '読める人を追加' }).fill(name.replace(' ', ''));
  const option = writer.getByRole('option', { name: `@${handle}` });
  await expect(option).toContainText('開発部');
  await option.click();
  const apply = writer.getByRole('button', { name: '変更を反映' });
  const applied = writer.getByText('指定した人だけが読めるようにしました。');
  await apply.click();
  await expect(applied).toBeVisible();
  await writer.getByRole('button', { name: '閉じる' }).click();
  await writer.getByRole('button', { name: '共同編集者: なし' }).click();
  const addCoEditor = writer.getByRole('combobox', { name: '共同編集者を追加' });
  await expect(addCoEditor).toBeVisible();
  await addCoEditor.fill(name.replace(' ', '　'));
  await option.click();
  await expect(writer.getByRole('button', { name: '共同編集者: 1 人' })).toBeVisible();
  await writer.keyboard.press('Escape');
  await writer.getByRole('button', { name: '公開範囲' }).click();
  await expect(choices).toBeVisible();
  const audience = writer.getByRole('region', { name: '公開先の内訳' });
  await expect(audience).toContainText('指定読者・共同編集者');
  await expect(audience.getByRole('listitem')).toHaveCount(1);
  await writer
    .getByRole('region', { name: '指定読者' })
    .getByRole('button', { name: `${name}さんを外す` })
    .click();
  await apply.click();
  await expect(applied).toBeVisible();
  await expect(audience.getByRole('listitem')).not.toContainText('指定読者');
  await expect(audience.getByRole('listitem')).toContainText('共同編集者');
  await expect(audience).toContainText(`@${handle}`);
  await reader.reload();
  await expect(reader.getByRole('article')).toContainText('相談したい本文です。');
});

test('確認中に共同編集者が増えたら公開を止め、非公開を選んでも確定する前に戻せば共同編集者が残る', async ({
  writer,
  reader,
}) => {
  const { handle, displayName } = await call<{ handle: string; displayName: string }>(
    reader,
    'GET',
    '/me',
  );
  const path = await write(writer, unique('確認中の変更'), '限定公開です。');
  await (await openVisibility(writer, path)).getByText('指定した人だけ').click();
  await writer.getByRole('button', { name: '変更を反映' }).click();
  await expect(writer.getByText('公開先を「指定した人だけ」に設定しました。')).toBeVisible();
  await writer.getByRole('button', { name: '閉じる' }).click();
  await writer.getByRole('button', { name: '公開設定へ' }).click();
  const dialog = writer.getByRole('dialog');
  const empty = dialog.getByRole('button', { name: '共有せずに確定' });
  await expect(empty).toBeEnabled();
  await call(writer, 'PUT', `${path}/co-editors/${handle}`, { data: {} });
  await empty.click();
  await expect(dialog.getByRole('alert')).toContainText(displayName);
  await dialog.getByRole('button', { name: '最新の公開先を確認' }).click();
  const audience = dialog.getByRole('region', { name: '公開先の内訳' });
  await expect(audience).toContainText(`@${handle}`);
  await dialog.getByRole('radio', { name: '非公開' }).click();
  await expect(dialog.getByRole('button', { name: '非公開で確定' })).toBeEnabled();
  await expect(audience).toHaveCount(0);
  await dialog.getByRole('radio', { name: '指定した人だけ' }).click();
  await expect(audience).toContainText(`@${handle}`);
  await dialog.getByRole('button', { name: '指定した人だけに公開' }).click();
  await expect(dialog.getByRole('link', { name: '公開したノートを読む' })).toBeVisible();
  await reader.goto(path);
  await expect(reader.getByRole('article')).toContainText('限定公開です。');
});

test('前のノートと同じ人か、並べて入れた人を、まとめて読める人に追加できる', async ({
  writer,
  reader,
  browser,
  contextOptions,
}) => {
  const otherContext = await browser.newContext(contextOptions);
  const other = await otherContext.newPage();
  await signUpToTop(other);
  const people = await Promise.all(
    [reader, other].map((page) =>
      call<{ handle: string; displayName: string }>(page, 'GET', '/me'),
    ),
  );
  const openSettings = async (title: string) => {
    await write(writer, title, '前回の続きです。');
    await writer.getByRole('button', { name: '公開設定へ' }).click();
    const dialog = writer.getByRole('dialog');
    await dialog.getByRole('radio', { name: '指定した人だけ' }).click();
    await dialog.getByRole('button', { name: 'まとめて追加' }).click();
    return dialog;
  };
  const bothAdded = async (dialog: Locator) => {
    for (const { displayName } of people) {
      await expect(dialog.getByRole('button', { name: `${displayName}さんを外す` })).toBeVisible();
    }
  };

  const first = unique('第 1 回');
  const dialog = await openSettings(first);
  const field = dialog.getByRole('textbox', { name: '名前・ユーザー名・メールアドレス' });
  await field.fill([...people.map(({ handle }) => handle), 'いない人'].join('\n'));
  await dialog.getByRole('button', { name: '入力した人を追加' }).click();
  await bothAdded(dialog);
  await expect(field).toHaveValue('いない人');
  await dialog.getByRole('button', { name: '指定した人だけに公開' }).click();
  await expect(dialog.getByRole('link', { name: '公開したノートを読む' })).toBeVisible();

  const next = await openSettings(unique('第 2 回'));
  await next.getByRole('button', { name: first }).click();
  await bothAdded(next);
  await otherContext.close();
});

test('公開範囲は、確定するまで変わらない。キャンセルしても矢印キーで通り過ぎても、読める人と共同編集者が残る', async ({
  writer,
  reader,
}) => {
  const name = unique('一緒に読む人');
  const { handle } = await call<{ handle: string }>(reader, 'PATCH', '/me', {
    data: {
      baseDisplayName: (await call<{ displayName: string }>(reader, 'GET', '/me')).displayName,
      displayName: name,
    },
  });
  const path = await write(writer, unique('相談中の案'), '相談したい本文です。');
  const coEditors = writer.getByRole('region', { name: '共同編集者' });
  const remove = { name: `${name}さんを外す` };

  // 初めての公開の前に、共同編集者を選んでおく
  await writer.getByText('共同編集者: なし').click();
  await coEditors.getByRole('combobox').fill(handle);
  await writer.getByRole('option', { name }).click();
  await expect(coEditors.getByRole('button', remove)).toBeVisible();
  await writer.keyboard.press('Escape');

  await writer.getByRole('button', { name: '公開設定へ' }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByRole('radio', { name: '非公開' }).click();
  await expect(dialog.getByText(`共同編集者から外れる人: 1 人（${name}）`)).toBeVisible();
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  const audience = await openVisibility(writer, path);
  await expect(audience.getByRole('radio', { name: '公開', exact: true })).toBeChecked();
  await expect(writer.getByText('共同編集者: 1 人')).toBeVisible();
  await writer.getByRole('button', { name: '閉じる' }).click();

  // 指定した人だけに公開してから、選択肢を左右のキーで動かす
  await writer.getByRole('button', { name: '公開設定へ' }).click();
  await dialog.getByRole('radio', { name: '指定した人だけ' }).click();
  await dialog.getByRole('combobox', { name: '読める人を追加' }).fill(handle);
  await writer.getByRole('option', { name }).click();
  await dialog.getByRole('button', { name: '指定した人だけに公開' }).click();
  await expect(dialog.getByRole('link', { name: '公開したノートを読む' })).toBeVisible();
  await openVisibility(writer, path);
  await audience.getByRole('radio', { name: '指定した人だけ' }).focus();
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowRight']) await writer.keyboard.press(key);
  await expect(audience.getByRole('radio', { name: '非公開' })).toBeChecked();
  await expect(writer.getByText('まだ反映していません。')).toBeVisible();
  await reader.goto(path);
  await expect(reader.getByRole('article')).toContainText('相談したい本文です。');
  await openVisibility(writer, path);
  await expect(audience.getByRole('radio', { name: '指定した人だけ' })).toBeChecked();
  await expect(
    writer.getByRole('region', { name: '指定読者' }).getByRole('button', remove),
  ).toBeVisible();
  await expect(writer.getByText('共同編集者: 1 人')).toBeVisible();
});

test('狭い画面で一覧、本文、コメントへ直接移れる', async ({ writer, browserName }) => {
  const title = unique('長いノート');
  const id = await published(writer, {
    title,
    markdown: Array.from({ length: 17 }, (_, i) => `## 節${i}`).join('\n\n'),
  });
  await writer.setViewportSize({ width: 320, height: 568 });
  await writer.goto('/');
  await expect(writer.getByRole('link', { name: 'ノート一覧へ' })).toBeAttached();
  // macOS の WebKit ではリンクも順にたどるキーは Option+Tab
  await writer.keyboard.press(
    browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab',
  );
  await expect(writer.getByRole('link', { name: 'ノート一覧へ' })).toBeFocused();
  await writer.keyboard.press('Enter');
  await expect(writer.getByRole('region', { name: 'すべての更新', exact: true })).toBeFocused();
  await writer.goto(`/notes/${id}`);
  await expect(writer.getByRole('link', { name: 'ノート一覧へ' })).toHaveCount(0);
  await writer.getByRole('link', { name: '本文へ', exact: true }).press('Enter');
  await expect(writer.locator('.note-body[data-heading-links]')).toBeFocused();
  await writer.getByRole('link', { name: 'コメントへ', exact: true }).press('Enter');
  await expect(writer.getByRole('heading', { name: 'コメント', exact: true })).toBeFocused();
  await writer.goto('/notes/new');
  await expect(writer.getByRole('heading', { level: 1, name: '新しいノート' })).toHaveCount(1);
  await writer.goto('/me');
  await expect(
    writer.getByRole('region', { name: 'ノート別の読者数と反応の表', exact: true }),
  ).toBeVisible();
  await expect(writer.getByRole('region', { name: 'ノートごとの反応' })).toHaveCount(1);
});

for (const range of ['一部', '全部']) {
  for (const outcome of ['取消', '通信失敗']) {
    test(`本文の${range}を選択して添付し、${outcome}の後に読み直しても原稿が残る`, async ({
      writer,
    }) => {
      const text = '受領時の注意。金曜17時までに返却。';
      const path = await write(writer, unique('返却'), text);
      const body = writer.getByRole('textbox', { name: '本文' });
      const selection = range === '全部' ? text : '金曜17時までに返却。';
      await body.click();
      await writer.keyboard.press('End');
      for (let i = 0; i < selection.length; i++) await writer.keyboard.press('Shift+ArrowLeft');
      await expect.poll(() => writer.evaluate(() => getSelection()?.toString())).toBe(selection);

      const upload = Promise.withResolvers<void>();
      await writer.route('**/api/v1/attachments', async (route) => {
        await upload.promise;
        await route.abort();
      });
      const request = writer.waitForRequest('**/api/v1/attachments');
      await writer.locator('input[type="file"]').setInputFiles({
        name: '資料.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from(PDF),
      });
      await request;
      if (outcome === '通信失敗') {
        upload.resolve();
        await expect(writer.getByRole('button', { name: '「資料.pdf」を再試行' })).toBeVisible();
      }
      await writer.getByRole('button', { name: '「資料.pdf」の添付を取り消す' }).click();
      upload.resolve();
      await expect(body).toHaveText(text);
      await body.click();
      await writer.keyboard.press('End');
      await writer.keyboard.insertText('追記');
      await expect(saved(writer)).toBeVisible();
      const draft = await call<{ markdown: string }>(writer, 'GET', `${path}/draft`);
      expect(draft.markdown).toBe(`${text}追記`);
      await writer.reload();
      await expect(body).toHaveText(draft.markdown);
    });
  }
}

test('まとめて添付した写真の 1 枚が送れないとき、スマホの幅でもどれか分かり、公開のボタンの下からその行へ移れる', async ({
  writer,
}) => {
  await writer.setViewportSize({ width: 390, height: 844 });
  await write(writer, unique('写真の手順'), '手順を写真で示します。');
  const body = writer.getByRole('textbox', { name: '本文' });
  const photo = await writer.screenshot({ type: 'jpeg', scale: 'css' });
  // 保存とプレビューを止めておき、終わる前とあとでボタンの場所を比べる。動くと、押している途中に外れて押せない
  const save = await holdRequests(writer, '**/api/v1/notes/*');
  const preview = await holdRequests(writer, '**/api/v1/preview');
  await writer.locator('input[type="file"]').setInputFiles([
    { name: 'IMG_1001.jpg', mimeType: 'image/jpeg', buffer: photo },
    { name: 'IMG_2000.HEIC', mimeType: 'image/heic', buffer: Buffer.from('ftypheic\0') },
    { name: 'IMG_1002.jpg', mimeType: 'image/jpeg', buffer: photo },
  ]);
  const edit = body.getByRole('button', { name: '画像を編集' });
  await expect(edit).toHaveCount(2);
  const failed = body.getByText('「IMG_2000.HEIC」をアップロードできませんでした');
  await expect(failed).toBeVisible();
  const mark = await boxOf(failed);
  // 前の写真の「画像を編集」と、次の写真の文字は、失敗の印と同じ行にない
  expect((await boxOf(edit.first())).bottom).toBeLessThanOrEqual(mark.top + 1);
  const next = await boxOf(body.getByText('IMG_1002', { exact: true }));
  expect(next.top).toBeGreaterThanOrEqual(mark.bottom - 1);

  await writer.getByRole('tab', { name: 'プレビュー' }).click();
  await expect(body).toBeHidden();
  const jump = writer.getByRole('button', { name: '失敗した添付へ移動' });
  await Promise.all([save.held, preview.held]);
  const waiting = await boxOf(jump);
  save.release();
  await expect(writer.getByText('添付は未保存')).toBeAttached();
  expect(await boxOf(jump)).toEqual(waiting);
  preview.release();
  await expect(writer.getByRole('img', { name: 'IMG_1002' })).toBeVisible();
  expect(await boxOf(jump)).toEqual(waiting);
  await jump.click();
  const row = writer.getByRole('listitem').filter({ hasText: 'IMG_2000.HEIC' });
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
  await row.getByRole('button', { name: '「IMG_2000.HEIC」の添付を取り消す' }).click();
  await publish(writer, '公開設定へ');
});

test('10 万字の原稿が自動保存され、公開した全文を読者が読める', async ({ writer, reader }) => {
  const path = await write(writer, unique('長い原稿'), '冒頭');
  const end = '末尾を確認。';
  const text = '冒頭'.padEnd(100_000 - end.length, '資料の内容です。') + end;
  const body = writer.getByRole('textbox', { name: '本文' });
  await body.press('ControlOrMeta+End');
  await writer.keyboard.insertText(text.slice(2));
  await expect(saved(writer)).toBeVisible();
  const draft = await call<{ markdown: string }>(writer, 'GET', `${path}/draft`);
  expect(draft.markdown).toBe(text);
  await publish(writer, '公開設定へ');
  await reader.goto(path);
  await expect(reader.getByRole('article')).toContainText(text);
});

test('長い索引の31件目も後から照合でき、未作成と同名の候補を区別する', async ({
  writer,
  reader,
}) => {
  const prefix = unique('確認用語');
  const titles = Array.from({ length: 32 }, (_, i) => prefix + (i + 1));
  const index = await published(writer, {
    title: unique('長い索引'),
    markdown: titles.map((name) => `[[${name}]]`).join('、'),
  });
  const title = `${prefix}31`;
  const target = await published(writer, { title, markdown: '定義' });
  const earlier = await published(writer, { title: `${prefix}30`, markdown: '手前の定義' });
  const hidden = await published(writer, { title, markdown: '非公開の定義' });
  await call(writer, 'PUT', `/notes/${hidden}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  await reader.goto(`/notes/${index}`);
  const article = reader.getByRole('article');
  const check = (name: string) => article.getByRole('button', { name: `「${name}」を確認` });
  await expect(article.getByRole('link', { name: `${prefix}30`, exact: true })).toHaveAttribute(
    'href',
    `/notes/${earlier}`,
  );
  await expect(check(title)).toBeEnabled();
  await check(title).focus();
  await check(title).press('Enter');
  await expect(article.locator(`a[href="/notes/${target}"]`)).toBeFocused();
  await expect(article.locator(`a[href="/notes/${hidden}"]`)).toHaveCount(0);
  await check(`${prefix}32`).click();
  await expect(article.getByRole('link', { name: `「${prefix}32」を新規作成` })).toBeVisible();
  await published(writer, { title, markdown: '別の定義' });
  await reader.reload();
  await check(title).click();
  await expect(article.getByRole('link', { name: new RegExp(`${title} #`) })).toHaveCount(2);
  await reader.route('**/api/v1/notes/title-candidates', (route) => route.abort());
  await check(`${prefix}32`).click();
  await expect(
    article.getByText('確認できませんでした。隣のリンクから検索できます。'),
  ).toBeVisible();
  await expect(article.getByRole('link', { name: `「${prefix}32」を検索` })).toHaveAttribute(
    'href',
    new RegExp(encodeURIComponent(`${prefix}32`)),
  );
});

test('追補を読める間だけ、元の規程とその旧版から現行候補も開ける', async ({ writer, reader }) => {
  const make = (title: string) => published(writer, { title, markdown: '適用期間' });
  const a = await make('規程');
  const b = await make('追補');
  const c = await make('新年度');
  for (const [id, successorId] of [
    [a, b],
    [b, c],
  ] as const) {
    await call(writer, 'PUT', `/notes/${id}/status`, { data: { status: 'outdated', successorId } });
  }
  for (const path of [`/notes/${a}`, `/notes/${a}/revisions/1?view=full`]) {
    await reader.goto(path);
    const guide = reader.getByRole('note').filter({ hasText: '現行候補' });
    await expect(guide.getByRole('link', { name: '追補' })).toHaveAttribute('href', `/notes/${b}`);
    await expect(guide.getByRole('link', { name: '新年度' })).toHaveAttribute(
      'href',
      `/notes/${c}`,
    );
  }
  await call(writer, 'PUT', `/notes/${b}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  await reader.goto(`/notes/${a}`);
  const guide = reader.getByRole('note').filter({ hasText: '情報は古い' });
  await expect(guide).toBeVisible();
  await expect(guide).not.toContainText(/追補|新年度|現行候補/);
});

test('非公開の先が見えて案内が循環したら、現在と版の全文で止める', async ({ writer, reader }) => {
  const a = await published(writer, { title: '春の規程', markdown: '春の原文' });
  const b = await published(reader, { title: '夏の規程', markdown: '夏の原文' });
  const c = await published(reader, { title: '秋の規程', markdown: '秋の原文' });
  const visibility = (visibility: 'private' | 'public') =>
    call(reader, 'PUT', `/notes/${c}/visibility`, { data: { visibility, publishedRevision: 1 } });
  const link = (page: Page, id: string, successorId: string) =>
    call(page, 'PUT', `/notes/${id}/status`, { data: { status: 'outdated', successorId } });
  await visibility('private');
  await link(reader, b, c);
  await link(reader, c, a);
  await link(writer, a, b);
  await writer.setViewportSize({ width: 390, height: 844 });
  const notice = writer.getByRole('note').filter({ hasText: '情報は古い' });
  await writer.goto(`/notes/${a}`);
  await expect(notice.getByRole('link', { name: '夏の規程' })).toBeVisible();
  await visibility('public');
  for (const path of [`/notes/${a}`, `/notes/${a}/revisions/1?view=full`]) {
    await writer.goto(path);
    await expect(notice).toContainText('すでに通ったノートに戻ります');
    await expect(notice.locator('a')).toHaveCount(0);
  }
  await expect(writer.getByRole('article').locator('pre')).toHaveText('春の原文');
  await visibility('private');
  await writer.reload();
  await expect(notice.getByRole('link', { name: '夏の規程' })).toBeVisible();
  await expect(notice).not.toContainText('秋の規程');
});

test('版の全文は当時の原文を保ち、後継を非公開にしたら題もリンクも出さない', async ({
  writer,
  reader,
}) => {
  const id = await published(writer, { title: '旧規程', markdown: '上限は72,000円' });
  const successor = await published(writer, { title: '新しい規程', markdown: '上限は162,000円' });
  await call(writer, 'PUT', `/notes/${id}/status`, {
    data: { status: 'outdated', successorId: successor },
  });
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto(`/notes/${id}`);
  await reader.getByRole('button', { name: 'ノートのリンクをコピー' }).click();
  const panel = reader.getByRole('dialog', { name: 'ノートのリンクをコピー' });
  // 狭い画面のアイコンの大きさで選択肢を固定すると、文字が隣のボタンに重なる。
  for (const name of [
    '最新のバージョンへのリンクをコピー',
    'バージョン 1 の全文へのリンクをコピー',
  ]) {
    const button = panel.getByRole('button', { name });
    await expect(button).toBeVisible();
    expect(await button.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(
      true,
    );
  }
  await reader.goto(`/notes/${id}/revisions/1?view=full`);
  const article = reader.getByRole('article');
  await expect(article.locator('pre')).toHaveText('上限は72,000円');
  await expect(article.getByRole('link', { name: '新しい規程' })).toHaveAttribute(
    'href',
    `/notes/${successor}`,
  );
  await call(writer, 'PUT', `/notes/${successor}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  await reader.reload();
  await expect(article.getByRole('note')).toContainText('情報は古い');
  await expect(article).not.toContainText('新しい規程');
  await expect(article.locator(`a[href="/notes/${successor}"]`)).toHaveCount(0);
  await article.getByRole('link', { name: '現在のノートを開く' }).click();
  await expect(reader).toHaveURL(`/notes/${id}`);
});

test('指定した人だけの全文リンクは、改訂後に閲覧だけの人が開けなくなることを選ぶ前に知らせる', async ({
  writer,
  reader,
}) => {
  const { handle } = await call<{ handle: string }>(reader, 'GET', '/me');
  const first = await draft(writer, { title: '限定の見積', markdown: '当初の金額' });
  const path = `/notes/${first.id}`;
  const audience = { visibility: 'restricted', readers: [handle] };
  await call(writer, 'POST', `${path}/publish`, {
    headers: { 'If-Match': String(first.version) },
    data: { visibility: first.visibility, publishedRevision: null, audience },
  });
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto(path);
  await reader.getByRole('button', { name: 'ノートのリンクをコピー' }).click();
  const panel = reader.getByRole('dialog', { name: 'ノートのリンクをコピー' });
  await expect(panel).toContainText('閲覧だけの人は以前のバージョンを開けません');
  await expect(
    panel.getByRole('button', { name: 'バージョン 1 の全文へのリンクをコピー' }),
  ).toBeVisible();
  const full = `${path}/revisions/1?view=full`;
  await reader.goto(full);
  await expect(reader.getByRole('article').locator('pre')).toHaveText('当初の金額');
  const current = await call<{ version: number }>(writer, 'GET', `${path}/draft`);
  const changed = await call<{ version: number }>(writer, 'PATCH', path, {
    data: { markdown: '改訂後の金額' },
    headers: { 'If-Match': String(current.version) },
  });
  await call(writer, 'POST', `${path}/publish`, {
    data: { ...audience, publishedRevision: 1 },
    headers: { 'If-Match': String(changed.version) },
  });
  await reader.reload();
  await expect(reader.getByText('ページが見つかりません', { exact: true }).first()).toBeVisible();
  expect(await reader.content()).not.toContain('当初の金額');
  await reader.goto(path);
  await expect(reader.getByText('改訂後の金額', { exact: true }).first()).toBeVisible();
});

test('選んで写した箇条書きの記号と済み・未済が、文字だけの貼り付けに残る', async ({ writer }) => {
  const id = await published(writer, {
    title: unique('議事録'),
    markdown:
      '## 決まったこと\n\n- 発表は 3 月\n  1. 会場は本社\n\n## やること\n\n- [x] 予約\n- [ ] 案内を送る\n\n:::details 補足\n畳んだ説明\n:::\n',
  });
  await writer.goto(`/notes/${id}`);
  const body = writer.locator('.note-body');
  await expect(body.getByRole('heading', { name: 'やること' })).toBeVisible();
  const copied = await body.evaluateHandle((element) => {
    getSelection()?.selectAllChildren(element);
    // 約束をそのまま返すと、写す前にここで待ち続ける
    return {
      data: new Promise<{ text: string; html: string }>((resolve) =>
        document.addEventListener('copy', (event) =>
          resolve({
            text: event.clipboardData?.getData('text/plain') ?? '',
            html: event.clipboardData?.getData('text/html') ?? '',
          }),
        ),
      ),
    };
  });
  await writer.keyboard.press('ControlOrMeta+c');
  const { text, html } = await copied.evaluate(({ data }) => data);
  expect(text.split('\n').filter((line) => line.trim())).toEqual([
    '決まったこと',
    '- 発表は 3 月',
    '  1. 会場は本社',
    'やること',
    '- [x] 予約',
    '- [ ] 案内を送る',
    '補足',
  ]);
  // 書式つきの中身にも、済み・未済が残り、閉じた折りたたみの中身は入らない
  expect(html.match(/<input[^>]*>/g)?.map((input) => input.includes(' checked'))).toEqual([
    true,
    false,
  ]);
  expect(html).toContain('補足');
  expect(html).not.toContain('畳んだ説明');
});

test('長いノートの末尾を書いているまま、スクロールせずに公開設定を開ける', async ({ writer }) => {
  await writer.setViewportSize({ width: 375, height: 667 });
  const body = Array.from({ length: 80 }, (_, i) => `${i + 1} 行目`).join('\n\n');
  await write(writer, unique('長い手順'), body);
  await expect(writer.getByRole('textbox', { name: 'タイトル' })).not.toBeInViewport();
  const open = writer.getByRole('button', { name: '公開設定へ' });
  await expect(open).toBeInViewport({ ratio: 1 });
  const dialog = writer.getByRole('dialog');
  await open.click();
  await expect(dialog.getByRole('button', { name: '全員に公開' })).toBeVisible();
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await writer.keyboard.press('ControlOrMeta+Enter');
  await expect(dialog.getByRole('button', { name: '全員に公開' })).toBeVisible();
});

test('長いノートを読み終えたところから編集を開くと末尾から書け、上に戻っても 1 回で末尾に移れる', async ({
  writer,
}) => {
  await writer.setViewportSize({ width: 375, height: 667 });
  const title = unique('長い記録');
  const body = Array.from({ length: 80 }, (_, i) => `${i + 1} 行目`).join('\n\n');
  const path = await write(writer, title, body);
  await publish(writer, '公開設定へ');
  await writer.goto(path);
  await writer.getByRole('link', { name: '編集する' }).last().click();
  const editor = writer.getByRole('textbox', { name: '本文' });
  await expect(editor).toBeFocused();
  await expect(editor.getByText('80 行目', { exact: true })).toBeInViewport({ ratio: 1 });
  await writer.keyboard.type('に追記');
  await expect(editor.getByText('80 行目に追記', { exact: true })).toBeInViewport({ ratio: 1 });
  await writer.keyboard.press('ControlOrMeta+Home');
  await expect(editor.getByText('1 行目', { exact: true })).toBeInViewport();
  await writer.getByRole('button', { name: '末尾へ移動' }).click();
  await writer.keyboard.type('2');
  await expect(editor.getByText('80 行目に追記2', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(writer.getByRole('status').getByText('保存済み')).toBeVisible();
});
