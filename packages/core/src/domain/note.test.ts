import { describe, expect, it } from 'vitest';
import {
  canManage,
  canRead,
  canReadDraft,
  canWrite,
  isAdminOverride,
  isBodyShownTo,
  isListedFor,
  type NoteAccessInfo,
  notePermissions,
  noteSection,
  OPEN_TASKS_MAX,
  OPENING_MAX_LENGTH,
  openingOf,
  openTasksOf,
  PROVISIONAL_TITLE_MAX_LENGTH,
  PROVISIONAL_TITLE_MAX_NESTING,
  PROVISIONAL_TITLE_SCAN_LENGTH,
  provisionalTitleOf,
  TASK_TEXT_MAX_LENGTH,
  type Viewer,
} from './note.js';

const owner: Viewer = { kind: 'session', userId: 'u-owner', role: 'member' };
const other: Viewer = { kind: 'session', userId: 'u-other', role: 'member' };
const admin: Viewer = { kind: 'session', userId: 'u-admin', role: 'admin' };
/** 管理者が発行したトークン */
const adminToken: Viewer = {
  kind: 'token',
  userId: 'u-admin',
  tokenId: 't-1',
  scopes: ['notes:write'],
};

const note = (over: Partial<NoteAccessInfo> = {}): NoteAccessInfo => ({
  readerIds: [],
  coEditorIds: [],
  ownerId: 'u-owner',
  visibility: 'public',
  deletedAt: null,
  ...over,
});

describe('canRead', () => {
  it('公開ノートは誰でも読める', () => {
    expect(canRead(note(), other)).toBe(true);
  });

  it('非公開ノートは本人だけが読める', () => {
    const n = note({ visibility: 'private' });
    expect(canRead(n, owner)).toBe(true);
    expect(canRead(n, other)).toBe(false);
  });

  it('管理者は画面からなら非公開ノートを読めるが、トークン経由では読めない', () => {
    const n = note({ visibility: 'private' });
    expect(canRead(n, admin)).toBe(true);
    expect(isAdminOverride(n, admin)).toBe(true);
    expect(canRead(n, adminToken)).toBe(false);
  });

  it('指定した人だけのノートは、本人と指定した人だけが読める。だれも指定していなければ本人だけ', () => {
    const n = note({ visibility: 'restricted', readerIds: ['u-other'] });
    expect(canRead(n, owner)).toBe(true);
    expect(canRead(n, other)).toBe(true);
    expect(canRead(n, { ...other, userId: 'u-third' })).toBe(false);
    expect(canRead(note({ visibility: 'restricted' }), owner)).toBe(true);
    expect(canRead(note({ visibility: 'restricted' }), other)).toBe(false);
  });

  it('指定した人だけのノートも、指定していない管理者は画面からだけ読め（記録が必要）、指定した管理者はふつうに読める', () => {
    const n = note({ visibility: 'restricted', readerIds: ['u-other'] });
    expect(canRead(n, admin)).toBe(true);
    expect(isAdminOverride(n, admin)).toBe(true);
    expect(canRead(n, adminToken)).toBe(false);
    const chosen = note({ visibility: 'restricted', readerIds: ['u-admin'] });
    expect(isAdminOverride(chosen, admin)).toBe(false);
    expect(canRead(chosen, adminToken)).toBe(true);
  });

  it('指定した人を覚えていても、非公開ノートはその人に読めない', () => {
    expect(canRead(note({ visibility: 'private', readerIds: ['u-other'] }), other)).toBe(false);
  });

  it('ゴミ箱のノートは、どの公開範囲でも、本人にも指定した人にも管理者にも読めない', () => {
    for (const visibility of ['public', 'restricted', 'private'] as const) {
      const n = note({
        visibility,
        readerIds: ['u-other'],
        deletedAt: new Date('2026-01-01T00:00:00Z'),
      });
      for (const viewer of [owner, other, admin, adminToken]) {
        expect(canRead(n, viewer)).toBe(false);
      }
    }
  });
});

describe('isListedFor', () => {
  const listed = (overrides: Partial<NoteAccessInfo> = {}, published = true) => ({
    ...note(overrides),
    published,
  });

  it('ゴミ箱にない公開ノートと、ゴミ箱にない本人の非公開ノートだけを並べる', () => {
    expect(isListedFor(listed(), other.userId)).toBe(true);
    expect(isListedFor(listed({ visibility: 'private' }), owner.userId)).toBe(true);
    expect(isListedFor(listed({ visibility: 'private' }), other.userId)).toBe(false);
    expect(isListedFor(listed({ deletedAt: new Date('2026-01-01T00:00:00Z') }), owner.userId)).toBe(
      false,
    );
    expect(
      isListedFor(
        listed({ visibility: 'private', deletedAt: new Date('2026-01-01T00:00:00Z') }),
        owner.userId,
      ),
    ).toBe(false);
  });

  it('まだ公開していないノートは、公開範囲が「公開」でも本人にだけ並べる', () => {
    expect(isListedFor(listed({}, false), owner.userId)).toBe(true);
    expect(isListedFor(listed({}, false), other.userId)).toBe(false);
    expect(
      isListedFor(listed({ deletedAt: new Date('2026-01-01T00:00:00Z') }, false), owner.userId),
    ).toBe(false);
  });

  it('指定した人だけのノートは、公開したあとに、本人と指定した人にだけ並べる', () => {
    const chosen = { visibility: 'restricted', readerIds: ['u-other'] } as const;
    expect(isListedFor(listed(chosen), owner.userId)).toBe(true);
    expect(isListedFor(listed(chosen), other.userId)).toBe(true);
    expect(isListedFor(listed(chosen), 'u-third')).toBe(false);
    expect(isListedFor(listed(chosen, false), other.userId)).toBe(false);
  });

  it('管理者にも、他人の非公開ノートと、自分を指定していないノートは並べない', () => {
    expect(isListedFor(listed({ visibility: 'private' }), admin.userId)).toBe(false);
    expect(isListedFor(listed({ visibility: 'restricted' }), admin.userId)).toBe(false);
  });
});

describe('isBodyShownTo', () => {
  const published = (overrides: Partial<NoteAccessInfo> = {}) => ({
    ...note(overrides),
    published: true,
  });

  it('公開中の版はノートが並ぶ人みなに見せ、下書きは公開したノートでも本人にだけ見せる', () => {
    expect(isBodyShownTo(published(), 'published', other.userId)).toBe(true);
    expect(isBodyShownTo(published(), 'draft', other.userId)).toBe(false);
    expect(isBodyShownTo(published(), 'draft', owner.userId)).toBe(true);
    expect(isBodyShownTo(published({ visibility: 'private' }), 'draft', owner.userId)).toBe(true);
  });

  it('ノートが並ばない人には、どちらの本文も見せない（他人の非公開ノートは管理者にも、ゴミ箱のノートは本人にも）', () => {
    const trashed = published({ deletedAt: new Date('2026-01-01T00:00:00Z') });
    for (const body of ['draft', 'published'] as const) {
      expect(isBodyShownTo(published({ visibility: 'private' }), body, other.userId)).toBe(false);
      expect(isBodyShownTo(published({ visibility: 'private' }), body, admin.userId)).toBe(false);
      expect(isBodyShownTo(trashed, body, owner.userId)).toBe(false);
    }
  });
});

describe('canReadDraft', () => {
  const draft = (over: Partial<NoteAccessInfo> = {}) => ({ ...note(over), coEditors: [] });

  it('下書きを読めるのは本人と共同編集者だけで、管理者も読めない', () => {
    expect(canReadDraft(draft(), owner)).toBe(true);
    expect(canReadDraft(draft(), admin)).toBe(false);
    expect(canReadDraft(draft(), other)).toBe(false);
    const { id: _, ...person } = { id: '', handle: 'o', displayName: 'o', disabled: false };
    const shared = { ...draft(), coEditors: [{ id: other.userId, ...person }] };
    expect(canReadDraft(shared, other)).toBe(true);
    expect(canReadDraft(shared, admin)).toBe(false);
  });

  it('ゴミ箱のノートの下書きは、本人にも読めない', () => {
    expect(canReadDraft(draft({ deletedAt: new Date('2026-01-01T00:00:00Z') }), owner)).toBe(false);
  });
});

describe('canWrite', () => {
  it('書き換えられるのは持ち主と共同編集者だけ（管理者も、読める人も不可）', () => {
    expect(canWrite(note(), owner)).toBe(true);
    expect(canWrite(note(), admin)).toBe(false);
    const restricted = note({ visibility: 'restricted', readerIds: [other.userId] });
    expect(canWrite(restricted, other)).toBe(false);
    const shared = note({ coEditorIds: [other.userId] });
    expect(canWrite(shared, other)).toBe(true);
    expect(canManage(shared, other)).toBe(false);
    expect(canManage(shared, owner)).toBe(true);
  });
});

describe('notePermissions', () => {
  it('edit は持ち主と共同編集者、manage は持ち主だけで、like は読める人みな', () => {
    const of = (edit: boolean, manage: boolean) => ({ edit, manage, like: true });
    const shared = note({ coEditorIds: [other.userId] });
    expect(notePermissions(shared, owner)).toEqual(of(true, true));
    expect(notePermissions(shared, other)).toEqual(of(true, false));
    expect(notePermissions(note(), other)).toEqual(of(false, false));
    expect(notePermissions(note(), admin)).toEqual(of(false, false));
  });

  it('管理者が他人の非公開ノートを読むときは、ふつうの手続きでは見つからないので like は false', () => {
    expect(notePermissions(note({ visibility: 'private' }), admin)).toEqual({
      edit: false,
      manage: false,
      like: false,
    });
    expect(notePermissions(note({ visibility: 'private' }), owner)).toEqual({
      edit: true,
      manage: true,
      like: true,
    });
  });
});

describe('noteSection', () => {
  const body =
    '前置き\n# 導入\n導入の本文\n## 準備\n準備の本文\n### 細目\n細目\n## 手順\n手順の本文\n# 付録\n付録';
  const at = (text: string) => body.indexOf(text);
  const headings = [
    { depth: 1, text: '導入', anchor: '導入', offset: at('# 導入') },
    { depth: 2, text: '準備', anchor: '準備', offset: at('## 準備') },
    { depth: 3, text: '細目', anchor: '細目', offset: at('### 細目') },
    { depth: 2, text: '手順', anchor: '手順', offset: at('## 手順') },
    { depth: 1, text: '付録', anchor: '付録', offset: at('# 付録') },
  ];

  it('見出しから、次の同じかより浅い見出しの前までを返す。深い見出しは節に含める', () => {
    expect(noteSection({ body, headings }, '準備')).toBe('## 準備\n準備の本文\n### 細目\n細目\n');
    expect(noteSection({ body, headings }, '手順')).toBe('## 手順\n手順の本文\n');
  });

  it('あとに同じかより浅い見出しがなければ、本文の終わりまでを返す', () => {
    expect(noteSection({ body, headings }, '付録')).toBe('# 付録\n付録');
  });

  it('知らないアンカーは null', () => {
    expect(noteSection({ body, headings }, '前置き')).toBeNull();
  });
});

describe('openingOf', () => {
  it('題があれば本文の最初から、なければ仮見出しに使った行の次から、仮見出しと同じく記法とコードを除いてつなぐ', () => {
    const body = '# 定例\n\n```\nls\n```\n- [ ] 予算を決める\n続き';
    expect(openingOf({ title: '12/21 のメモ', body })).toBe('定例 予算を決める 続き');
    expect(openingOf({ title: ' ', body })).toBe('予算を決める 続き');
  });

  it('出せる行がなければ null。長い行は切って「…」を付ける', () => {
    expect(openingOf({ title: '', body: '1 行だけ' })).toBeNull();
    expect(openingOf({ title: '題', body: '' })).toBeNull();
    expect(openingOf({ title: '題', body: '𠮷'.repeat(OPENING_MAX_LENGTH + 1) })).toBe(
      `${'𠮷'.repeat(OPENING_MAX_LENGTH)}…`,
    );
  });
});

describe('openTasksOf', () => {
  it('コードを除き、同じ文のタスクも元の行番号で区別する', () => {
    expect(openTasksOf('- [ ] 会場\r\n~~~\n- [ ] 会場\n~~~\r> - [ ] 会場').tasks).toEqual([
      { text: '会場', line: 1 },
      { text: '会場', line: 5, quoted: true },
    ]);
  });

  it('見出しと完了済みの親、単位の続き、引用を区別する', () => {
    const body =
      '## 北棟\n- [ ] 水栓\n  単位はV。\n## 南棟\n- [x] ドア\n  - [ ] 水栓\n    治具B使用\n> - [ ] 旧指示\n\n```\n- [ ] 例\n```';
    expect(openTasksOf(body).tasks).toEqual([
      { text: '水栓', line: 2, heading: '北棟', continuation: '単位はV。' },
      { text: '水栓', line: 6, heading: '南棟', parent: 'ドア', continuation: '治具B使用' },
      { text: '旧指示', line: 8, heading: '南棟', quoted: true },
    ]);
  });

  it.each(['-\n  準備\n  - [ ] 会場', '- 準備\n\n  -\n    - [ ] 会場'])(
    '空の項目を挟んでも親の名前を残す（%s）',
    (body) => {
      expect(openTasksOf(body).tasks).toMatchObject([{ text: '会場', parent: '準備' }]);
    },
  );
  const taskTexts = (body: string) => openTasksOf(body).tasks.map(({ text }) => text);

  it.each([
    [OPEN_TASKS_MAX, false],
    [OPEN_TASKS_MAX + 1, true],
  ])('%s 件あれば、先頭の上限までを返し、まだあるかは %s', (count, more) => {
    const found = openTasksOf('- [ ] 点検\n'.repeat(count));
    expect(found.tasks).toHaveLength(OPEN_TASKS_MAX);
    expect(found.more).toBe(more);
  });

  it('記号がとても多い文も返す', () => {
    expect(taskTexts(`- [ ] ${'~~a~~ '.repeat(150_000)}`)).toEqual([`${'a '.repeat(100)}…`]);
  });

  it('``` や ~~~ で始まる文は、コードのブロックにしないで返す', () => {
    expect(taskTexts('- [ ] ```経費を精算する\n- [ ] ~~~ 締め ~~~')).toEqual([
      '```経費を精算する',
      '~~~ 締め ~~~',
    ]);
  });

  it('済んでいないタスクの文を、リストの記号によらず上から順に返す', () => {
    const body =
      '# 定例\n- [ ] 予算を   決める\n- [x] 日程\n* [ ] 会場\n1. [ ] 案内を送る\n> - [ ] 返事';
    expect(taskTexts(body)).toEqual(['予算を 決める', '会場', '案内を送る', '返事']);
  });

  it('入れ子のタスクは、字下げの幅によらず返す', () => {
    const body = '- 準備\n  - [ ] 机\n    - [ ] 椅子\n\n    - [ ] 電源\n1. 当日\n\t- [ ] 受付';
    expect(taskTexts(body)).toEqual(['机', '椅子', '電源', '受付']);
  });

  it('コードブロックの中、リストでない行、文のない項目は返さない', () => {
    const body =
      '```\n- [ ] 書き方の例\n```\n[ ] 記号だけ\n- [ ]\n- [ ]\n\n段落\n\n    - [ ] 字下げのコード\n\n- [ ] 本物';
    expect(taskTexts(body)).toEqual(['本物']);
  });

  it('引用の中の深い入れ子も返す', () => {
    expect(taskTexts('> - a\n>   - b\n>     - [ ] c\n>\n>       - [ ] d')).toEqual(['c', 'd']);
  });

  it('リストの項目の中や、リストが終わったあとのコードブロックの中は返さない', () => {
    expect(taskTexts('- a\n\n    ```\n    - [ ] コード\n    ```\n\n  - [ ] 本物')).toEqual([
      '本物',
    ]);
    expect(taskTexts('- a\n\n        - [ ] コード')).toEqual([]);
    expect(taskTexts('- * * *\n      - [ ] コード')).toEqual([]);
    expect(taskTexts('-     - [ ] コード')).toEqual([]);
    expect(taskTexts('- [ ] a\n## 例\n    - [ ] コード')).toEqual(['a']);
    expect(taskTexts('- [ ] a\n```\nx\n```\n    - [ ] コード')).toEqual(['a']);
  });

  it('空の項目の下に字下げしたタスクも返す。項目の記号と同じ行にない [ ] は返さない', () => {
    expect(taskTexts('- [ ] x\n-\n    - [ ] t')).toEqual(['x', 't']);
    expect(taskTexts('1.\n    - [ ] t')).toEqual(['t']);
    expect(taskTexts('-\n  [ ] 次の行')).toEqual([]);
    expect(taskTexts('-\n\n    - [ ] コード')).toEqual([]);
  });

  it('段落の続きの文になる番号の行（1 以外から始まるもの）は返さない', () => {
    expect(taskTexts('手順の続き\n3. [ ] 申請する')).toEqual([]);
    expect(taskTexts('手順の続き\n1. [ ] 申請する\n2. [ ] 待つ')).toEqual(['申請する', '待つ']);
    expect(taskTexts('手順の続き\n\n3. [ ] 申請する')).toEqual(['申請する']);
  });

  it('HTML のコメントと HTML のブロックの中は返さない', () => {
    expect(taskTexts('<!--\n- [ ] 隠れている\n\n- [ ] 空行のあとも\n-->\n- [ ] 本物')).toEqual([
      '本物',
    ]);
    expect(taskTexts('<!-- - [ ] 1 行目\n- [ ] 2 行目 --> - [ ] 閉じた行\n- [ ] 本物')).toEqual([
      '本物',
    ]);
    expect(taskTexts('<!-- 閉じた -->\n- [ ] 本物')).toEqual(['本物']);
    expect(taskTexts('<!-- 閉じていない\n\n- [ ] 隠れている')).toEqual([]);
    expect(taskTexts('段落\n<!--\n- [ ] 隠れている\n-->')).toEqual([]);
    // 箱のタグは、空行までが HTML
    expect(taskTexts('<div>\n- [ ] 隠れている\n\n- [ ] 本物\n</div>')).toEqual(['本物']);
    expect(taskTexts('<span class="x">\n- [ ] 隠れている\n\n- [ ] 本物')).toEqual(['本物']);
    expect(taskTexts('<pre>\n\n- [ ] 隠れている\n</pre>\n- [ ] 本物')).toEqual(['本物']);
  });

  it('引用やリストの中の HTML のコメントは、その引用やリストが終わると終わる', () => {
    expect(taskTexts('- a\n  <!--\n  - [ ] 隠れている\n  -->\n  - [ ] 子')).toEqual(['子']);
    expect(taskTexts('> <!--\n> - [ ] 隠れている\n\n- [ ] 本物')).toEqual(['本物']);
  });

  it('HTML に見えても画面に出る行のあとは返す（文の途中の <!--、段落の中のタグだけの行、コードの中）', () => {
    expect(taskTexts('文の途中 <!--\n- [ ] 本物')).toEqual(['本物']);
    expect(taskTexts('段落\n<b>\n- [ ] 本物')).toEqual(['本物']);
    expect(taskTexts('a < b\n- [ ] 本物')).toEqual(['本物']);
    expect(taskTexts('```html\n<!--\n```\n- [ ] 本物')).toEqual(['本物']);
    expect(taskTexts('    <!--\n- [ ] 本物')).toEqual(['本物']);
  });

  it('長い文は切って「…」を付ける。本文の後ろのほうにあるものも返す', () => {
    expect(taskTexts(`- [ ] ${'𠮷'.repeat(TASK_TEXT_MAX_LENGTH + 1)}`)).toEqual([
      `${'𠮷'.repeat(TASK_TEXT_MAX_LENGTH)}…`,
    ]);
    expect(taskTexts(`${'文\n'.repeat(PROVISIONAL_TITLE_SCAN_LENGTH)}\n- [ ] 最後に`)).toEqual([
      '最後に',
    ]);
  });
});

describe('provisionalTitleOf', () => {
  it('リンクや強調の記号を外し、画面に文字の出ない行は飛ばす', () => {
    expect(provisionalTitleOf('[Docker の手順](https://example.invalid/a) @bob')).toBe(
      'Docker の手順 @bob',
    );
    expect(provisionalTitleOf('**[[設計]]** の `メモ`')).toBe('設計 の メモ');
    // 題の中の記号は、読む画面にも題の文字として出る
    expect(provisionalTitleOf('**[[第1回 [社内] 勉強会]]** の準備')).toBe(
      '第1回 [社内] 勉強会 の準備',
    );
    expect(provisionalTitleOf('[[**重要** 手順]] と **[[`pnpm check` と a\\_b]]**')).toBe(
      '**重要** 手順 と `pnpm check` と a_b',
    );
    expect(provisionalTitleOf('![](/files/a.png)\n<!-- 下書き -->\n本文')).toBe('本文');
  });

  it('HTML のコメントと HTML のブロックの中の行は飛ばす', () => {
    expect(provisionalTitleOf('<!--\n書き方の注意\n\n消さない\n-->\n本文')).toBe('本文');
    expect(provisionalTitleOf('<div>\n箱の中\n</div>\n\n本文')).toBe('本文');
    expect(provisionalTitleOf('- <!--\n  注意\n本文')).toBe('本文');
    // 段落の途中のタグだけの行は、HTML のブロックを始めない
    expect(openingOf({ title: '', body: '一行目\n<br>\n三行目' })).toBe('三行目');
  });

  it('文字のある最初の行を仮見出しにし、前後の空白を除いて空白をまとめる', () => {
    expect(provisionalTitleOf('\n  今日の   打ち合わせ \n- 議題')).toBe('今日の 打ち合わせ');
  });

  it('行頭の見出し・引用・リスト・番号・タスクの記法を除く', () => {
    expect(provisionalTitleOf('## 手順書の改訂')).toBe('手順書の改訂');
    expect(provisionalTitleOf('> - [ ] 確認する')).toBe('確認する');
    expect(provisionalTitleOf('1. 申請を出す')).toBe('申請を出す');
    expect(provisionalTitleOf('* [x] 済んだこと')).toBe('済んだこと');
    expect(provisionalTitleOf('# ```経費の手順\n二行目')).toBe('```経費の手順');
  });

  it('記法と区別できない書き方は残す（#タグ、空白のない >）', () => {
    expect(provisionalTitleOf('#設計 の話')).toBe('#設計 の話');
    expect(provisionalTitleOf('>引用')).toBe('引用');
  });

  it('コードブロックの中の行は飛ばし、閉じたあとの行を使う', () => {
    expect(provisionalTitleOf('```ts\nconst a = 1;\n```\nコードの説明')).toBe('コードの説明');
    expect(provisionalTitleOf('~~~~\n~~~\nまだコード\n~~~~\n説明')).toBe('説明');
    expect(provisionalTitleOf('    npm install\n\n手順')).toBe('手順');
    expect(provisionalTitleOf('-     npm install\n手順')).toBe('手順');
  });

  it('info にバッククォートを含む ``` の行はフェンスではなく行内のコードなので、その行を使う', () => {
    expect(provisionalTitleOf('```foo``` の使い方\n本文')).toBe('foo の使い方');
    // ~~~ の info にはバッククォートを書ける
    expect(provisionalTitleOf('~~~ `x`\nコード\n~~~\n説明')).toBe('説明');
  });

  it('引用やリストの中のコードブロックも飛ばす', () => {
    expect(provisionalTitleOf('> ```sh\n> rm x\n> ```\n説明')).toBe('説明');
    expect(provisionalTitleOf('- ```sh\n  rm x\n\n  rm y\n  ```\n説明')).toBe('説明');
    expect(provisionalTitleOf('1. ```\n   rm x\n   ```\n説明')).toBe('説明');
    expect(provisionalTitleOf('- > ```\n  > rm x\n  > ```\n説明')).toBe('説明');
    expect(provisionalTitleOf('>     rm x\n説明')).toBe('説明');
  });

  it('引用やリストが終わると、その中で開いたコードブロックも閉じる', () => {
    expect(provisionalTitleOf('> ```\n> rm x\n\n説明')).toBe('説明');
    expect(provisionalTitleOf('- ```\n  rm x\n説明')).toBe('説明');
    // リストの字下げに足りない行は、引用の中でもリストを終える
    expect(provisionalTitleOf('> - ```\n>   rm x\n> 説明')).toBe('説明');
  });

  it('改行が CRLF や CR の本文でも、コードブロックを閉じる', () => {
    expect(provisionalTitleOf('```\r\nrm x\r\n```\r\n説明')).toBe('説明');
    expect(provisionalTitleOf('```\rrm x\r```\r説明')).toBe('説明');
  });

  it(`本文の先頭 ${PROVISIONAL_TITLE_SCAN_LENGTH} 文字に収まる行だけを調べ、そこに文字のある行がなければ null`, () => {
    const code = `\`\`\`\n${'x\n'.repeat(PROVISIONAL_TITLE_SCAN_LENGTH)}\`\`\`\n`;
    expect(provisionalTitleOf(`${code}説明\n本文`)).toBeNull();
    const blank = '\n'.repeat(PROVISIONAL_TITLE_SCAN_LENGTH - '説明\n'.length);
    expect(provisionalTitleOf(`${blank}説明\n${'a'.repeat(100)}`)).toBe('説明');
    // 先頭の範囲で切れた行は使わない
    expect(provisionalTitleOf(`${blank}説明の続き`)).toBeNull();
  });

  it(`引用とリストは ${PROVISIONAL_TITLE_MAX_NESTING} 段まで見て、それより深い記号は行の文字として読む`, () => {
    const fence = (depth: number) =>
      provisionalTitleOf(`${'> '.repeat(depth)}\`\`\`\n${'> '.repeat(depth)}コード`);
    expect(fence(PROVISIONAL_TITLE_MAX_NESTING)).toBeNull();
    expect(fence(PROVISIONAL_TITLE_MAX_NESTING + 1)).toBe('コード');
  });

  it('文字も数字もない行（区切り線、表の区切り）は飛ばす', () => {
    expect(provisionalTitleOf('---\n|---|---|\n***\n本文')).toBe('本文');
  });

  it('空の本文、コードだけの本文、閉じていないコードブロックの中だけに文字がある本文は null', () => {
    expect(provisionalTitleOf('')).toBeNull();
    expect(provisionalTitleOf(' \n\n')).toBeNull();
    expect(provisionalTitleOf('```\nSELECT 1;\n```\n')).toBeNull();
    expect(provisionalTitleOf('```sh\necho 書きかけ')).toBeNull();
    expect(provisionalTitleOf('\tgo run .')).toBeNull();
  });

  it(`${PROVISIONAL_TITLE_MAX_LENGTH} 文字を超えたら切って「…」を付ける。サロゲートペアは途中で切らない`, () => {
    const long = 'あ'.repeat(PROVISIONAL_TITLE_MAX_LENGTH);
    expect(provisionalTitleOf(long)).toBe(long);
    expect(provisionalTitleOf(`${long}い`)).toBe(`${long}…`);
    const emoji = `a${'😀'.repeat(PROVISIONAL_TITLE_MAX_LENGTH)}`;
    expect(provisionalTitleOf(emoji)).toBe(`a${'😀'.repeat(PROVISIONAL_TITLE_MAX_LENGTH - 1)}…`);
  });
});
