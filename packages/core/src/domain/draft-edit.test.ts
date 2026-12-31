import { describe, expect, it } from 'vitest';
import { type DraftEdit, editBody, growsTooLarge } from './draft-edit.js';

const body = [
  '# 準備',
  '',
  '一',
  '',
  '## 設定',
  '',
  'タイムアウトは30秒。👍',
  '',
  '# 確認',
  '',
  '一',
  '',
].join('\n');
const headings = [
  { depth: 1, text: '準備', anchor: '準備', offset: 0 },
  { depth: 2, text: '設定', anchor: '設定', offset: body.indexOf('## 設定') },
  { depth: 1, text: '確認', anchor: '確認', offset: body.indexOf('# 確認') },
];
const edited = (edit: DraftEdit) => {
  const result = editBody(body, headings, edit);
  return typeof result === 'string' ? result : result.body;
};

describe('editBody', () => {
  it('oldText に一致する 1 か所だけを替え、ほかは 1 文字も変えない', () => {
    expect(edited({ oldText: '30秒。👍', newText: '60秒。👍' })).toBe(body.replace('30秒', '60秒'));
  });

  it('同じ文がほかの節にもあれば、heading で絞ったときだけ替える', () => {
    expect(edited({ oldText: '一', newText: '二' })).toBe('text_not_unique');
    expect(edited({ heading: '確認', oldText: '一', newText: '二' })).toBe(
      body.replace('# 確認\n\n一', '# 確認\n\n二'),
    );
    expect(edited({ heading: '設定', oldText: '一', newText: '二' })).toBe('text_not_found');
  });

  it('節をまるごと替えると、子の見出しも含めて替わり、次の見出しの前の空行は残る', () => {
    expect(edited({ heading: '準備', newText: '# 用意\n\n新しい' })).toBe(
      '# 用意\n\n新しい\n\n# 確認\n\n一\n',
    );
    // 終わりに改行を付けても付けなくても、同じ結果になる
    expect(edited({ heading: '設定', newText: '## 設定\n\n60秒\n\n\n' })).toBe(
      '# 準備\n\n一\n\n## 設定\n\n60秒\n\n# 確認\n\n一\n',
    );
  });

  it('newText を空にすると、節が空行を残さずに消える', () => {
    expect(edited({ heading: '設定', newText: '' })).toBe('# 準備\n\n一\n\n# 確認\n\n一\n');
  });

  it('下線の見出し（===）の前には空行を残すか足し、前の行とつながらせない', () => {
    // 文字の位置は 'B' の行の始まり
    const at = (text: string, name: string, offset = text.indexOf(name)) => ({
      depth: 1,
      text: name,
      anchor: name,
      offset,
    });
    const next = (text: string, heading: string, newText: string) => {
      const result = editBody(text, [at(text, '# A'), at(text, 'B')], { heading, newText });
      return typeof result === 'string' ? result : result.body;
    };
    expect(next('# A\nB\n===\n', '# A', '# A\n\n文')).toBe('# A\n\n文\n\nB\n===\n');
    expect(next('# A\n\n一\n  \nB\n===\n', '# A', '# A\n\n文')).toBe('# A\n\n文\n\nB\n===\n');
    expect(next('前\n# A\n\nB\n===\n', '# A', '')).toBe('前\n\nB\n===\n');
    expect(next('前\n# A\n\nB\n===\n', '# A', 'C\n===')).toBe('前\n\nC\n===\n\nB\n===\n');
  });

  it('節を替えるか消しても、前後の行が別のものに変わらない', () => {
    // 節の見出しは '# A'、次の見出しは next の文字から始まる
    const replaced = (text: string, next: string | null, newText: string) => {
      const headings = ['# A', ...(next === null ? [] : [next])].map((name) => ({
        depth: 1,
        text: name,
        anchor: name,
        offset: text.indexOf(name),
      }));
      const result = editBody(text, headings, { heading: '# A', newText });
      return typeof result === 'string' ? result : result.body;
    };
    // HTML のブロックは空行まで続くので、空行がないと次の見出しものみ込む
    expect(replaced('# A\n文\n# B\n', '# B', '# A\n\n<div>\nx\n</div>')).toBe(
      '# A\n\n<div>\nx\n</div>\n\n# B\n',
    );
    // # のあとに空白がなければ見出しではなく、上の段落の続きになる
    expect(replaced('前\n# A\n\n#1 の件\n===\n', '#1', '')).toBe('前\n\n#1 の件\n===\n');
    expect(replaced('前\n# A\n', null, '#1 の件')).toBe('前\n\n#1 の件\n');
    // 全角の空白だけの行と、# のあとの全角の空白は、Markdown では文字になる
    expect(replaced('前\n　\n# A\n\nB\n===\n', 'B', '')).toBe('前\n　\n\nB\n===\n');
    expect(replaced('前\n# A\n', null, '#　文')).toBe('前\n\n#　文\n');
    // 替える見出しと次の見出しの字下げは除く。残すと、リストの項目の続きや字下げのコードになって、見出しが消える
    expect(replaced('前\n  # A\n\nB\n===\n', 'B', '')).toBe('前\n\nB\n===\n');
    expect(replaced('前\n\n  # A\n', null, '  # A\n\n文')).toBe('前\n\n  # A\n\n文\n');
    expect(replaced('# A\n\n文\n\n  # B\n', '# B', '# A\n\n- 一')).toBe('# A\n\n- 一\n\n# B\n');
    expect(replaced('- 一\n\n# A\n\n  # B\n', '# B', '')).toBe('- 一\n\n# B\n');
  });

  it('途中に改行が長く並んでいても、終わりの改行だけを見る', () => {
    const long = `一${'\n'.repeat(300_000)}二`;
    expect(edited({ heading: '確認', newText: long })).toBe(
      `${body.slice(0, body.indexOf('# 確認'))}${long}\n`,
    );
  });

  it('ない見出しは断る', () => {
    expect(edited({ heading: 'ない', newText: '' })).toBe('heading_not_found');
  });
});

it('growsTooLarge は、自動保存の要求に入らない長さまで増やすときだけ true。もともと長い本文を短くするのは止めない', () => {
  // 要求の 1 MiB のうち、本文には 1000 KiB まで。前後の引用符で 2 バイト、「あ」は 3 バイト、改行は記号 2 つで 2 バイト
  const limit = 1000 * 1024;
  const longest = `${'あ'.repeat((limit - 4) / 3)}xx`;
  expect(growsTooLarge('', longest)).toBe(false);
  expect(growsTooLarge('', `${longest}x`)).toBe(true);
  expect(growsTooLarge('', '\n'.repeat(limit / 2))).toBe(true);
  expect(growsTooLarge(`${longest}xx`, `${longest}x`)).toBe(false);
  // 文字の数が同じでも、バイト数が増えれば止める
  expect(growsTooLarge('x'.repeat(limit / 2), 'あ'.repeat(limit / 2))).toBe(true);
});
