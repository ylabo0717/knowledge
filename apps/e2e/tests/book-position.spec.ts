import { call, published } from './awkward-data.ts';
import { expect, test } from './people.ts';

test('2冊に収録されたノートを元の本で再開し、本が非公開になれば単体で開く', async ({
  writer,
  reader,
}) => {
  const note = await published(writer, { title: '春の演習', markdown: '問1' });
  const other = await published(writer, { title: '次の章', markdown: '問2' });
  const { id, version } = await call<{ id: string; version: number }>(writer, 'POST', '/books', {
    data: { title: '春の講義', visibility: 'public', noteIds: [note, other] },
  });
  await call(writer, 'POST', '/books', {
    data: { title: '夏の講義', visibility: 'public', noteIds: [other, note] },
  });
  const path = `/notes/${note}?book=${id}`;
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto(path);
  await expect(reader.getByRole('button', { name: 'この本の位置をコピー' })).toBeVisible();
  const button = reader.getByRole('button', { name: /ブックマーク 春の演習/ }).first();
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  const resume = reader.getByRole('link', { name: '「春の講義」で続きを読む' });
  await reader.goto('/bookmarks');
  await expect(resume).toHaveAttribute('href', path);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(resume).toHaveCount(0);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await reader.goto('/bookmarks?sort=updated');
  await expect(resume).toHaveAttribute('href', path);
  await resume.click();
  await expect(reader).toHaveURL(path);
  await expect(
    reader.locator(`a[href="/notes/${other}?book=${id}"]`).filter({ visible: true }).first(),
  ).toBeVisible();
  await call(writer, 'PATCH', `/books/${id}`, {
    headers: { 'If-Match': String(version) },
    data: { visibility: 'private' },
  });
  await reader.goto('/bookmarks');
  await expect(reader.locator(`a[href="/notes/${note}"]`).first()).toBeVisible();
  await expect(reader.getByRole('main')).not.toContainText('春の講義');
  await expect(resume).toHaveCount(0);
});
