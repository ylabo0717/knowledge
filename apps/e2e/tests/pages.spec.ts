import { expect, requestCode, signUp, test, unique } from './people.ts';

test('メニューの各ページが開き、中身が出る', async ({ reader }) => {
  // shown は、見出しのあとから読み込む中身の一部。まだ何も書いていない人に出るもの
  const pages = [
    { item: '自分のノート', heading: '自分のノート', shown: 'ノートはまだありません。' },
    { item: 'マイページ', heading: 'マイページ', shown: '今月の読者（延べ）' },
    { item: 'ブックマーク', heading: 'ブックマーク', shown: 'ブックマークはまだありません。' },
    // タグはほかの人の公開ノートからも集まるので、手元の DB では件数の付いた一覧が出ることもある
    { item: 'タグ', heading: 'タグの一覧', shown: /^タグはまだありません。|^\d+ 件$/ },
    { item: 'ゴミ箱', heading: 'ゴミ箱', shown: 'ゴミ箱は空です。' },
    {
      item: 'AI とつなぐ（MCP）',
      heading: 'AI とつなぐ（MCP）',
      shown: '発行したトークンはありません。',
    },
    { item: '設定', heading: '設定', shown: '所属や役割' },
    { item: '使い方', heading: '使い方', shown: 'はじめに' },
  ];
  for (const { item, heading, shown } of pages) {
    await reader.getByRole('button', { name: /^メニュー/ }).click();
    await reader.getByRole('menuitem', { name: item, exact: true }).click();
    const main = reader.getByRole('main');
    await expect(main.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await expect(main.getByText(shown).first()).toBeVisible();
  }
});

test('トップの切り替えで本の一覧に移り、同じ切り替えでノートに戻る', async ({ reader }) => {
  await reader.goto('/');
  const sections = reader.getByRole('navigation', { name: 'ノートと本の切り替え' });
  await sections.getByRole('link', { name: '本', exact: true }).click();
  await expect(reader).toHaveURL('/books');
  await expect(reader.getByRole('link', { name: '本を作成' })).toBeVisible();
  await sections.getByRole('link', { name: 'ノート', exact: true }).click();
  await expect(reader).toHaveURL('/');
  await expect(reader.getByRole('navigation', { name: '一覧の切り替え' })).toBeVisible();
});

// サーバーで描くページがログインの画面へ渡す戻り先は、本番のビルドで動かさないと壊れていても分からない
test('ログインすると、開こうとしていた今日のメモに移る', async ({ page }) => {
  await page.goto('/me/notes/today');
  await signUp(page);
  // 今日のメモはまだないので、今日の日付を題に入れた新しいノートが開く
  await expect(page.getByRole('textbox', { name: 'タイトル' })).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
});

test('同名のトークンを管理番号で照合し、失効をキャンセルできる', async ({ reader }) => {
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto('/settings/tokens');
  const form = reader.getByRole('region', { name: '1. トークンを発行する' });
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    await form.getByRole('textbox', { name: '名前' }).fill('支店配信');
    await form.getByRole('button', { name: '発行する' }).click();
    const hide = form.getByRole('button', { name: '設定を終えて値を隠す' });
    await expect(hide).toBeVisible();
    const id = (await form.innerText()).match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/)?.[0];
    if (!id) throw new Error('管理番号がない');
    ids.push(id);
    await hide.click();
  }
  expect(new Set(ids).size).toBe(2);
  await reader.reload();
  await reader.getByRole('link', { name: '発行済みを管理' }).click();
  const list = reader.getByRole('region', { name: '発行したトークン' });
  await expect(list.getByRole('heading', { name: '発行したトークン' })).toBeInViewport();
  for (const id of ids) {
    const row = list.getByRole('listitem').filter({ hasText: id });
    await expect(row).toContainText('支店配信');
    await row.getByRole('button', { name: /を失効$/ }).click();
    const dialog = reader.getByRole('alertdialog');
    await expect(dialog).toContainText(id);
    await expect(dialog).toContainText('読み取りのみ');
    await expect(dialog).toContainText('未使用');
    await dialog.getByRole('button', { name: 'キャンセル' }).click();
  }
  await reader.reload();
  await expect(list.getByRole('listitem')).toHaveCount(2);
});

test('ログインの画面は真ん中に出し、そこから移った先ではヘッダーを出す', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await page.goto('/login');
  const header = page.locator('body > header');
  await expect(header).toBeHidden();
  const box = await page.getByRole('main').boundingBox();
  expect(box && box.x * 2 + box.width).toBe(600);
  await page.getByRole('link', { name: '利用状況を記録しています' }).click();
  await page.waitForURL('/usage-records');
  await expect(header).toBeVisible();
  await page.goBack();
  await expect(header).toBeHidden();
});

test('言語を変えても書きかけのプロフィールが残り、まとめて保存できる', async ({ page: reader }) => {
  await reader.goto('/login');
  const enterCode = await requestCode(reader, `${unique('profile')}@example.com`);
  await enterCode();
  await expect(
    reader.getByText('通知メールは日本語で届きます。言語は設定で変更できます。'),
  ).toBeVisible();
  await expect(reader.getByRole('main')).toContainText(
    /ご参加ありがとうございます。[\s\S]*表示名[\s\S]*はじめる[\s\S]*表示名とユーザー名（@.+）はログインした全員に表示されます。/,
  );
  await reader.getByRole('button', { name: 'はじめる' }).click();
  await reader.waitForURL('/');
  await reader.goto('/settings');
  const fields = {
    displayName: 'Maya T.',
    affiliation: 'International support',
    bio: 'Visitor services',
    interests: 'Quality, quality、Support, Travel, Safety, Food, Art',
  };
  const field = (name: string) => reader.locator(`input[name="${name}"]`);
  for (const [key, value] of Object.entries(fields)) await field(key).fill(value);
  await reader.getByRole('radio', { name: 'English' }).click();
  await expect(reader.getByText('Saved your language for the website and emails')).toBeVisible();
  for (const [key, value] of Object.entries(fields)) await expect(field(key)).toHaveValue(value);
  await expect(reader.getByText('Your profile has unsaved changes.')).toBeVisible();
  await expect(
    reader.getByText('Only the first occurrence of each interest counts.'),
  ).toBeVisible();
  await reader.getByRole('button', { name: 'Remove Art' }).click();
  await expect(field('interests')).toHaveValue('Quality, Support, Travel, Safety, Food');
  await reader.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(reader.getByText('Profile saved')).toBeVisible();
  await reader.reload();
  await expect(field('displayName')).toHaveValue(fields.displayName);
  await expect(field('affiliation')).toHaveValue(fields.affiliation);
  await expect(field('bio')).toHaveValue(fields.bio);
  await expect(field('interests')).toHaveValue('Quality, Support, Travel, Safety, Food');
});
