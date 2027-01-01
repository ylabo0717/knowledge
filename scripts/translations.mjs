/** 日本語と英語でそろえる文章のうち、片方の言語だけを変えた所を探す。意味が合っているかは機械では分からないので、見つけるのは訳し忘れだけ */

/** もう片方の言語の文書の道。対になる言語のない文書もあるので、あるかは読んで確かめる */
const COUNTERPARTS = [
  [/^apps\/web\/messages\/ja\.json$/, 'apps/web/messages/en.json'],
  [/^apps\/web\/messages\/en\.json$/, 'apps/web/messages/ja.json'],
  [/^packages\/manual\/pages\/ja\//, 'packages/manual/pages/en/'],
  [/^packages\/manual\/pages\/en\//, 'packages/manual/pages/ja/'],
  // README.md と README.en.md のように、英語だけ名前に印を付ける文書
  [/\.en\.md$/, '.md'],
  [/\.md$/, '.en.md'],
];

const leavesOf = (value, path) =>
  typeof value === 'string'
    ? [[path, value]]
    : Object.entries(value).flatMap(([key, inner]) =>
        leavesOf(inner, path ? `${path}.${key}` : key),
      );

/** 両方の言語で対応する単位（対応の印、示すときの名前、中身）。文言はキーごと、Markdown は見出しごと */
const unitsOf = (file, content) => {
  if (file.endsWith('.json')) {
    return leavesOf(JSON.parse(content), '').map(([name, text]) => ({ key: name, name, text }));
  }
  // 見出しの文は言語で違うので、並びの番号で対応させる。コードの中の # は見出しではない
  return content
    .replace(/^```[\s\S]*?^```$/gm, (code) => code.replace(/^#/gm, ' #'))
    .split(/^(?=#{1,6} )/m)
    .map((text, key) => ({
      key,
      name: /^#+ (.*)/.exec(text)?.[1] ?? 'はじめの部分',
      text: text.trimEnd(),
    }));
};

/**
 * file で変えたのに、もう片方の言語では変えていない所の名前。before と after は、変える前と後の文書を読む関数（なければ undefined）。
 * 節を片方の言語だけで足すか消すと番号で対応させられないので、見出しの数だけを伝える
 */
export const oneSidedChanges = (file, before, after) => {
  const [from, to] = COUNTERPARTS.find(([path]) => path.test(file)) ?? [];
  if (from === undefined) return [];
  const other = file.replace(from, to);
  const [text, otherText] = [after(file), after(other)];
  if (text === undefined || otherText === undefined) return [];
  const empty = file.endsWith('.json') ? '{}' : '';
  const [was, now, otherWas, otherNow] = [
    before(file) ?? empty,
    text,
    before(other) ?? empty,
    otherText,
  ].map((content) => unitsOf(file, content));
  if (now.length - was.length !== otherNow.length - otherWas.length && file.endsWith('.md')) {
    return ['見出しの数'];
  }
  // 節を足すか消すと番号がずれるので、変える前と比べるときは番号を使わず、同じ名前で同じ中身のものがなければ変えたとみなす
  const changed = (units, old) => {
    const before = new Set(old.map(({ name, text }) => `${name}\n${text}`));
    return units.filter(({ name, text }) => !before.has(`${name}\n${text}`));
  };
  const onlyIn = (units, others) => {
    const translated = new Set(others.map(({ key }) => key));
    return units.flatMap(({ key, name }) => (translated.has(key) ? [] : [name]));
  };
  const written = onlyIn(changed(now, was), changed(otherNow, otherWas));
  // 消した所は変えたあとの文書にないので、変える前の番号で対応させる。書き換えた所は両方に出るので重ねない
  const removed = onlyIn(changed(was, now), changed(otherWas, otherNow));
  return [...new Set([...written, ...removed])];
};
