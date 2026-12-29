import { renderNote } from '@knowledge/markdown';
import { expect, it } from 'vitest';
import { embeddableFiles, toggleEmbed } from './body-files';
import { stateOf } from './testing/marked-state';

const ID = '0190c3a2-1111-7000-8000-00000000000a';
const url = (name: string) => `/files/${ID}/${name}`;
const found = (doc: string) => {
  const state = stateOf(doc);
  return embeddableFiles(state, 0, state.doc.length).map(({ from, to, embedded }) => ({
    text: state.sliceDoc(from, to),
    embedded,
  }));
};

it('行にファイルだけを書いた PDF・Word・PowerPoint・動画を、カードか埋め込みかとともに返す', () => {
  const doc = [
    `[資料.pdf](${url('%E8%B3%87%E6%96%99.pdf')})`,
    `  ![発表](${url('a%20(1).PPTX')} "題")  `,
    `[古い手順](<${url('a.doc')}>)`,
    `![操作](${url('a.mp4')})`,
    `[録画](${url('a.MOV')})`,
    `[録画](${url('a.webm')})`,
    `[携帯](${url('a.m4v')})`,
  ];
  expect(found(doc.join('\n\n'))).toEqual([
    { text: doc[0], embedded: false },
    { text: doc[1]?.trim(), embedded: true },
    { text: doc[2], embedded: false },
    { text: doc[3], embedded: true },
    { text: doc[4], embedded: false },
    { text: doc[5], embedded: false },
    { text: doc[6], embedded: false },
  ]);
});

it('公開してもカードや埋め込みにならない所と、めくれない種類には返さない', () => {
  const file = `[a](${url('a.pdf')})`;
  for (const doc of [
    `詳しくは ${file}`,
    `${file} を見る`,
    `${file}\n続きの行`,
    `${file} ${file}`,
    `- ${file}`,
    `> ${file}`,
    `# ${file}`,
    `**${file}**`,
    `\`${file}\``,
    `\`\`\`\n${file}\n\`\`\``,
    `[a](${url('a.xlsx')})`,
    `![a](${url('a.png')})`,
    `[a](${url('a.html')})`,
    '[a](https://example.com/files/0190c3a2-1111-7000-8000-00000000000a/a.pdf)',
    '[a](/attachments/a.pdf)',
    `[a](${url('a.pdf')}?variant=cover)`,
    '',
  ]) {
    expect(found(doc), doc).toEqual([]);
  }
});

it('書き方を、カードと埋め込みで行き来する', () => {
  const card = `前\n\n[資料.pdf](${url('a.pdf')})\n\n後`;
  let state = stateOf(card);
  const toggled = () => {
    const [file] = embeddableFiles(state, 0, state.doc.length);
    if (file === undefined) throw new Error('ファイルがない');
    state = stateOf(state.update(toggleEmbed(file)).newDoc.toString());
    return state.doc.toString();
  };
  expect(toggled()).toBe(card.replace('[', '!['));
  expect(toggled()).toBe(card);
});

it.each(['*説明*', '説明'])(
  '埋め込みの直後に %s がある場合は空行を足して単独にできる',
  (caption) => {
    const file = `![動画](${url('a.webm')})`;
    const state = stateOf(file + '\n' + caption);
    const [item] = embeddableFiles(state, 0, state.doc.length);
    expect(item?.separate).toBe(true);
    if (item)
      expect(state.update(toggleEmbed(item)).state.doc.toString()).toBe(file + '\n\n' + caption);
  },
);

it('外部の画像が混ざる段落では、資料をカードにせず空行で分ける', () => {
  const external = '![外](https://example.com/image.png)';
  const file = `![資料](${url('a.pdf')})`;
  const state = stateOf(external + '\n' + file);
  const [item] = embeddableFiles(state, 0, state.doc.length);
  expect(item?.separate).toBe(true);
  if (item)
    expect(state.update(toggleEmbed(item)).newDoc.toString()).toBe(external + '\n\n' + file);
});

it('行末のバックスラッシュで改行した資料も両方選べ、切り替えた後に記号を残さない', () => {
  const a = `![A](${url('a.pdf')})`;
  const b = `![B](${url('b.pdf')})`;
  const state = stateOf(a + '\\\n' + b);
  const files = embeddableFiles(state, 0, state.doc.length);
  expect(files.map((file) => file.separate)).toEqual([false, false]);
  expect(files.map((file) => state.update(toggleEmbed(file)).newDoc.toString())).toEqual([
    a.slice(1) + '\n\n' + b,
    a + '\n\n' + b.slice(1),
  ]);
});

it('全角空白や改行しない空白を残して切り替えると、公開時の埋め込みとカードも切り替わる', async () => {
  const file = '![資料](' + url('a.pdf') + ')';
  for (const space of ['\u3000', '\u00a0', '   \u3000\t', '\u00a0    ']) {
    const doc = space + file + space;
    expect((await renderNote(doc)).html).toContain('file-embed-slot');
    const state = stateOf(doc);
    const [item] = embeddableFiles(state, 0, state.doc.length);
    if (!item) throw new Error('切り替え対象がない');
    const card = state.update(toggleEmbed(item)).newDoc.toString();
    expect(card).toBe(space + file.slice(1) + space);
    expect((await renderNote(card)).html).toContain('file-card-slot');
  }
});
