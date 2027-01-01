import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('本を選ぶ間に公開されたら、開き直して選ぶまで目次を変えない', async ({ writer }) => {
  const note = await published(writer, { title: '二週目', markdown: '内容' });
  const first = await published(writer, { title: '一週目', markdown: '内容' });
  const { id, version } = await call<{ id: string; version: number }>(writer, 'POST', '/books', {
    data: { title: '輪読会', visibility: 'private', noteIds: [first] },
  });
  const path = `/books/${id}`;
  const order = async () => (await call<{ noteIds: string[] }>(writer, 'GET', path)).noteIds;
  await writer.goto(`/notes/${note}`);
  const open = writer.getByRole('button', { name: '本に入れる', exact: true });
  const dialog = writer.getByRole('dialog');
  const add = dialog.getByRole('button', { name: '「輪読会」に入れる' });
  await open.click();
  await expect(add).toBeVisible();
  await call(writer, 'PATCH', path, {
    headers: { 'If-Match': String(version) },
    data: { visibility: 'public' },
  });
  await add.click();
  await expect(dialog.getByText(/開き直してください/)).toBeVisible();
  expect(await order()).toEqual([first]);
  await dialog.getByRole('button', { name: '閉じる' }).last().click();
  await open.click();
  await add.click();
  await expect(dialog.getByRole('button', { name: '「輪読会」に入っています' })).toBeVisible();
  expect(await order()).toEqual([first, note]);
});

test('末尾の見出しの下に入れる前に読者への表示を確認する', async ({ writer, reader }) => {
  const note = await published(reader, { title: '教材', markdown: '内容' });
  const { id } = await call<{ id: string }>(writer, 'POST', '/books', {
    data: {
      title: '講義',
      visibility: 'public',
      outline: [{ kind: 'heading', title: '未確定の予定' }],
    },
  });
  const headings = async () =>
    (await call<{ headings: { title: string; noteId: string }[] }>(reader, 'GET', `/books/${id}`))
      .headings;
  await writer.goto(`/notes/${note}`);
  await writer.getByRole('button', { name: '本に入れる', exact: true }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByRole('button', { name: '「講義」に入れる' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: '未確定の予定' })).toBeVisible();
  expect(await headings()).toEqual([]);
  // 追加を確定する前に別の人が改訂したら、変更後の本文を読むまで目次に入れない。
  const path = `/notes/${note}`;
  const draft = await call<{ version: number }>(reader, 'GET', `${path}/draft`);
  const changed = await call<{ version: number }>(reader, 'PATCH', path, {
    data: { markdown: '改訂した教材です。' },
    headers: { 'If-Match': String(draft.version) },
  });
  await call(reader, 'POST', `${path}/publish`, {
    data: { visibility: 'public', publishedRevision: 1 },
    headers: { 'If-Match': String(changed.version) },
  });
  await dialog.getByRole('button', { name: '「講義」の「未確定の予定」の下に追加する' }).click();
  await expect(dialog.getByText(/追加していません/)).toBeVisible();
  expect(await headings()).toEqual([]);
  await dialog.getByRole('button', { name: '再読み込み' }).click();
  await expect(writer.getByText('改訂した教材です。', { exact: true })).toBeVisible();
  await writer.getByRole('button', { name: '本に入れる', exact: true }).click();
  await dialog.getByRole('button', { name: '「講義」に入れる' }).click();
  await dialog.getByRole('button', { name: '「講義」の「未確定の予定」の下に追加する' }).click();
  await expect(dialog.getByRole('button', { name: '「講義」に入っています' })).toBeVisible();
  expect(await headings()).toEqual([{ title: '未確定の予定', noteId: note }]);
});

test('同じ題の月曜と火曜を見分け、選んだ本だけの目次を変える', async ({ writer, reader }) => {
  const note = await published(reader, { title: '教材A', markdown: '内容' });
  const first = await published(writer, { title: '教材B', markdown: '内容' });
  const create = async (description: string, noteIds: string[]) =>
    (
      await call<{ id: string }>(writer, 'POST', '/books', {
        data: { title: '講義', emoji: '📘', description, visibility: 'public', noteIds },
      })
    ).id;
  const monday = await create('月曜の部', [first]);
  const tuesday = await create('火曜の部', []);
  const chapters = async (id: string) =>
    (await call<{ notes: { id: string }[] }>(reader, 'GET', `/books/${id}`)).notes.map((n) => n.id);
  await writer.setViewportSize({ width: 320, height: 800 });
  await writer.goto(`/notes/${note}`);
  await writer.getByRole('button', { name: 'その他の操作' }).click();
  await writer.getByRole('button', { name: '本に入れる', exact: true }).click();
  const dialog = writer.getByRole('dialog');
  for (const [day, id, count] of [
    ['月曜の部', monday, 1],
    ['火曜の部', tuesday, 0],
  ] as const) {
    const row = dialog.getByRole('listitem').filter({ hasText: day });
    await expect(row).toContainText(`${count} 件のノート`);
    await expect(row.getByRole('link', { name: new RegExp(day) })).toHaveAttribute(
      'href',
      `/books/${id}`,
    );
  }
  await dialog.getByRole('button', { name: /月曜の部.*入れる/ }).press('Enter');
  await expect(dialog.getByRole('button', { name: /月曜の部.*入っています/ })).toBeVisible();
  await expect(dialog.getByRole('listitem').filter({ hasText: '月曜の部' })).toContainText(
    '2 件のノート',
  );
  expect(await chapters(monday)).toEqual([first, note]);
  expect(await chapters(tuesday)).toEqual([]);
});

test('1週目の教材を外して入れ直すとき、2週目の末尾と確認するまでは動かさない', async ({
  writer,
  reader,
}) => {
  const chapter = async (title: string) => ({
    kind: 'note',
    id: await published(reader, { title, markdown: '内容' }),
  });
  const a = await chapter('教材A');
  const b = await chapter('教材B');
  const last = await chapter('解説');
  const { id } = await call<{ id: string }>(writer, 'POST', '/books', {
    data: {
      title: '授業',
      visibility: 'public',
      outline: [
        { kind: 'heading', title: '1週目' },
        a,
        b,
        { kind: 'heading', title: '2週目' },
        last,
      ],
    },
  });
  const order = async () =>
    (await call<{ notes: { id: string }[] }>(reader, 'GET', `/books/${id}`)).notes.map((n) => n.id);
  await writer.goto(`/notes/${a.id}`);
  await writer.getByRole('button', { name: '本に入れる', exact: true }).click();
  const dialog = writer.getByRole('dialog');
  await dialog.getByRole('button', { name: '「授業」に入っています' }).click();
  await dialog.getByRole('button', { name: '「授業」に入れる' }).click();
  await expect(dialog.getByRole('status')).toContainText('末尾の「2週目」の下に追加します');
  expect(await order()).toEqual([b.id, last.id]);
  await dialog.getByRole('button', { name: '「授業」の「2週目」の下に追加する' }).click();
  await expect(dialog.getByRole('button', { name: '「授業」に入っています' })).toBeVisible();
  expect(await order()).toEqual([b.id, last.id, a.id]);
});
