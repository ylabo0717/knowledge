import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import ja from '../messages/ja.json';
import {
  addParaphrase,
  canParaphrase,
  isParaphrased,
  paraphrasesFromText,
  paraphrasesText,
} from './search-paraphrases';

const t = createTranslator({ locale: 'ja', messages: ja, namespace: 'SearchParaphrases' });

describe('言い換えの辞書の欄の文字', () => {
  it('1 行に 1 組を、言い方を「、」でつないで書く', () => {
    expect(
      paraphrasesText([
        ['先頭の0が消える', '先頭ゼロが落ちる'],
        ['ログイン', 'サインイン', 'ログオン'],
      ]),
    ).toBe('先頭の0が消える、先頭ゼロが落ちる\nログイン、サインイン、ログオン');
    expect(paraphrasesText([])).toBe('');
  });

  it('行ごとの組に戻す。区切りは「、」「,」「，」のどれでもよく、前後の空白・空の行・空の言い方は除く', () => {
    expect(
      paraphrasesFromText(
        ' 先頭の0が消える , 先頭ゼロが落ちる \r\n\n ログイン，サインイン、ログオン、\n',
        t,
      ),
    ).toEqual({
      groups: [
        ['先頭の0が消える', '先頭ゼロが落ちる'],
        ['ログイン', 'サインイン', 'ログオン'],
      ],
    });
    expect(paraphrasesFromText('  \n', t)).toEqual({ groups: [] });
  });

  it('濁点を分けて書いた言い方は、探す言葉と同じ形（1 文字にまとめた形）にそろえる', () => {
    expect(paraphrasesFromText(`${'ガイド'.normalize('NFD')}、手引き`, t)).toEqual({
      groups: [['ガイド', '手引き']],
    });
  });

  it('組の形が契約に合わなければ、何行目かを添えて直し方を返す', () => {
    expect(
      paraphrasesFromText('ログイン、サインイン\n\n先頭の0が消える 先頭ゼロが落ちる', t),
    ).toEqual({
      error: '3 行目: 1 組には用語を 2 つ以上、「、」で区切って入力してください',
    });
    const eleven = Array.from({ length: 11 }, (_, i) => `言い方${i}`).join('、');
    expect(paraphrasesFromText(eleven, t)).toEqual({ error: '1 行目: 1 組の用語は 10 個までです' });
    expect(paraphrasesFromText(`${'あ'.repeat(201)}、い`, t)).toEqual({
      error: '1 行目: 用語は 200 文字までです',
    });
  });

  it('英語の画面では、直し方を英語で返す', () => {
    const english = createTranslator({
      locale: 'en',
      messages: en,
      namespace: 'SearchParaphrases',
    });
    expect(paraphrasesFromText('login, sign in\npassword', english)).toEqual({
      error: 'Line 2: Enter at least 2 terms per group, separated by commas',
    });
  });

  it('組の数が上限を超えれば、行を添えずに直し方を返す', () => {
    const lines = Array.from({ length: 101 }, (_, i) => `a${i}、b${i}`).join('\n');
    expect(paraphrasesFromText(lines, t)).toEqual({ error: '言い換えの組は 100 個までです' });
  });
});

describe('addParaphrase', () => {
  const groups = [
    ['有休', '年休'],
    ['VPN', '社外接続'],
  ];

  it('どちらかを含む組に足し、なければ新しい組にする。もうあれば変えない', () => {
    expect(addParaphrase(groups, ['有休', '年次有給休暇'], t)).toEqual({
      groups: [
        ['有休', '年休', '年次有給休暇'],
        ['VPN', '社外接続'],
      ],
    });
    expect(addParaphrase(groups, ['オンボ', 'オンボーディング'], t)).toEqual({
      groups: [...groups, ['オンボ', 'オンボーディング']],
    });
    expect(addParaphrase(groups, ['年休', '有休'], t)).toEqual({ groups });
  });

  it('英字の大文字と小文字だけが違う言葉は、もうあるとみなす', () => {
    expect(isParaphrased(groups, ['vpn', '社外接続'])).toBe(true);
    expect(addParaphrase(groups, ['vpn', '社外接続'], t)).toEqual({ groups });
    expect(addParaphrase(groups, ['vpn', 'リモート接続'], t)).toEqual({
      groups: [
        ['有休', '年休'],
        ['VPN', '社外接続', 'リモート接続'],
      ],
    });
  });

  it('足すと上限を超えるなら、足さずに直し方を返す', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `言い方${i}`);
    expect(addParaphrase([ten], ['言い方0', '別の言い方'], t)).toMatchObject({
      error: '1 組の用語は 10 個までです',
    });
    const full = Array.from({ length: 100 }, (_, i) => [`a${i}`, `b${i}`]);
    expect(addParaphrase(full, ['有休', '年休'], t)).toEqual({
      error: '言い換えの組は 100 個までです',
    });
  });

  it('区切りの入った言葉は、組にできない', () => {
    expect(canParaphrase(['オンボ', 'オンボーディング'])).toBe(true);
    expect(canParaphrase(['名刺、発注', '名刺'])).toBe(false);
  });
});
