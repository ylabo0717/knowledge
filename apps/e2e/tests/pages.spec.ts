import { expect, signUp, test } from './people.ts';

test('メニューの各ページが開き、中身が出る', async ({ reader }) => {
  // shown は、見出しのあとから読み込む中身の一部。まだ何も書いていない人に出るもの
  const pages = [
    { item: '自分のノート', heading: '自分のノート', shown: 'ノートはまだありません。' },
    { item: 'マイページ', heading: 'マイページ', shown: '今月の読者数' },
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
