import { published } from '../tests/awkward-data.ts';
import { shots } from './shots.ts';

shots('relations', async ({ page, writer, main, t, sample, publish, shoot }) => {
  const { target, source, condition } = sample.relation;
  const markdown = ({ heading, evidence }: typeof source) => `## ${heading}\n\n${evidence}`;
  const targetId = await published(writer, { title: target.title, markdown: markdown(target) });
  const id = await publish({ title: source.title, markdown: markdown(source) });

  await page.setViewportSize({ width: 900, height: 860 });
  await page.goto(`/notes/${id}/edit`);
  // 行ごと選ぶ。選んだ文は、根拠の欄にはじめから入る
  await main.locator('.cm-line', { hasText: source.evidence }).click({ clickCount: 3 });
  await main.getByRole('button', { name: t.Relations.title }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: t.Relations.add }).click();
  await dialog.getByRole('combobox', { name: t.Relations.note }).fill(target.title);
  await page.getByRole('option', { name: target.title }).first().click();
  const kind = dialog.getByRole('combobox', { name: t.Relations.kind });
  await kind.click();
  await page
    .getByRole('option', {
      name: t.Publish.relations.kind.exception_to.replace('{note}', t.Relations.otherNote),
    })
    .click();
  await dialog.locator('input[required]').fill(condition);
  const evidence = (name: string) => dialog.getByRole('textbox', { name, exact: true });
  await evidence(t.Relations.other).fill(target.evidence);
  const apply = dialog.getByRole('button', { name: t.Relations.apply, exact: true });
  await shoot('add', dialog, [
    dialog.getByRole('link', { name: target.title }),
    kind,
    evidence(t.Relations.here),
    evidence(t.Relations.other),
    apply,
  ]);

  await apply.click();
  await dialog.getByRole('button', { name: t.Relations.removeShort }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: t.Publish.openAction.changes }).click();
  await dialog.getByRole('button', { name: t.Publish.confirm.public }).click();
  await page.getByRole('link', { name: t.Publish.read.published }).waitFor();

  await page.setViewportSize({ width: 900, height: 780 });
  await page.goto(`/notes/${targetId}`);
  await shoot('read', main, [
    main.locator('.section-relations li').first(),
    main.getByRole('button', { name: t.ConnectionButtons.ofSection }),
  ]);
});
