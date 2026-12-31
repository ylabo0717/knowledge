import { describe, expect, it } from 'vitest';
import { agentEdit, allowStep, answerOf, exposesToAgents, textChanges } from './agent-tools';

describe('exposesToAgents', () => {
  it.each(['/', '/notes/1', '/notes/1/edit', '/trash', '/settings', '/settings/tokens-help'])(
    '%s ではブラウザーのエージェントに画面を出す',
    (pathname) => {
      expect(exposesToAgents(pathname)).toBe(true);
    },
  );

  it.each(['/settings/tokens', '/settings/tokens/', '/settings/tokens/new', '/requests/r-1'])(
    'トークンの画面 %s では出さない',
    (pathname) => {
      expect(exposesToAgents(pathname)).toBe(false);
    },
  );
});

describe('allowStep', () => {
  it('確認の印のない操作は人に聞かずに通す', async () => {
    const ask = async () => false;
    expect(await allowStep({}, ask)).toBe(true);
  });

  it.each([true, false])(
    '確認の印のある操作は、印の文を人に見せ、答え（%s）に従う',
    async (answer) => {
      const asked: string[] = [];
      const ask = async (sentence: string) => {
        asked.push(sentence);
        return answer;
      };

      expect(await allowStep({ confirm: 'このノートを公開する' }, ask)).toBe(answer);
      expect(asked).toEqual(['このノートを公開する']);
    },
  );
});

describe('answerOf', () => {
  it.each([
    ['「許可する」', 'allow', '/notes/1', true],
    // 「許可しない」は value のない Close なので、Esc で閉じたときと同じく returnValue がない
    ['「許可しない」か Esc', undefined, '/notes/1', false],
    ['トークンの画面で「許可する」', 'allow', '/settings/tokens', true],
  ])('%s は人の答え（%s）として返す', (_, returnValue, pathname, expected) => {
    expect(answerOf(returnValue, pathname)).toBe(expected);
  });

  it('トークンの画面へ移って画面が閉じたときは、人の答えにせず誤りを投げる', () => {
    expect(() => answerOf(undefined, '/settings/tokens')).toThrow(
      'エージェントに出さない画面へ移った',
    );
  });
});

describe('textChanges（1 か所だけ変わったとき）', () => {
  it.each([
    ['末尾に足す', 'abc', 'abcd', { from: 3, to: 3, insert: 'd' }],
    ['先頭に足す', 'abc', 'xabc', { from: 0, to: 0, insert: 'x' }],
    ['途中を書き換える', 'a b c', 'a X c', { from: 2, to: 3, insert: 'X' }],
    ['途中を消す', 'abcdef', 'abef', { from: 2, to: 4, insert: '' }],
    ['すべて入れ替える', 'abc', 'xyz', { from: 0, to: 3, insert: 'xyz' }],
    ['同じ文字が続く所に足す', 'aa', 'aaa', { from: 2, to: 2, insert: 'a' }],
    ['前半が同じ絵文字に替える', 'a😀', 'a😁', { from: 1, to: 3, insert: '😁' }],
    ['後半が同じ絵文字に替える', '😀b', '🈀b', { from: 0, to: 2, insert: '🈀' }],
    ['絵文字を足す', '😀', '😀😀', { from: 2, to: 2, insert: '😀' }],
  ])('%s', (_, before, after, expected) => {
    expect(textChanges(before, after)).toEqual([expected]);
  });

  it('同じなら変えない', () => {
    expect(textChanges('abc', 'abc')).toEqual([]);
  });
});

describe('textChanges', () => {
  const apply = (before: string, after: string) =>
    textChanges(before, after).reduceRight(
      (text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to),
      before,
    );

  it('上と下が変わっても、間の変わっていない行には触れない', () => {
    expect(textChanges('上\n\n表\n\n下', '上の行\n\n表\n\n下の行')).toEqual([
      { from: 1, to: 1, insert: 'の行' },
      { from: 7, to: 7, insert: 'の行' },
    ]);
  });

  it.each([
    ['同じ', 'a\nb', 'a\nb'],
    ['行の入れ替え', '一\n二\n三\n四', '三\n一\n四\n二'],
    ['同じ行の重なり', 'a\n\na\n\nb', '\na\nb\n\na\nc'],
    ['すべて消す', 'a\nb', ''],
    ['空から書く', '', 'a\nb'],
    ['絵文字', '😀\nx\n😀b', '😁\nx\n🈀b'],
    ['末尾の改行', 'a\nb\n', 'a\nc\nb'],
  ])('当てると、必ず変えたあとの本文になる: %s', (_, before, after) => {
    expect(apply(before, after)).toBe(after);
  });
});

describe('agentEdit', () => {
  it('書き込めるなら、変わった所だけを返す', () => {
    expect(agentEdit({ text: 'abc', readOnly: false }, 'abXc')).toEqual([
      {
        from: 2,
        to: 2,
        insert: 'X',
      },
    ]);
  });

  it('上と下を書き換えても、間の行（送っている最中のファイルの場所）には触れない', () => {
    expect(agentEdit({ text: '上\n送信中\n下', readOnly: false }, '上1\n送信中\n下1')).toEqual([
      { from: 1, to: 1, insert: '1' },
      { from: 7, to: 7, insert: '1' },
    ]);
  });

  it('改行が \\r\\n でも \\n にそろえ、余分な改行を入れない', () => {
    expect(agentEdit({ text: 'a', readOnly: false }, 'a\r\n- 追記')).toEqual([
      {
        from: 1,
        to: 1,
        insert: '\n- 追記',
      },
    ]);
    expect(agentEdit({ text: 'x\ny\nz', readOnly: false }, 'x\r\nY\r\nz')).toEqual([
      {
        from: 2,
        to: 3,
        insert: 'Y',
      },
    ]);
  });

  it('改行の書き方だけが違う同じ本文は、読み取り専用でも断らない', () => {
    expect(agentEdit({ text: 'a\nb', readOnly: true }, 'a\r\nb')).toEqual([]);
  });

  it('読み取り専用なら、変えずに断る', () => {
    expect(() => agentEdit({ text: 'abc', readOnly: true }, 'abXc')).toThrow('読み取り専用');
  });

  it('変わらないなら、読み取り専用でも断らない', () => {
    expect(agentEdit({ text: 'abc', readOnly: true }, 'abc')).toEqual([]);
  });
});
