import { describe, expect, it } from 'vitest';
import { type DraftEdit, editBody } from './draft-edit.js';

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

  it('引用の中の見出しを替えても、次の見出しは引用の中に残る', () => {
    const quoted = '> # A\n> a\n>\n> # B\n';
    const result = editBody(
      quoted,
      [
        { depth: 1, text: 'A', anchor: 'A', offset: 2 },
        { depth: 1, text: 'B', anchor: 'B', offset: quoted.indexOf('# B') },
      ],
      { heading: 'A', newText: '# C\n>' },
    );
    expect(result).toMatchObject({ body: '> # C\n>\n> # B\n' });
  });

  it('ない見出しは断る', () => {
    expect(edited({ heading: 'ない', newText: '' })).toBe('heading_not_found');
  });
});
