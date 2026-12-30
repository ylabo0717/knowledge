import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('既読の規程は未読に戻らず、この端末で読んだ後の更新だけが一覧で分かる', async ({
  writer,
  reader,
}) => {
  const title = '育児時短手当';
  const tag = '時短制度';
  await call(reader, 'PUT', `/tags/${encodeURIComponent(tag)}/follow`);
  const id = await published(writer, {
    title,
    tags: [tag],
    markdown: '10日前に提出してください。'.repeat(20),
  });
  const path = `/notes/${id}`;
  const unread = async () =>
    (await call<{ notes: { id: string }[] }>(reader, 'GET', '/notes?unread=only')).notes.some(
      (note) => note.id === id,
    );
  const read = async (revision: number, tab = reader) => {
    await tab.goto(path);
    await expect(tab.locator('[data-note-revision]')).toHaveAttribute(
      'data-note-revision',
      String(revision),
    );
    await expect
      .poll(
        () =>
          tab.evaluate(
            (noteId) =>
              JSON.parse(localStorage.getItem('knowledge:reading') ?? '{}').reads?.find(
                (entry: { noteId: string }) => entry.noteId === noteId,
              )?.revision,
            id,
          ),
        { timeout: 15000 },
      )
      .toBe(revision);
  };
  expect(await unread()).toBe(true);
  await read(1);
  await expect.poll(unread).toBe(false);
  const draft = await call<{ version: number }>(writer, 'GET', `${path}/draft`);
  const changed = await call<{ version: number }>(writer, 'PATCH', path, {
    headers: { 'If-Match': String(draft.version) },
    data: { markdown: '3日前に提出してください。' },
  });
  await call(writer, 'POST', `${path}/publish`, {
    headers: { 'If-Match': String(changed.version) },
    data: { visibility: 'public', publishedRevision: 1 },
  });
  expect(await unread()).toBe(false);
  await expect
    .poll(
      async () =>
        (await call<{ items: { note: { id: string } }[] }>(reader, 'GET', '/feed')).items.some(
          (item) => item.note.id === id,
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  const updates = reader.locator('#notes-list').getByText('この端末で読んだ後に更新');
  await reader.setViewportSize({ width: 320, height: 720 });
  for (const list of ['/', '/?list=following', '/?list=feed']) {
    await reader.goto(list);
    await expect(updates.first()).toBeVisible();
  }
  const tab = await reader.context().newPage();
  try {
    await read(2, tab);
    await expect(updates).toHaveCount(0);
  } finally {
    await tab.close();
  }
});
