import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import type { NoteDraft } from './api';
import {
  type AutosaveEvent,
  type AutosaveState,
  confirmationOf,
  type Draft,
  initialAutosave,
  type PublishTarget,
  refOf,
  transition,
} from './autosave';
import {
  attachmentsIn,
  closedLinks,
  publishChanges,
  publishOutcome,
  publishPlan,
  reviewReady,
  shareUrl,
} from './publish-confirm';

const ID_A = '0b8f7c2e-1d3a-4c5b-9e6f-7a8b9c0d1e2f';
const ID_B = '1c9e8d3f-2e4b-4d6c-8f7a-8b9cad0e1f30';

const note = (over: Partial<NoteDraft> = {}): NoteDraft => ({
  trashScope: 'a'.repeat(64),
  createdByType: 'human',
  id: 'n1',
  title: '手順書',
  tags: [],
  emoji: null,
  aiGenerated: false,
  markdown: '本文',
  visibility: 'public',
  version: 3,
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-12-16T10:00:00+09:00',
  ...over,
});
const open = (over: Partial<NoteDraft> = {}): AutosaveState => {
  const n = note(over);
  return initialAutosave({
    ...refOf(n),
    title: n.title,
    tags: n.tags,
    emoji: null,
    aiGenerated: false,
    markdown: n.markdown,
  });
};
const run = (state: AutosaveState, ...events: AutosaveEvent[]) =>
  events.reduce((s, e) => transition(s, e).state, state);
const publish = (state: AutosaveState): AutosaveEvent => ({
  type: 'publish',
  confirmed: confirmationOf(state),
});
const published = (revision: number, over: Partial<NoteDraft> = {}): AutosaveEvent => ({
  type: 'published',
  note: refOf(note({ publishedRevision: revision, hasUnpublishedChanges: false, ...over })),
});

describe('ノートの状態ごとの操作名と確認の中身（publishPlan）', () => {
  it('まだ公開していなければ「公開設定へ」で開き、公開先と内容と見た目を確かめる。公開範囲で確定の名前を分ける', () => {
    const toAll = publishPlan(
      { visibility: 'public', publishedRevision: null, readers: [], coEditors: [] },
      wordsIn('Publish'),
    );
    expect(toAll).toMatchObject({
      open: '公開設定へ',
      review: 'settings',
      confirm: '全員に公開',
    });
    const privately = publishPlan(
      { visibility: 'private', publishedRevision: null, readers: [], coEditors: [] },
      wordsIn('Publish'),
    );
    expect(privately).toMatchObject({
      open: '公開設定へ',
      review: 'settings',
      confirm: '非公開で確定',
    });
  });

  it('公開したあとは「変更を確認」で開き、公開中の版との差を確かめる', () => {
    expect(
      publishPlan(
        { visibility: 'public', publishedRevision: 2, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ),
    ).toMatchObject({
      open: '変更を確認',
      review: 'changes',
      confirm: '全員に公開',
    });
    expect(
      publishPlan(
        { visibility: 'private', publishedRevision: 2, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ),
    ).toMatchObject({
      open: '変更を確認',
      review: 'changes',
      confirm: '非公開のまま確定',
    });
  });

  it('非公開の版は、管理者も読めることを書く', () => {
    for (const publishedRevision of [null, 2]) {
      const { readers } = publishPlan(
        { visibility: 'private', publishedRevision, readers: [], coEditors: [] },
        wordsIn('Publish'),
      );
      expect(readers).toContain('管理者');
    }
    expect(
      publishPlan(
        { visibility: 'public', publishedRevision: null, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ).readers,
    ).toContain('全員');
  });

  it('非公開の版は、全員に共有できるように案内しない（共有のリンクを出さない）', () => {
    expect(
      publishPlan(
        { visibility: 'public', publishedRevision: null, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ).share,
    ).toBe(true);
    expect(
      publishPlan(
        { visibility: 'public', publishedRevision: 2, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ).share,
    ).toBe(true);
    expect(
      publishPlan(
        { visibility: 'private', publishedRevision: null, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ).share,
    ).toBe(false);
    expect(
      publishPlan(
        { visibility: 'private', publishedRevision: 2, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ).share,
    ).toBe(false);
  });

  it('前に公開したバージョンと比べるフィードの案内は、ほかの人に公開し直したときだけ出す', () => {
    const feedGuide = (visibility: PublishTarget['visibility'], publishedRevision: number | null) =>
      publishPlan({ visibility, publishedRevision, readers: [], coEditors: [] }, wordsIn('Publish'))
        .feedGuide;
    expect(feedGuide('public', null)).toBe(false);
    expect(feedGuide('restricted', null)).toBe(false);
    expect(feedGuide('public', 2)).toBe(true);
    expect(feedGuide('restricted', 2)).toBe(false);
    expect(feedGuide('private', 2)).toBe(false);
  });

  it('反映できたときの文に、初めての公開のほかは版の番号を出し、フィードへの掲載は約束しない', () => {
    const cases = [
      [
        { visibility: 'public', publishedRevision: null, readers: [], coEditors: [] },
        '全員に公開しました',
      ],
      [
        { visibility: 'private', publishedRevision: null, readers: [], coEditors: [] },
        'バージョン 1 を非公開で確定しました',
      ],
      [
        { visibility: 'public', publishedRevision: 2, readers: [], coEditors: [] },
        'バージョン 1 を全員に公開しました',
      ],
      [
        { visibility: 'private', publishedRevision: 2, readers: [], coEditors: [] },
        'バージョン 1 を非公開のまま確定しました',
      ],
    ] satisfies [Omit<PublishTarget, 'relationIds' | 'relationsChanged'>, string][];
    for (const [target, text] of cases) {
      const plan = publishPlan(target, wordsIn('Publish'));
      expect(plan.done(1)).toBe(text);
      expect(plan.done(1)).not.toContain('フィード');
    }
  });

  it('指定した人だけなら、読める人の数を書き、共有のリンクは出す', () => {
    const people = ['hanako', 'taro'].map((handle) => ({
      id: handle,
      handle,
      displayName: handle,
      disabled: false,
    }));
    const plan = (publishedRevision: number | null, readers: PublishTarget['readers']) =>
      publishPlan(
        { visibility: 'restricted', publishedRevision, readers, coEditors: [] },
        wordsIn('Publish'),
      );
    expect(plan(null, people)).toMatchObject({
      readers: '読めるのは、あなたと、指定した 2 人と、管理者だけです。',
      confirm: '指定した人だけに公開',
      share: true,
    });
    expect(plan(null, []).readers).toBe('確定した内容を読めるのは、あなたと管理者だけです。');
    expect(plan(null, people).done(1)).toBe('指定した人だけに公開しました');
    expect(plan(2, people).done(3)).toBe('バージョン 3 を指定した人だけに公開しました');
    expect(plan(2, people).agentConfirm).toContain('指定した人');
  });

  it('指定読者も共同編集者もいなければ、共有せずに確定し、共有のリンクを案内しない', () => {
    const disabled = { id: 'a', handle: 'a', displayName: 'a', disabled: true };
    for (const publishedRevision of [null, 2]) {
      const plan = publishPlan(
        { visibility: 'restricted', publishedRevision, readers: [disabled], coEditors: [] },
        wordsIn('Publish'),
      );
      expect(plan.confirm).toBe('共有せずに確定');
      expect(plan.agentConfirm).toContain('共有せずに');
      expect(plan.done(3)).toBe('バージョン 3 を共有せずに確定しました');
      expect(plan.share).toBe(false);
    }
  });

  it('共同編集者は指定読者を兼ねても 1 人と数え、指定読者から外しても読める', () => {
    const editor = { id: 'a', handle: 'a', displayName: 'a', disabled: false };
    const reader = { id: 'b', handle: 'b', displayName: 'b', disabled: false };
    const plan = (people: PublishTarget['readers'], locale: 'ja' | 'en' = 'ja') =>
      publishPlan(
        { visibility: 'restricted', publishedRevision: 2, readers: people, coEditors: [editor] },
        wordsIn('Publish', locale),
      );
    expect(plan([editor, reader]).readers).toContain('共同編集者を含む 2 人');
    expect(plan([editor]).readers).toBe(plan([]).readers);
    expect(plan([]).readers).toContain('共同編集者を含む 1 人');
    expect(plan([], 'en').readers).toContain('co-editor');
    expect(plan([]).confirm).toBe('指定した人だけに公開');
    expect(plan([]).share).toBe(true);
    expect(plan([]).feedGuide).toBe(true);
  });

  it('AI エージェントが確定を押すときに人に見せる文は、だれに見せるかを含む', () => {
    expect(
      publishPlan(
        { visibility: 'public', publishedRevision: 2, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ).agentConfirm,
    ).toContain('全員');
    expect(
      publishPlan(
        { visibility: 'private', publishedRevision: null, readers: [], coEditors: [] },
        wordsIn('Publish'),
      ).agentConfirm,
    ).toContain('管理者');
  });
});

describe('本文の添付（attachmentsIn）', () => {
  it('画像とリンクの添付を、重なりを除いて出てきた順に、ファイル名を戻して返す', () => {
    const markdown = [
      `![図](/files/${ID_A}/%E5%9B%B3.png)`,
      `[議事録.pdf](/files/${ID_B}/%E8%AD%B0%E4%BA%8B%E9%8C%B2.pdf)`,
      `もう一度 ![図](/files/${ID_A}/%E5%9B%B3.png)`,
    ].join('\n');
    expect(attachmentsIn(markdown)).toEqual([
      { id: ID_A, name: '図.png' },
      { id: ID_B, name: '議事録.pdf' },
    ]);
  });

  it('ID の大文字は小文字にそろえ、括弧を符号にしたファイル名も戻す', () => {
    expect(attachmentsIn(`[a](/files/${ID_A.toUpperCase()}/a%28b%29.txt)`)).toEqual([
      { id: ID_A, name: 'a(b).txt' },
    ]);
  });

  it('ファイルの ID でないパスと、ほかのサイトの URL は添付にしない', () => {
    expect(attachmentsIn('[x](/files/abc/x.png) [y](https://example.com/y.png)')).toEqual([]);
  });
});

describe('ほかの人が開けないリンク（closedLinks）', () => {
  const id = (n: number) => `0b8f7c2e-1d3a-4c5b-9e6f-${String(n).padStart(12, '0')}`;
  const shown = (n: number, visibility: PublishTarget['visibility'] = 'public') => ({
    id: id(n),
    visibility,
  });

  const a = (n: number, text: string, more = '') => ({ href: `/notes/${id(n)}${more}`, text });

  it('下見で返らないノート（未公開など）と非公開のノートへのリンクを、リンクの文字と一緒に 1 回ずつ返す', async () => {
    const url = `https://knowledge.example.com/notes/${id(3)}`;
    const anchors = [
      a(1, '公開した手順'),
      a(2, '読書 [A&B]', '#a'),
      { href: url, text: url },
      a(2, '読書'),
      // 画像だけのリンクには文字がない
      a(4, ''),
    ];
    expect(await closedLinks(anchors, null, async () => [shown(1), shown(3, 'private')])).toEqual([
      { id: id(2), label: '読書 [A&B]' },
      { id: id(3), label: url },
      { id: id(4), label: `/notes/${id(4)}` },
    ]);
  });

  it('指定した人だけのノートは、読む人の全員が開けるとは限らないので、いつも知らせる', async () => {
    const find = async () => [shown(1, 'restricted')];
    expect(await closedLinks([a(1, '限定')], null, find)).toEqual([{ id: id(1), label: '限定' }]);
  });

  it('ホストだけ省いた URL や .. を含むパスも、行き先がノートなら数える', async () => {
    const anchors = [
      { href: `//knowledge.example.com/notes/${id(1)}/`, text: '1' },
      { href: `/notes/x/../${id(2)}?a=1&b=2#c`, text: '2' },
    ];
    expect((await closedLinks(anchors, null, async () => [])).map((link) => link.id)).toEqual([
      id(1),
      id(2),
    ]);
  });

  it('ノートの下のパス・ほかのパス・URL でない行き先は数えない', async () => {
    const anchors = [
      a(1, '編集', '/edit'),
      { href: `/api/v1/notes/${id(1)}`, text: 'API' },
      { href: `../notes/${id(1)}`, text: '相対' },
      { href: 'mailto:a@example.com', text: 'メール' },
      { href: 'https://[', text: '壊れた URL' },
      { href: '/notes/new?title=x', text: 'まだない題' },
    ];
    expect(await closedLinks(anchors, null, async () => [])).toEqual([]);
  });

  it('公開するノート自身へのリンクは数えない。リンクがなければ下見を読まない', async () => {
    const find = async () => {
      throw new Error('読まないはず');
    };
    expect(await closedLinks([a(1, 'この節', '#a')], id(1), find)).toEqual([]);
  });

  it('下見の上限を超える数のリンクは、分けて読む', async () => {
    const anchors = Array.from({ length: 31 }, (_, n) => a(n, 'n'));
    const asked: number[] = [];
    const closed = await closedLinks(anchors, null, async (ids) => {
      asked.push(ids.length);
      return ids.filter((i) => i !== id(30)).map((i) => ({ id: i, visibility: 'public' }));
    });
    expect(asked).toEqual([30, 1]);
    expect(closed.map((link) => link.id)).toEqual([id(30)]);
  });
});

describe('公開中の版との差（publishChanges）', () => {
  const base: Draft = {
    title: '手順書',
    tags: ['運用'],
    emoji: null,
    aiGenerated: false,
    markdown: `# 手順\n1. 入る\n![旧](/files/${ID_A}/old.png)`,
  };

  it('題・タグ・本文の差と、足した添付・外した添付を出す', () => {
    const draft: Draft = {
      title: '手順書（改）',
      tags: ['運用', '夜間'],
      emoji: null,
      aiGenerated: false,
      markdown: `# 手順\n1. 入る\n2. 出る\n[新](/files/${ID_B}/new.pdf)`,
    };
    const changes = publishChanges(base, draft);
    expect(changes.title).toEqual({ published: '手順書', draft: '手順書（改）' });
    expect(changes.tags).toEqual({ published: ['運用'], draft: ['運用', '夜間'] });
    expect(changes.body).toEqual({
      line: 3,
      published: [`![旧](/files/${ID_A}/old.png)`],
      draft: ['2. 出る', `[新](/files/${ID_B}/new.pdf)`],
    });
    expect(changes.attachments).toEqual({
      added: [{ id: ID_B, name: 'new.pdf' }],
      removed: [{ id: ID_A, name: 'old.png' }],
    });
    expect(changes.none).toBe(false);
  });

  it('同じ添付を本文の別の場所へ動かしただけなら、添付の差は出さない', () => {
    const moved: Draft = { ...base, markdown: `![旧](/files/${ID_A}/old.png)\n# 手順\n1. 入る` };
    expect(publishChanges(base, moved).attachments).toEqual({ added: [], removed: [] });
  });

  it('タグは表記をそろえて比べる', () => {
    expect(publishChanges(base, { ...base, tags: ['運用'] }).tags).toBeNull();
  });

  it('絵文字だけが違っても、確定する変更として出す', () => {
    const changes = publishChanges(base, { ...base, emoji: '📘' });
    expect(changes.emoji).toEqual({ published: null, draft: '📘' });
    expect(changes.none).toBe(false);
    // 外したときも同じ
    expect(publishChanges({ ...base, emoji: '📘' }, base).emoji).toEqual({
      published: '📘',
      draft: null,
    });
  });

  it('AI 生成の印だけが違っても、確定する変更として出し、確定できる', () => {
    const marked = { ...base, aiGenerated: true };
    expect(publishChanges(base, marked)).toMatchObject({
      aiGenerated: { published: false, draft: true },
      none: false,
    });
    expect(publishChanges(marked, base).aiGenerated).toEqual({ published: true, draft: false });
    expect(reviewReady('changes', base, marked, false)).toBe(true);
  });

  it('公開中の版と同じなら、差はないとする', () => {
    expect(publishChanges(base, base)).toMatchObject({
      title: null,
      tags: null,
      emoji: null,
      aiGenerated: null,
      body: null,
      attachments: { added: [], removed: [] },
      none: true,
    });
  });
});

describe('確定のあとの成り行き（publishOutcome）', () => {
  it('保存と公開を送っているあいだは送っている', () => {
    const typed = run(open(), {
      type: 'edited',
      draft: { title: '手順書', tags: [], emoji: null, aiGenerated: false, markdown: 'A' },
    });
    const pressed = transition(typed, publish(typed)).state;
    expect(publishOutcome(pressed)).toEqual({ kind: 'sending' });
    expect(publishOutcome(transition(open(), publish(open())).state)).toEqual({ kind: 'sending' });
  });

  it('公開できたら、その版と、確定のあとに書いた分が下書きに残っているかを出す', () => {
    const pressed = transition(open(), publish(open())).state;
    expect(publishOutcome(run(pressed, published(1)))).toEqual({
      kind: 'done',
      revision: 1,
      leftover: false,
    });
    const appended = run(
      pressed,
      {
        type: 'edited',
        draft: {
          title: '手順書',
          tags: [],
          emoji: null,
          aiGenerated: false,
          markdown: '本文\n追記',
        },
      },
      published(1),
    );
    expect(publishOutcome(appended)).toEqual({ kind: 'done', revision: 1, leftover: true });
  });

  it('サーバーが変化なしで返した（公開中の版が押したときのまま）ら、公開したとは出さない', () => {
    const revised = open({ publishedRevision: 3 });
    const pressed = transition(revised, publish(revised)).state;
    expect(publishOutcome(run(pressed, published(3)))).toEqual({ kind: 'unchanged' });
  });

  it('結果が分からず読み直しているあいだは確かめている。確かめられたら公開できた', () => {
    const pressed = transition(open(), publish(open())).state;
    const lost = run(pressed, { type: 'failed', message: '通信', unknown: true });
    expect(publishOutcome(lost)).toEqual({ kind: 'checking' });
    const checked = run(lost, {
      type: 'publicationChecked',
      published: {
        visibility: 'public',
        revision: 1,
        outdated: false,
        content: { title: '手順書', tags: [], emoji: null, aiGenerated: false, markdown: '本文' },
      },
    });
    expect(publishOutcome(checked)).toEqual({ kind: 'done', revision: 1, leftover: false });
  });

  it('止められた・断られた・食い違った・確定を受け付けなかったときは、確認に戻す', () => {
    const pressed = transition(open(), publish(open())).state;
    const stopped: AutosaveEvent[] = [
      { type: 'secretsFound', secrets: { findings: [], complete: false } },
      { type: 'targetChanged', current: note({ visibility: 'private' }) },
      { type: 'conflicted', current: note({ version: 9, markdown: 'ほか' }) },
      { type: 'failed', message: '断った', unknown: false },
    ];
    for (const event of stopped) {
      expect(publishOutcome(run(pressed, event))).toEqual({ kind: 'stopped' });
    }
    // 確かめたあとに内容が変わった確定は受け付けない
    const stale = run(
      open(),
      {
        type: 'edited',
        draft: {
          title: '手順書',
          tags: [],
          emoji: null,
          aiGenerated: false,
          markdown: '書き換えた',
        },
      },
      publish(open()),
    );
    expect(publishOutcome(stale)).toEqual({ kind: 'stopped' });
  });
});

describe('確定できる確認の中身（reviewReady）', () => {
  const published: Draft = {
    title: '手順書',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '本文',
  };

  it('初めての公開は、比べる版がなくても確定できる', () => {
    expect(reviewReady('settings', null, published, false)).toBe(true);
  });

  it('改訂は、公開中の版を読めていて、下書きと差があるときだけ確定できる', () => {
    expect(reviewReady('changes', null, published, true)).toBe(false);
    expect(reviewReady('changes', published, { ...published, markdown: '本文\n追記' }, false)).toBe(
      true,
    );
  });

  it('改訂で公開中の版と差がなければ、確定できない（新しい版はできない）', () => {
    expect(reviewReady('changes', published, published, false)).toBe(false);
    // ほかのノートとの関係だけを変えた
    expect(reviewReady('changes', published, published, true)).toBe(true);
  });
});

describe('共有のリンク（shareUrl）', () => {
  it('読む画面の URL を、画面のオリジンで作る', () => {
    expect(shareUrl('https://knowledge.example.com', 'n1')).toBe(
      'https://knowledge.example.com/notes/n1',
    );
  });
});
