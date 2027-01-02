import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import type { NoteRepository, TaskNote } from '../ports/index.js';
import { listOpenTasks, type NoteDeps, type TaskAssignee } from './notes.js';

const viewer: Viewer = { kind: 'session', role: 'member', userId: 'u-alice' };

/** タスクの書き方と、その担当（見る人は alice。bob は有効、gone は利用を終了した人） */
const kinds = {
  担当なし: { body: '- [ ] 掃除', assignee: 'none' },
  自分: { body: '- [ ] @alice 掃除', assignee: 'me' },
  ほかの人: { body: '- [ ] @bob 掃除', assignee: 'others' },
  自分とほかの人: { body: '- [ ] @bob と @alice で掃除', assignee: 'me' },
  いない人: { body: '- [ ] @gone 掃除', assignee: 'none' },
  続きの行で自分: { body: '- [ ] 掃除\n  担当は @alice', assignee: 'me' },
  長い文の終わりで自分: { body: `- [ ] ${'あ'.repeat(300)} @alice`, assignee: 'me' },
  長い続きの終わりで自分: {
    body: `- [ ] 掃除\n  ${'あ'.repeat(300)}\n  ${'い'.repeat(300)}\n  @alice`,
    assignee: 'me',
  },
  コードの中の自分: { body: '- [ ] `@alice` と書く', assignee: 'none' },
  長い囲みのコードの中の自分: { body: '- [ ] `` ` @alice `` と書く', assignee: 'none' },
  次の段落で自分: { body: '- [ ] 掃除\n\n@alice へ', assignee: 'none' },
  済んだ自分: { body: '- [x] @alice 掃除', assignee: null },
} as const satisfies Record<string, { body: string; assignee: TaskAssignee | null }>;
/** @ と書いても人を呼ばない書き方。ほかのタスクとの並びでは変わらないので、1 つずつだけ調べる */
const alone = {
  リンクの文字の自分: { body: '- [ ] [@alice の議事録](/notes/1) を読む', assignee: 'none' },
  リンク先の自分: { body: '- [ ] [議事録](/a(b)?q=@alice) を読む', assignee: 'none' },
  リンクの横の自分: { body: '- [ ] [議事録](/notes/1) @alice が読む', assignee: 'me' },
  題のリンクの自分: { body: '- [ ] [[@alice の手順]] を直す', assignee: 'none' },
  URLの中の自分: { body: '- [ ] https://example.com/?q=@alice を見る', assignee: 'none' },
  コメントの中の自分: { body: '- [ ] 掃除 <!-- @alice --> する', assignee: 'none' },
} as const satisfies Record<string, { body: string; assignee: TaskAssignee }>;
const all = { ...kinds, ...alone };
type Kind = keyof typeof all;
const names = Object.keys(kinds) as Kind[];
const pairs: Kind[][] = [
  ...[...names, ...(Object.keys(alone) as Kind[])].map((name) => [name]),
  ...names.flatMap((a) => names.map((b) => [a, b])),
];

oracleProperty({
  id: 'open-tasks-assignee',
  owns: ['src/usecases/notes.ts#listOpenTasks', 'src/domain/note.ts#openTasksOf'],
  law: {
    statement:
      '自分のノートでは、選んだ担当のタスクだけが、選ばなければすべてのタスクが、本文の順に出る。ほかの人のノートでは、自分を呼んだタスクだけが出て、タグで絞ったときと、ほかの人か担当なしを選んだときは読みに行かない。',
    authority: 'issue #543 の T02・T03 と、TaskAssignee と listOpenTasks のコメント',
    limits:
      '1 つのノートに書き方を 2 つまで並べる。ノートを選ぶ問い合わせ（読めるか、ゴミ箱か）は、接続口の共通テストで確かめる。',
  },
  histories: pairs.flatMap((tasks) =>
    ([undefined, 'me', 'others', 'none'] as const).flatMap((assignee) =>
      [true, false].flatMap((own) =>
        [undefined, '掃除'].map((tag) => ({ tasks, assignee, own, tag })),
      ),
    ),
  ),
  label: ({ tasks, assignee, own, tag }) =>
    `${own ? '自分' : 'ほかの人'}のノート ${assignee ?? 'すべて'} ${tag ?? ''} ${tasks.join('・')}`,
  model: ({ tasks, assignee, own, tag }) => {
    if (!own && (tag !== undefined || assignee === 'others' || assignee === 'none')) return [];
    const wanted = own ? assignee : 'me';
    return tasks.flatMap((kind, index) => {
      const actual = all[kind].assignee;
      return actual !== null && (wanted === undefined || wanted === actual) ? [index] : [];
    });
  },
  driver: async ({ tasks, assignee, own, tag }, observe) => {
    const bodies = tasks.map((kind) => all[kind].body);
    // 区切りの見出しで、前のタスクの続きにならないようにする
    const body = bodies.join('\n\n# 次\n\n');
    const lineOf = (index: number) =>
      bodies.slice(0, index).reduce((line, text) => line + text.split('\n').length + 3, 1);
    const note = {
      id: 'n-1',
      owner: { id: own ? 'u-alice' : 'u-bob' },
      title: '題',
      body,
      tags: ['掃除'],
      updatedAt: new Date(0),
    } as TaskNote;
    const notes = {
      listTaskNotes: async ({ assigned }) => ({
        notes: own || assigned ? [note] : [],
        next: null,
      }),
    } as Pick<NoteRepository, 'listTaskNotes'> as NoteRepository;
    const users: NoteDeps['users'] = {
      findActiveByHandles: async (handles) =>
        ['alice', 'bob']
          .filter((handle) => handles.includes(handle))
          .map((handle) => ({ userId: `u-${handle}`, handle, displayName: handle })),
    };
    try {
      const { items } = await listOpenTasks(
        { notes, users, secrets: { scan: async () => ({ findings: [], complete: true }) } },
        viewer,
        {
          exceptTag: 'ひな形',
          tag,
          assignee,
          handlesIn: (text) => [...text.matchAll(/@([a-z]+)/g)].map((m) => m[1] ?? ''),
          limit: 5,
        },
      );
      observe(
        'タスク',
        items.flatMap((item) =>
          (item.tasks ?? []).map(({ line }) => tasks.findIndex((_, i) => lineOf(i) === line)),
        ),
      );
    } catch (error) {
      observe('タスク', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('タスク', '選んだ担当だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'ほかの人のノートの、ほかの人の担当まで出す',
      history: { enumerated: 'ほかの人のノート me  自分・ほかの人' },
      law: '選んだ担当だけ',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [0, 1] })),
    },
  ],
});
