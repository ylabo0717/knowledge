import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import axe from 'axe-core';
import {
  awkwardAnnouncement,
  awkwardDraft,
  call,
  draft,
  editElsewhere,
  type Places,
  suggestAwkwardly,
} from './awkward-data.ts';
import {
  offColorPins,
  offScaleText,
  overlappingControls,
  rivalPrimaries,
  textSteps,
  unevenButtons,
  unevenFields,
  unevenNumbers,
} from './design.ts';
import { overflowing, overflowingPanels, touching } from './layout.ts';
import { chooseLocale, expect, requestCode, signInAsAdmin, test, unique } from './people.ts';
import { ADMIN_STATE, SWEEP_TAG, savedPlaces } from './sweep-data.ts';

/** 画面のすべてのページと、開くパス（1 つのページに形が 2 つあれば、どちらも）。ページを足したらここにも足す（足し忘れるとテストが落ちる） */
const PAGES: Record<string, (places: Places) => string | string[]> = {
  '/': () => '/',
  '/about': () => '/about',
  '/admin': () => '/admin',
  '/admin/attachments': () => '/admin/attachments',
  '/admin/audit-logs': () => '/admin/audit-logs',
  '/admin/deliveries': () => '/admin/deliveries',
  '/admin/notes/[id]': ({ note }) => `/admin/notes/${note}`,
  '/admin/settings': () => '/admin/settings',
  '/admin/settings/about': () => '/admin/settings/about',
  '/admin/settings/announcement': () => '/admin/settings/announcement',
  '/admin/settings/login': () => '/admin/settings/login',
  '/admin/settings/mail': () => '/admin/settings/mail',
  '/admin/settings/mail-templates': () => '/admin/settings/mail-templates',
  '/admin/settings/mail-templates/[kind]': () => '/admin/settings/mail-templates/link',
  '/admin/settings/semantic-search': () => '/admin/settings/semantic-search',
  '/admin/settings/usage-records': () => '/admin/settings/usage-records',
  '/admin/settings/sso': () => '/admin/settings/sso',
  '/admin/usage': () => '/admin/usage',
  '/admin/usage/notes': () => '/admin/usage/notes',
  '/admin/usage/read': () => '/admin/usage/read',
  '/admin/usage/write': () => '/admin/usage/write',
  '/admin/webhooks': () => '/admin/webhooks',
  '/attachments/[id]': ({ attachment, pdf, csv, note }) => [
    `/attachments/${attachment}`,
    `/attachments/${pdf}?source=${note}`,
    `/attachments/${csv}?source=${note}`,
  ],
  '/bookmarks': () => '/bookmarks',
  '/books': () => ['/books', '/books?q=never_ends_404'],
  '/books/[id]': ({ book }) => `/books/${book}`,
  '/books/[id]/edit': ({ book }) => `/books/${book}/edit`,
  '/books/new': () => '/books/new',
  '/help': () => '/help',
  '/help/[slug]': () => '/help/getting-started',
  '/login': () => '/login',
  '/login/link': () => '/login/link',
  '/me': () => '/me',
  '/me/notes': () => '/me/notes',
  '/me/notes/[id]': ({ draft }) => `/me/notes/${draft}`,
  // 長いタグでは上のリンクが折り返して並ばないので、短いタグで開く
  '/me/notes/tasks': () => ['/me/notes/tasks', '/me/notes/tasks?tag=Go'],
  '/me/notes/today': () => '/me/notes/today',
  '/me/years/[year]': ({ year }) => `/me/years/${year}`,
  // 本から開いた形では、本の目次と前後のノートへのリンクが、ふだんの読む画面に加わる
  '/notes/[id]': ({ note, changed, theirs, book }) => [
    `/notes/${note}`,
    `/notes/${note}?book=${book}`,
    `/notes/${changed}`,
    `/notes/${theirs}`,
  ],
  '/notes/[id]/edit': ({ note }) => `/notes/${note}/edit`,
  '/notes/[id]/revisions': ({ note }) => `/notes/${note}/revisions`,
  '/notes/[id]/revisions/[number]': ({ note }) => `/notes/${note}/revisions/1`,
  '/notes/new': () => '/notes/new',
  '/notifications': () => '/notifications',
  '/search': () => '/search?q=never_ends_404',
  '/settings': () => '/settings',
  '/requests/[id]': ({ request }) => `/requests/${request}`,
  '/settings/tokens': () => '/settings/tokens',
  '/settings/tokens/[tokenId]/revert': ({ token }) => `/settings/tokens/${token}/revert`,
  '/tags': () => '/tags',
  '/tags/[tag]': ({ tag }) => `/tags/${encodeURIComponent(tag)}`,
  '/trash': () => '/trash',
  '/usage-records': () => '/usage-records',
  '/users/[handle]': ({ handle }) => `/users/${handle}`,
  '/welcome': () => '/welcome',
};

/** ログインする前と、ログインを終える前に開くページ */
const BEFORE_LOGIN = ['/login', '/login?sso=link_code', '/login/link', '/welcome'];

/**
 * 開く言語と幅。WCAG の検査はこの幅で行う。読み込みに時間がかかるので、ページを開くのは言語ごとに 1 回だけにする。
 * 日本語を最後にし、続けて日本語の名前でログインの画面を操作できるようにする。
 * 開くもの（確かめるダイアログなど）は、語が長くて崩れやすい英語では文字を 200% に広げて、日本語ではいちばん狭い幅で調べる
 */
const VISITS = [
  { locale: 'en', width: 1280, largeText: true },
  { locale: 'ja', width: 320, largeText: false },
] as const;

/** はみ出しと折れ方を調べる幅。開き直さずに、開いたまま画面の幅だけを変える */
const WIDTHS = [320, 375, 480, 1280];
/** 文字を 200% に広げて調べる幅（WCAG 1.4.4） */
const LARGE_TEXT_WIDTH = 390;
/** 指で使う端末として調べる幅。押しやすい大きさに広げたものが、隣とずれるのは指で使う端末だけ */
const TOUCH_WIDTH = 820;
const HEIGHT = 900;

/** 1 つのページで重なっている id。URL の `#…` や読み上げの結び付けが、別の所を指す */
function duplicatedIds(): string[] {
  const ids = [...document.querySelectorAll('[id]')].map(({ id }) => id);
  const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
  return repeated.length === 0 ? [] : [`id の重なり: ${repeated.join(' ')}`];
}

/**
 * すぐ下の項目名などで、同じ言葉をくり返している見出し（「表示名」の見出しの下に、また「表示名」）。
 * 「共同編集者: なし」のように値が続く見出しは、値の前の名前で比べる。利用者が書いた本文は数えない
 */
function repeatedHeadings(root: Element): string[] {
  const HEADING = 'h1, h2, h3, h4, h5, h6, legend, summary';
  const found: string[] = [];
  let heading: Element | null = null;
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const element = texts.currentNode.parentElement;
    const text = texts.currentNode.textContent?.trim();
    if (!text || !element?.checkVisibility() || element.closest('.sr-only, .note-body')) continue;
    if (heading?.contains(element)) continue;
    if (heading?.textContent.split(':')[0]?.trim() === text)
      found.push(`見出し「${text}」のすぐ下に、同じ言葉がまたある`);
    heading = element.closest(HEADING);
  }
  return found;
}

/** 隣に場所を取られ、2 文字分ほどの幅しか残らずに、1、2 文字ずつ縦に折れている文字 */
function squeezed(): string[] {
  const boxOf = (element: Element): Element =>
    getComputedStyle(element).display === 'inline' && element.parentElement
      ? boxOf(element.parentElement)
      : element;
  const found: string[] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (texts.nextNode()) {
    const element = texts.currentNode.parentElement;
    const text = texts.currentNode.textContent?.trim() ?? '';
    // 読み上げだけの文字は 1px の枠に入れてあるので、いつも折れている
    if (text.length < 3 || !element?.checkVisibility() || element.closest('.sr-only')) continue;
    const box = boxOf(element);
    const { fontSize, paddingLeft, paddingRight } = getComputedStyle(box);
    const room = box.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
    if (room >= Number.parseFloat(fontSize) * 2.5) continue;
    range.selectNodeContents(texts.currentNode);
    const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
    if (lines > 1) found.push(`「${text}」が ${lines} 行に折れる: ${box.outerHTML.slice(0, 160)}`);
  }
  return found;
}

/**
 * Windows のコントラストテーマで、地の色と同じになって消えるもの。グラフの棒・凡例・印のような、
 * 文字も枠もなく塗った色だけで見せるものは、forced-color-adjust-none などで色を残す
 */
async function vanishing(page: Page): Promise<string[]> {
  const painted = await page.evaluateHandle(() =>
    [...document.body.querySelectorAll('*')].filter((element) => {
      const { width, height } = element.getBoundingClientRect();
      return (
        element.childNodes.length === 0 &&
        // 入力欄は、文字を中の要素ではなく値で持つ
        !element.matches('input, textarea') &&
        // 細い線は区切りの飾り
        Math.min(width, height) >= 4 &&
        element.checkVisibility() &&
        getComputedStyle(element).backgroundColor !== 'rgba(0, 0, 0, 0)'
      );
    }),
  );
  await page.emulateMedia({ forcedColors: 'active' });
  const gone = await painted.evaluate((elements) => {
    const colorBehind = (element: Element): string => {
      const parent = element.parentElement;
      if (parent === null) return 'rgb(255, 255, 255)';
      const { backgroundColor } = getComputedStyle(parent);
      // コントラストテーマでは、透明な地の色が rgba(255, 255, 255, 0) になる
      return /^rgba\(.*, 0\)$/.test(backgroundColor) ? colorBehind(parent) : backgroundColor;
    };
    return elements
      .filter((element) => {
        const { backgroundColor, borderTopWidth } = getComputedStyle(element);
        return borderTopWidth === '0px' && backgroundColor === colorBehind(element);
      })
      .map((element) => element.outerHTML.slice(0, 160));
  });
  await page.emulateMedia({ forcedColors: null });
  await painted.dispose();
  return gone.length === 0
    ? []
    : [`コントラストテーマで ${gone.length} か所の色が消える: ${gone[0]}`];
}

/** 読み上げとキーボードの問題（WCAG 2.2 の A と AA）。見える文字を名前に含まないボタンは、音声の操作で押せない */
async function violations(page: Page): Promise<string[]> {
  await page.evaluate(axe.source);
  const results = await page.evaluate(() =>
    axe.run(document, {
      // 使わない結果（合格した要素の一覧など）を組み立てさせない
      resultTypes: ['violations'],
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      // 試験中の規則なので、名指ししないと動かない
      rules: { 'label-content-name-mismatch': { enabled: true } },
    }),
  );
  return results.violations.map(
    ({ id, help, nodes }) =>
      `${id}（${help}）${nodes.length} か所: ${nodes[0]?.html.slice(0, 200)}`,
  );
}

/** デザインの決まりから外れた文字・ボタン・入力欄 */
const outOfShape = async (page: Page): Promise<string[]> => [
  ...(await page.evaluate(offScaleText, textSteps)),
  ...(await page.evaluate(unevenButtons)),
  ...(await page.evaluate(unevenFields)),
  ...(await page.evaluate(overlappingControls)),
  ...(await page.evaluate(rivalPrimaries)),
  ...(await page.evaluate(unevenNumbers)),
  ...(await page.evaluate(offColorPins)),
];

/**
 * ページの中のボタンで開くもの（確かめるダイアログなど）を順に開いて見つけた、崩れ。
 * 一覧の行ごとに同じボタンが並ぶので、先頭の行だけを開く
 */
async function openedProblems(page: Page): Promise<string[]> {
  const found: string[] = [];
  const panel = page.locator('[role=dialog]:visible, [role=alertdialog]:visible');
  for (const button of await page
    .locator(
      'main [aria-haspopup=dialog]:not(:disabled, [aria-disabled=true], li:not(:first-child) *, tbody tr:not(:first-child) *):visible',
    )
    .all()) {
    await button.click();
    await expect(panel).toHaveCount(1);
    // 開いてから中身を読み込むものは、出そろうのを待つ
    await expect(
      panel.getByRole('status').filter({ hasText: /^(読み込み中|Loading)/ }),
    ).toHaveCount(0);
    found.push(...(await page.evaluate(overflowingPanels)), ...(await page.evaluate(touching)));
    found.push(...(await panel.evaluate(repeatedHeadings)), ...(await outOfShape(page)));
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  }
  return found;
}

/**
 * 表を開いたり幅を変えたりしたあと、ResizeObserver による変更が描画に反映されるまで待つ。
 * 横に送れる領域（表・コードなど）に印（data-overflow）と Tab で止まる指定を付けるのは、その部分の JavaScript が動き出してからで、
 * 遅い機械ではヘッダーのボタンより何フレームもあとになる。印がそろうのを待ち、付く前の画面を調べない。付かないままなら、ここで落ちる
 */
async function waitForLayout(page: Page) {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expect
    .poll(() => page.evaluate(unmarkedScrollAreas), { message: '横に送れるのに、印がない領域' })
    .toEqual([]);
}

/**
 * 横に送れるのに、続きがあることを示す印がまだない領域。印がなくてよいものは除く。
 * 読み上げない図（aria-hidden）と、中に Tab で止まるものがあるもの（エディターなど）
 */
function unmarkedScrollAreas(): string[] {
  return [...document.body.querySelectorAll('*:not([data-overflow])')]
    .filter(
      (element) =>
        element.scrollWidth > element.clientWidth &&
        /^(auto|scroll)$/.test(getComputedStyle(element).overflowX) &&
        !element.closest('[aria-hidden="true"]') &&
        !element.querySelector(
          'a[href], button, input, select, textarea, summary, [tabindex="0"], [contenteditable="true"]',
        ) &&
        element.checkVisibility(),
    )
    .map((element) => element.outerHTML.slice(0, 160));
}

/** いま開いている画面の問題。幅を変えて調べるので、終わると画面の幅が変わっている */
async function inspect(page: Page): Promise<string[]> {
  // 畳んである中身（出典、数の表など）も調べる
  await page.evaluate(() => {
    for (const details of document.querySelectorAll('details')) details.open = true;
  });
  await waitForLayout(page);
  const found = [
    ...(await violations(page)),
    ...(await page.evaluate(duplicatedIds)),
    ...(await page.locator('body').evaluate(repeatedHeadings)),
  ];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: HEIGHT });
    await waitForLayout(page);
    // ScrollArea は横にあふれたときだけ名前付きの領域になるので、両言語とも最も狭い幅で調べる。
    // landmark-unique は WCAG のタグに含まれないため、violations とは別に実行する。
    if (width === 320) {
      const duplicates = await page.evaluate(async () => {
        const result = await axe.run(document, { runOnly: ['landmark-unique'] });
        return result.violations.flatMap(({ nodes }) => nodes.map((node) => node.html));
      });
      found.push(...duplicates.map((html) => `幅 ${width}px で領域名が重複: ${html}`));
    }
    const broken = [
      ...(await page.evaluate(overflowing)),
      ...(await page.evaluate(squeezed)),
      ...(await page.evaluate(touching)),
      ...(await outOfShape(page)),
    ];
    found.push(...broken.map((problem) => `幅 ${width}px で、${problem}`));
  }
  found.push(...(await vanishing(page)));
  if ((await page.locator('main td').count()) > 0)
    found.push(...(await asTouchDevice(page, () => page.evaluate(unevenNumbers))));
  return found;
}

/** 指で使う端末（pointer: coarse）として描いている間だけ、調べる */
async function asTouchDevice(page: Page, look: () => Promise<string[]>): Promise<string[]> {
  const drawnFor = (touch: boolean) =>
    page.waitForFunction((on) => matchMedia('(pointer: coarse)').matches === on, touch);
  await page.setViewportSize({ width: TOUCH_WIDTH, height: HEIGHT });
  const browser = await page.context().newCDPSession(page);
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await drawnFor(true);
  await waitForLayout(page);
  const found = await look();
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await drawnFor(false);
  await browser.detach();
  return found.map((problem) => `指で使う幅 ${TOUCH_WIDTH}px の端末で、${problem}`);
}

/** 狭い画面で、ブラウザーの設定の文字を 200% に広げている間だけ、調べる。html の font-size を変えるのでは、メディアクエリーの rem が広がらない */
async function withLargeText(page: Page, look: () => Promise<string[]>): Promise<string[]> {
  await page.setViewportSize({ width: LARGE_TEXT_WIDTH, height: HEIGHT });
  const browser = await page.context().newCDPSession(page);
  const standard = 16;
  await browser.send('Page.setFontSizes', { fontSizes: { standard: standard * 2 } });
  await expect(page.locator('html')).toHaveCSS('font-size', `${standard * 2}px`);
  const found = await look();
  await browser.send('Page.setFontSizes', { fontSizes: { standard } });
  await browser.detach();
  return found;
}

/** path を開いて見つけた問題。largeText なら、文字を 200% に広げても調べる */
async function problems(page: Page, path: string, largeText: boolean): Promise<string[]> {
  const errors: string[] = [];
  const onError = (error: Error) => errors.push(`例外: ${error.message}`);
  page.on('pageerror', onError);
  await page.goto(path);
  // ヘッダーのボタンの名前は、画面が動き出して自分を取り終えると替わる
  if (BEFORE_LOGIN.includes(path))
    await expect(page.locator('main form, main button').first()).toBeVisible();
  else await expect(page.getByRole('button', { name: /^(メニュー（|Menu \()/ })).toBeVisible();
  // 題と中身はあとから届くことがある。今日のメモのように題のないページは、移った先の題を待つ
  await expect(page).toHaveTitle(path === '/' ? 'knowledge' : / \| knowledge$/);
  await expect(page.getByRole('status', { name: /^(読み込み中|Loading)$/ })).toHaveCount(0);
  const failed = page.getByRole('heading', {
    name: /^(ページを表示できませんでした|ページが見つかりません|Couldn't show the page|Page not found)$/,
  });
  if ((await failed.count()) > 0) errors.push(await failed.first().innerText());
  if (path.startsWith('/attachments/')) {
    const { pdf, csv } = savedPlaces();
    if (path.startsWith(`/attachments/${pdf}?`))
      await expect(page.locator('main section p').filter({ hasText: 'Paper' })).toHaveCount(2);
    if (path.startsWith(`/attachments/${csv}?`))
      await expect(page.locator('main pre')).toContainText('item,qty');
  }
  // 下書きは開いてから読み込むので、中身が出そろってから調べる
  if (path.startsWith('/notes/') && path === `/notes/${savedPlaces().changed}`) {
    const unpublished = page.locator('details', {
      has: page.getByText(/^(下書きを読む|Read draft)$/),
    });
    await unpublished.locator('summary').first().click();
    await expect(unpublished.locator('.note-body table')).toBeVisible();
  }
  errors.push(...(await inspect(page)));
  if (largeText) {
    const large = await withLargeText(page, async () => [
      ...(await page.evaluate(overflowing)),
      ...(await openedProblems(page)),
    ]);
    errors.push(...large.map((problem) => `文字 200% で、${problem}`));
  } else {
    await page.setViewportSize({ width: Math.min(...WIDTHS), height: HEIGHT });
    errors.push(...(await openedProblems(page)));
  }
  page.off('pageerror', onError);
  return errors.map((error) => `${path} ${error}`);
}

test('画面のすべてのページが、巡回の一覧にある', () => {
  const app = fileURLToPath(new URL('../../web/app', import.meta.url));
  const pages = globSync('**/page.tsx', { cwd: app }).map(
    (file) => `/${file.replace(/\/?page\.tsx$/, '')}`,
  );
  expect(Object.keys(PAGES).sort()).toEqual(pages.sort());
});

/** 言語ごとに paths を順に開き、見つけた問題を集める */
async function sweep(page: Page, paths: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const { locale, width, largeText } of VISITS) {
    await chooseLocale(page, locale);
    for (const path of paths) {
      await page.setViewportSize({ width, height: HEIGHT });
      found.push(
        ...(await problems(page, path, largeText)).map((problem) => `[${locale}] ${problem}`),
      );
    }
  }
  return found;
}

// SSO を設定していない、既定の形で開く。SSO を設定する巡回の仲間（SWEEP_TAG）に入れない。CI では巡回と別のジョブ・別の DB で走る
test('ログインを終える前のページに、エラー・見た目の崩れ・読み上げの問題がない', async ({
  page,
}) => {
  const found = await sweep(page, ['/login', '/login/link']);
  // コードを入れる段は、パスが同じでも出るものが違う
  await page.goto('/login');
  const enterCode = await requestCode(page, `${unique('e2e')}@example.com`);
  found.push(...(await inspect(page)).map((problem) => `/login のコードを入れる段 ${problem}`));
  await enterCode();
  await expect(page).toHaveURL(/\/welcome\b/);
  found.push(...(await sweep(page, ['/welcome'])));
  expect(found).toEqual([]);
});

test('SSO を設定したときのログインの画面に、エラー・見た目の崩れ・読み上げの問題がない', {
  tag: SWEEP_TAG,
}, async ({ page }) => {
  // SSO は巡回のデータで設定してある。設定がないと、どちらもいつものログインの画面になるので、SSO の形で出ることを先に確かめる
  await page.goto('/login');
  await expect(page.getByRole('link', { name: 'SSO でログイン' })).toBeVisible();
  await page.goto('/login?sso=link_code');
  await expect(page.getByRole('textbox', { name: 'コード' })).toBeVisible();
  expect(await sweep(page, ['/login?sso=link_code', '/login'])).toEqual([]);
});

/** 巡回で開くタブ。ページごとに開き直すと JavaScript も読み直すので、並べて走らせるプロセスごとに 1 つを使い続ける */
const sweepTest = test.extend<object, { shared: Page }>({
  shared: [
    async ({ browser }, use, { project }) => {
      const context = await browser.newContext({ ...project.use, storageState: ADMIN_STATE });
      // 開いただけで画面が書き込むもの（通知の既読、閲覧と利用の記録、案内を見たこと）は、API に届けずに成功の応答を返す。どのページも
      // 同じデータを同時に開くので、本当に書き込むと、ベルの数やトップの案内のカードなどがほかのページを開く順番で変わる
      await context.route(/\/api\/v1\/notifications\/(seen|read)$/, (route) =>
        route.fulfill({ json: { unseen: 0, unread: 0, followed: false } }),
      );
      await context.route(/\/api\/v1\/(usage-events|notes\/[^/]+\/views)$/, (route) =>
        route.fulfill({ status: 204 }),
      );
      await context.route(/\/api\/v1\/me$/, (route) =>
        route.request().postDataJSON()?.siteGuideSeen === true
          ? route.fulfill({ json: {} })
          : route.fallback(),
      );
      await use(await context.newPage());
      await context.close();
    },
    { scope: 'worker' },
  ],
});

test.describe('どのページも、崩れやすいデータで、エラー・見た目の崩れ・読み上げの問題がない', () => {
  for (const [route, pathOf] of Object.entries(PAGES)) {
    if (BEFORE_LOGIN.includes(route)) continue;
    // 1 ページを 1 件にして、並べて走らせる。全ページを 1 件で順に開くと、E2E テストの時間の大半をこの 1 件が決める
    sweepTest(route, { tag: SWEEP_TAG }, async ({ shared }) => {
      expect(await sweep(shared, [pathOf(savedPlaces())].flat())).toEqual([]);
    });
  }
});

test('公開の確認と、保存の失敗・食い違いの知らせは、崩れやすい題と本文でも横にはみ出さず、主なボタンを増やさない', async ({
  writer: page,
}) => {
  await page.setViewportSize({ width: WIDTHS[0] ?? 0, height: HEIGHT });
  const problemsHere = async () => [
    ...(await page.evaluate(overflowing)),
    ...(await page.evaluate(overflowingPanels)),
    ...(await page.evaluate(rivalPrimaries)),
  ];
  const dialog = page.getByRole('dialog');
  const id = await awkwardDraft(page);
  await page.goto(`/notes/${id}/edit`);

  // 初めての公開の確認と、その結果
  await page.getByRole('button', { name: '公開設定へ' }).click();
  await expect(dialog.getByRole('table')).toBeVisible();
  expect(await problemsHere()).toEqual([]);
  await dialog.getByRole('button', { name: '全員に公開' }).click();
  await expect(dialog.getByRole('link', { name: '公開したノートを読む' })).toBeVisible();
  expect(await problemsHere()).toEqual([]);

  // 公開中のバージョンとの差の確認
  await editElsewhere(page, id);
  await page.reload();
  await page.getByRole('button', { name: '変更を確認' }).click();
  await expect(dialog.getByRole('region', { name: '下書きの違う行' })).toBeVisible();
  expect(await problemsHere()).toEqual([]);
  await page.keyboard.press('Escape');

  // 保存の失敗
  await page.route('**/api/v1/notes/**', (route) =>
    route.request().method() === 'PATCH' ? route.abort() : route.fallback(),
  );
  await page.getByRole('textbox', { name: 'タイトル' }).press('End');
  await page.keyboard.type('失敗');
  const retry = page.getByRole('button', { name: '再試行' });
  await expect(retry).toBeVisible();
  expect(await problemsHere()).toEqual([]);
  await page.unrouteAll();
  await retry.click();
  await expect(page.getByRole('status').filter({ hasText: /^保存済み/ })).toBeVisible();

  // ほかの画面の変更との食い違い
  await editElsewhere(page, id);
  await page.getByRole('textbox', { name: 'タイトル' }).press('End');
  await page.keyboard.type('手元');
  await page.getByText('最新の内容「').click();
  expect(await problemsHere()).toEqual([]);
});

test('編集画面の提案は、切れ目のない文でも横にはみ出さず、反映すると選んだ 1 件だけが下書きに入る', async ({
  writer: page,
}) => {
  await page.setViewportSize({ width: WIDTHS[0] ?? 0, height: HEIGHT });
  const id = await awkwardDraft(page);
  const { secret } = await call<{ secret: string }>(page, 'POST', '/me/tokens', {
    data: { name: unique('token'), scopes: ['notes:suggest'], expiresInDays: 1 },
  });
  const before = await call<{ markdown: string }>(page, 'GET', `/notes/${id}/draft`);
  await page.goto(`/notes/${id}/edit`);
  await expect(page.getByRole('textbox', { name: 'タイトル' })).toBeVisible();
  // AI は、書き手がほかの画面を見ている間に出す
  await suggestAwkwardly(page, id, secret);
  // まだ公開していないノートの読む画面にも、届いた件数が出る
  const reading = await page.context().newPage();
  await reading.setViewportSize({ width: WIDTHS[0] ?? 0, height: HEIGHT });
  await reading.goto(`/notes/${id}`);
  await expect(reading.getByRole('link', { name: '修正提案（1 件）' })).toBeVisible();
  expect(await reading.evaluate(overflowing)).toEqual([]);
  await reading.close();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: '修正提案（1 件）' }).click();
  const dialog = page.getByRole('dialog');
  const apply = dialog.getByRole('button', { name: /^下書きに反映/ });
  await expect(apply).toBeEnabled();
  const problems = async () => [
    ...(await page.evaluate(overflowing)),
    ...(await page.evaluate(overflowingPanels)),
  ];
  expect(await problems()).toEqual([]);
  await apply.click();
  await expect(dialog.getByText('下書きに反映しました')).toBeFocused();
  expect(await problems()).toEqual([]);
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await expect(page.getByRole('textbox', { name: '本文' })).toBeFocused();
  await page.getByRole('button', { name: '関係の提案（1 件）' }).click();
  await expect(dialog.getByRole('button', { name: /^採用する/ })).toBeEnabled();
  expect(await problems()).toEqual([]);
  await dialog.getByRole('button', { name: /^採用する/ }).click();
  await expect(dialog.getByText('下書きに付けました')).toBeFocused();
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await expect(page.getByRole('button', { name: 'ほかのノートとの関係（1 件）' })).toBeVisible();
  const after = await call<{ markdown: string }>(page, 'GET', `/notes/${id}/draft`);
  const lines = (markdown: string) => markdown.split('\n');
  const changed = lines(after.markdown).filter((line, at) => line !== lines(before.markdown)[at]);
  expect(changed).toEqual([expect.stringMatching(/^- \[ \] .* の作業$/)]);
});

test('ヘッダーと見出しのメニューは、低い画面でも最後の項目まで送れる', async ({ writer }) => {
  const headings = Array.from({ length: 40 }, (_, i) => `## 見出し ${i + 1}`);
  const { id } = await draft(writer, {
    title: '見出しの多いノート',
    markdown: headings.join('\n\n'),
  });
  // 横に持ったスマートフォンの高さ
  await writer.setViewportSize({ width: 844, height: 340 });
  await writer.goto(`/notes/${id}/edit`);
  // ready は、中身がそろったことを示す項目。メニューの下書きは開いたあとに届いて項目の高さを変えるので、
  // 届く前に送ると、変わった分だけ最後の項目が隠れたままになることがある
  for (const [button, ready, last] of [
    [/^メニュー（/, '見出しの多いノート', 'ログアウト'],
    ['見出し', /^見出し 40/, /^見出し 40/],
  ] as const) {
    await writer.getByRole('button', { name: button }).click();
    const items = writer.getByRole('menuitem');
    await expect(items.filter({ hasText: ready })).toBeVisible();
    await items.first().hover();
    await writer.mouse.wheel(0, 3000);
    await expect(items.filter({ hasText: last })).toBeInViewport({ ratio: 1 });
    await writer.keyboard.press('Escape');
    await expect(items).toHaveCount(0);
  }
});

test('一覧の行の操作が失敗したときの文は、画面を送らなくても読め、ページを広げない', async ({
  page,
  // ユーザーの一覧で押すボタンは、自分以外の人の行にだけ出る
  reader: _reader,
}) => {
  // 行のボタンの横に、いちばん長い失敗の文（ログインの期限切れ）が並ぶ幅
  await page.setViewportSize({ width: 800, height: HEIGHT });
  await signInAsAdmin(page);
  await call(page, 'POST', '/me/tokens', {
    data: { name: unique('token'), scopes: ['notes:read'], expiresInDays: 1 },
  });
  await page.route('**/api/v1/**', (route) =>
    route.request().method() === 'GET'
      ? route.continue()
      : route.fulfill({
          status: 401,
          contentType: 'application/problem+json',
          json: { type: 'about:blank', title: '', status: 401, code: 'UNAUTHORIZED' },
        }),
  );
  for (const [path, open, confirm] of [
    ['/settings/tokens', /を失効$/, '失効させる'],
    ['/admin', /を(管理者|一般)に変更$/, /に変更$/],
  ] as const) {
    await page.goto(path);
    const button = page.getByRole('button', { name: open }).first();
    // 文はボタンの下に出る。ボタンが画面の下の端にあっても見えること
    await button.evaluate((element) => element.scrollIntoView({ block: 'end' }));
    await button.click();
    await page.getByRole('alertdialog').getByRole('button', { name: confirm }).click();
    const failure = page.getByRole('main').getByRole('alert');
    await expect(failure).toContainText('ログインの有効期限が切れました');
    await expect(failure).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(overflowing)).toEqual([]);
  }
});

test('長いお知らせは文字を倍にして末尾まで送っても閉じられる', async ({ writer: page }) => {
  await page.route('**/api/v1/announcement', (r) =>
    r.fulfill({ json: { announcement: awkwardAnnouncement } }),
  );
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const region = page.getByRole('region', { name: 'お知らせ', exact: true });
  const close = region.getByRole('button', { name: 'お知らせを閉じる' });
  await expect(close).toBeInViewport();
  const before = await close.boundingBox();
  const top = await region.getByRole('status').evaluate((el) => {
    const panel = el.parentElement;
    if (!panel) return 0;
    panel.scrollTop = panel.scrollHeight;
    return panel.scrollTop;
  });
  expect(top).toBeGreaterThan(0);
  await expect(close).toBeInViewport();
  expect(await close.boundingBox()).toEqual(before);
  await close.click();
  await expect(region).toBeHidden();
});
