// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));
const { get, getDraftRelations, match } = vi.hoisted(() => ({
  get: vi.fn(),
  getDraftRelations: vi.fn(),
  match: vi.fn(),
}));
vi.mock('../../lib/api', () => ({
  browserApi: {
    notes: { get, getDraftRelations },
    users: { list: vi.fn(), match },
    me: { recentReaders: async () => ({ groups: [] }) },
  },
}));

import {
  type AutosaveEvent,
  type AutosaveState,
  type Draft,
  initialAutosave,
  transition,
} from '../../lib/autosave';
import type { UndescribedImage } from '../../lib/undescribed-images';
import {
  type PreviewResult,
  PublishControl,
  PublishedVersion,
  readPublication,
} from './publish-dialog';

let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((button) => button.textContent === name)?.click(),
  );

/** まだ公開していないノートの書く画面の状態 */
const unpublished = (over: Partial<Draft> = {}, createdByType: 'human' | 'agent' = 'human') =>
  initialAutosave({
    trashScope: 'a'.repeat(64),
    id: 'n-1',
    createdByType,
    version: 1,
    visibility: 'private',
    publishedRevision: null,
    readers: [],
    coEditors: [],
    hasUnpublishedChanges: true,
    hasUnpublishedAgentEdits: false,
    relationIds: [],
    relationsChanged: false,
    acceptsComments: true,
    secrets: { findings: [], complete: true },
    updatedAt: '2026-12-23T10:00:00+09:00',
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '本文',
    ...over,
  });

const show = (
  state: AutosaveState,
  fire: (event: AutosaveEvent) => void = () => {},
  coEditing = false,
  html = '<p>本文</p>',
  renderPreview: (markdown: string) => Promise<PreviewResult> = async () => ({
    kind: 'shown',
    value: { html, converted: html, mentions: [] },
  }),
  onDescribe: (image: UndescribedImage) => HTMLElement | null = () => null,
) =>
  act(async () =>
    root.render(
      <WithMessages>
        <PublishedVersion state={state} coEditing={coEditing} />
        <PublishControl
          state={state}
          attachments={{ uploading: 0, failed: 0 }}
          onShowFailed={() => {}}
          onDescribe={onDescribe}
          fire={fire}
          renderPreview={renderPreview}
          coEditing={coEditing}
        />
      </WithMessages>,
    ),
  );

/** 公開の確認の「公開したときの見た目」 */
const appearance = () =>
  document.querySelector('[role=dialog] [aria-label="公開したときの見た目"]');
const titleInDialog = () => appearance()?.querySelector('[data-note-title]')?.textContent;

it('公開先の選択肢は短い名前で選べ、だれが読めるかを説明として添える', async () => {
  await show(unpublished());
  await press('公開設定へ');
  const cards = [...document.querySelectorAll('[role=dialog] [role=radio]')].map((radio) => [
    document.getElementById(radio.getAttribute('aria-labelledby') ?? '')?.textContent ??
      radio.closest('label')?.textContent,
    document.getElementById(radio.getAttribute('aria-describedby') ?? '')?.textContent,
  ]);
  expect(cards).toEqual([
    ['公開', 'ログインした人全員'],
    ['指定した人だけ', '選んだ人と管理者'],
    ['非公開', '自分と管理者だけ'],
  ]);
});

it('空のノートでは「公開設定へ」を押せないわけをボタンの説明にし、書き始めると消す', async () => {
  const reason = 'タイトルか本文を入力すると、公開設定に進めます';
  const open = () => document.querySelector('button[aria-haspopup=dialog]');
  const described = () =>
    document.getElementById(open()?.getAttribute('aria-describedby') ?? '')?.textContent;
  await show(unpublished({ title: '', markdown: '' }));
  expect(open()?.getAttribute('aria-disabled')).toBe('true');
  expect(described()).toBe(reason);
  await show(unpublished());
  expect(open()?.getAttribute('aria-disabled')).not.toBe('true');
  expect(described()).toBeUndefined();
  expect(document.body.textContent).not.toContain(reason);
});

it('公開前の保存でログインが切れたら、確認画面から別のタブでログインできる', async () => {
  const state = unpublished();
  await show(state);
  await press('公開設定へ');
  await show({
    ...state,
    status: { kind: 'error', message: 'ログインし直してください', loginRequired: true },
  });
  const link = document.querySelector('[role=dialog] [role=alert] a[href="/login"]');
  expect(link?.getAttribute('target')).toBe('_blank');
});

it.each(['ambiguous', 'unavailable'])(
  'タイトルだけでは決まらないリンクは公開前に選び方を知らせる %s',
  async (reason) => {
    await show(
      unpublished({ markdown: '[[製造用語]]' }),
      undefined,
      false,
      `<p><span class="wikilink-${reason}">製造用語</span></p>`,
    );
    await press('公開設定へ');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain(
      '製造用語のリンク先を選んでください',
    );
  },
);

it('改行をそろえる前に公開した版（CRLF）も、確定で送った本文（LF）と同じと分かるように読む', async () => {
  const published = { title: '題', tags: [], emoji: null, aiGenerated: false };
  get.mockResolvedValue({
    ...published,
    visibility: 'internal',
    revision: 2,
    status: 'outdated',
    markdown: '甲\r\n乙',
  });
  expect(await readPublication('n-1')).toEqual({
    visibility: 'internal',
    revision: 2,
    outdated: true,
    content: { ...published, markdown: '甲\n乙' },
  });
});

it.each([
  { createdBy: 'agent', aiGenerated: false, hinted: true },
  { createdBy: 'agent', aiGenerated: true, hinted: false },
  { createdBy: 'human', aiGenerated: false, hinted: false },
  { createdBy: 'human', aiGenerated: true, hinted: false },
] as const)(
  '初回公開では AI 生成の印を見た目に出し、連携で作って印のない下書きだけ、印の要否を尋ねる（%o）',
  async ({ createdBy, aiGenerated, hinted }) => {
    await show(unpublished({ aiGenerated }, createdBy));
    await press('公開設定へ');
    expect(dialog()?.textContent?.includes('連携で作成された下書きです')).toBe(hinted);
    expect(appearance()?.querySelector('[title="AI が半分以上を書いたノート"]') !== null).toBe(
      aiGenerated,
    );
  },
);

it.each([
  { edited: true, publishedRevision: null },
  { edited: true, publishedRevision: 1 },
  { edited: false, publishedRevision: null },
  { edited: false, publishedRevision: 1 },
])(
  '下書きに AI の編集が入っていれば、確定する前に伝え、変更履歴へ案内する（%o）',
  async ({ edited, publishedRevision }) => {
    const { target, ...state } = unpublished();
    if (state.note.id === null) throw new Error('まだ作っていない');
    await show({
      ...state,
      note: { ...state.note, publishedRevision, hasUnpublishedAgentEdits: edited },
      target: { ...target, publishedRevision },
    });
    await press(publishedRevision === null ? '公開設定へ' : '変更を確認');
    expect(dialog()?.textContent?.includes('AI が編集した内容')).toBe(edited);
    expect(dialog()?.querySelector('a[href="/notes/n-1/revisions"]') !== null).toBe(edited);
  },
);

it('タグを付けていなければ、タグの一覧を出さない', async () => {
  await show(unpublished());
  await press('公開設定へ');
  expect(titleInDialog()).toBe('題');
  expect(appearance()?.querySelector('ul[aria-label="タグ"]')).toBeNull();
});

const heading = '当番開始時の確認';
const useHeading = '「当番開始時の確認」をタイトルにする';
const preview =
  '<blockquote><h2>引用</h2></blockquote><h2>当番<strong>開始時</strong>の確認<sup>1</sup><a class="heading-anchor" aria-label="当番開始時の確認"></a></h2><h2>次</h2>';

it('見出しを選ぶと下書きと確認の題がそろい、その題で確定できる', async () => {
  let state = unpublished({ title: '　', markdown: '## 当番**開始時**の確認\n\n## 次' });
  const fired: AutosaveEvent[] = [];
  const fire = (event: AutosaveEvent) => {
    fired.push(event);
    state = transition(state, event).state;
  };
  await show(state, fire, false, preview);
  await press('公開設定へ');
  expect(state.draft.title).toBe('　');
  await choose('公開');
  await press(useHeading);
  expect(state.draft.title).toBe(heading);
  await show(state, fire, false, preview);
  expect(titleInDialog()).toBe(heading);
  await press('全員に公開');
  expect(fired.at(-1)).toMatchObject({
    type: 'publish',
    confirmed: { draft: state.draft, audience: { visibility: 'public' } },
  });
});

it('見出しをタイトルにしたら、すぐ保存して調べ直し、警告を見てから確定できる', async () => {
  let state: AutosaveState = {
    ...unpublished({ title: '', markdown: '## 当番開始時の確認' }),
    secretsFound: { findings: [], complete: false },
  };
  const fired: AutosaveEvent[] = [];
  const fire = (event: AutosaveEvent) => {
    fired.push(event);
    state = transition(state, event).state;
  };
  await show(state, fire, false, preview);
  await press('公開設定へ');
  await press(useHeading);
  await show(state, fire, false, preview);
  expect(titleInDialog()).toBe(heading);
  // 調べ直すまでは、確かめたことにしない
  expect(fired.slice(-2).map(({ type }) => type)).toEqual(['edited', 'saveNow']);
  expect(dialog()?.textContent).not.toContain('最後まで確認できませんでした');
  if (state.note.id === null) throw new Error('まだ作っていない');
  fire({
    type: 'saved',
    current: {
      ...state.note,
      ...state.draft,
      version: 2,
      editing: null,
      lastEditedByType: 'human',
      secrets: { findings: [], complete: false },
    },
  });
  await show(state, fire, false, preview);
  expect(dialog()?.textContent).toContain('最後まで確認できませんでした');
  await press('確認して非公開で確定');
  expect(fired.at(-1)).toMatchObject({ type: 'publish', confirmSecrets: true });
});

it('秘密情報で公開を止められたら、読む前に続けて確定しないよう、警告へフォーカスを移す', async () => {
  // jsdom はポップオーバーを開けず、閉じたまま（display: none）と見て、中へフォーカスを移せない
  const style = document.createElement('style');
  style.textContent = '[popover] { display: block !important; }';
  document.body.append(style);
  let state = unpublished();
  const fire = (event: AutosaveEvent) => {
    state = transition(state, event).state;
  };
  await show(state, fire);
  await press('公開設定へ');
  await press('非公開で確定');
  expect(state.status.kind).toBe('publishing');
  await show(state, fire);
  fire({ type: 'secretsFound', secrets: { findings: [], complete: false } });
  await show(state, fire);
  expect(document.activeElement?.getAttribute('role')).toBe('alert');
  expect(document.activeElement?.textContent).toContain('最後まで確認できませんでした');
});

it('見出しを題にせずに本文だけでも確定できる', async () => {
  const fired: AutosaveEvent[] = [];
  const state = unpublished({ title: '', markdown: '## 当番開始時の確認' });
  await show(state, (event) => fired.push(event), false, preview);
  await press('公開設定へ');
  expect(dialog()?.textContent).toContain(useHeading);
  await press('非公開で確定');
  expect(fired.at(-1)).toMatchObject({ type: 'publish', confirmed: { draft: state.draft } });
});

it('確認中に別の画面で題が付いたら、古い見出しで上書きできない', async () => {
  const fired: AutosaveEvent[] = [];
  const fire = (event: AutosaveEvent) => fired.push(event);
  await show(unpublished({ title: '' }), fire, false, preview);
  await press('公開設定へ');
  expect(dialog()?.textContent).toContain(useHeading);
  await show(unpublished({ title: '別の題' }), fire, false, preview);
  await press(useHeading);
  expect(fired).toEqual([{ type: 'save' }]);
});

it('題だけのときは本文が空と知らせ、そのまま確定できる', async () => {
  const fired: AutosaveEvent[] = [];
  await show(unpublished({ markdown: '　\n' }), (event) => fired.push(event), false, '');
  await press('公開設定へ');
  expect(dialog()?.textContent).toContain('本文は空です。');
  await press('非公開で確定');
  expect(fired.at(-1)).toMatchObject({ type: 'publish' });
});

it('付けた絵文字とタグは、題と一緒に見た目に出す', async () => {
  await show(unpublished({ tags: ['経費', '手順'], emoji: '📝' }));
  await press('公開設定へ');
  expect(appearance()?.textContent).toContain('📝題');
  const tags = appearance()?.querySelectorAll('ul[aria-label="タグ"] li') ?? [];
  expect([...tags].map((tag) => tag.textContent)).toEqual(['経費', '手順']);
});

const person = (handle: string, displayName: string) => ({
  id: handle,
  handle,
  displayName,
  disabled: false,
});
const [hanako, taro] = [person('hanako', '花子'), person('taro', '太郎')];
const dialog = () => document.querySelector('[role=dialog]');
const radio = (name: string) =>
  [...document.querySelectorAll('[role=radio]')].find((r) =>
    r.closest('label')?.textContent?.startsWith(name),
  );
const choose = (name: string) =>
  act(async () => {
    radio(name)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
/** 花子が読めて、太郎が一緒に書いている、まだ公開していないノート */
const shared = () => {
  const state = unpublished();
  const target = {
    ...state.target,
    visibility: 'restricted' as const,
    readers: [hanako],
    coEditors: [taro],
  };
  return { ...state, target };
};

it('公開範囲と読める人は、選んだだけでは何も送らず、キャンセルすると捨てる', async () => {
  const fired: AutosaveEvent[] = [];
  await show(shared(), (event) => fired.push(event));
  await press('公開設定へ');
  expect(dialog()?.textContent).toContain('指定読者と共同編集者（計 2 人）');
  await act(async () =>
    dialog()?.querySelector<HTMLButtonElement>('button[aria-label="花子さんを外す"]')?.click(),
  );
  expect(dialog()?.textContent).toContain('読める人から外れる人: 1 人（花子）');
  await choose('非公開');
  expect(dialog()?.textContent).toContain('共同編集者から外れる人: 1 人（太郎）');
  await press('キャンセル');
  // 確認を開いたときの保存だけ
  expect(fired).toEqual([{ type: 'save' }]);

  await press('公開設定へ');
  expect(radio('指定した人だけ')?.getAttribute('aria-checked')).toBe('true');
  expect(dialog()?.textContent).toContain('花子 @hanako');
  expect(dialog()?.textContent).not.toContain('外れる人');
});

it('確定すると、選んだ公開範囲と読める人を、確かめたいまの公開先と一緒に渡す。通り過ぎても読める人は残る', async () => {
  const fired: AutosaveEvent[] = [];
  const state = shared();
  await show(state, (event) => fired.push(event));
  await press('公開設定へ');
  await choose('非公開');
  await choose('公開');
  await choose('指定した人だけ');
  expect(dialog()?.textContent).toContain('花子 @hanako');
  await choose('非公開');
  await press('非公開で確定');
  expect(fired.at(-1)).toEqual({
    type: 'publish',
    confirmed: {
      draft: state.draft,
      target: state.target,
      audience: { visibility: 'private', readers: [] },
    },
    confirmSecrets: false,
    clearOutdated: false,
  });
});

it('ほかの画面で変わった公開先を確かめ直したら、前の公開先を見て選んだものは使わない。変わった共同編集者も見せる', async () => {
  const state = shared();
  await show(state);
  await press('公開設定へ');
  await choose('非公開');
  const now = { ...state.target, coEditors: [taro, hanako] };
  await show({ ...state, targetChanged: now });
  expect(dialog()?.textContent).toContain('共同編集者: 太郎 → 太郎、花子');
  expect(radio('非公開')?.getAttribute('aria-checked')).toBe('true');
  await press('最新の公開先を確認');
  await show({ ...state, target: now });
  expect(radio('指定した人だけ')?.getAttribute('aria-checked')).toBe('true');
});

it('選んだあとに、読み直しで公開先が新しくなったら、選んだものを取り消したと知らせ、確かめるまで確定させない', async () => {
  const fired: AutosaveEvent[] = [];
  const state = {
    ...shared(),
    target: { ...shared().target, visibility: 'public' as const, readers: [] },
  };
  await show(state, (event) => fired.push(event));
  await press('公開設定へ');
  await choose('非公開');
  // 共同編集者がいるノートでは、タブに戻ると下書きを読み直し、targetChanged を通らずに公開先が変わる
  const now = { ...state, target: { ...state.target, coEditors: [taro, hanako] } };
  await show(now, (event) => fired.push(event));
  expect(dialog()?.querySelector('[role=alert]')?.textContent).toContain('太郎 → 太郎、花子');
  expect(radio('非公開')?.getAttribute('aria-checked')).toBe('true');
  await press('非公開で確定');
  expect(fired).toEqual([{ type: 'save' }]);
  await press('最新の公開先を確認');
  expect(dialog()?.querySelector('[role=alert]:not(:empty)')).toBeNull();
  expect(radio('公開')?.getAttribute('aria-checked')).toBe('true');
  await press('全員に公開');
  expect(fired.at(-1)).toMatchObject({ type: 'publish', confirmed: { target: now.target } });
});

it('まとめて追加の検索を待つ間に、ほかの公開範囲に変えて戻しても、届いた人を足す', async () => {
  const state = unpublished();
  await show(state);
  await press('公開設定へ');
  await choose('指定した人だけ');
  await press('まとめて追加');
  const field = document.querySelector<HTMLTextAreaElement>('textarea[rows]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      '花子',
    );
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  let arrive: (found: unknown) => void = () => {};
  match.mockReturnValue(
    new Promise((resolve) => {
      arrive = resolve;
    }),
  );
  await press('入力した人を追加');
  await choose('非公開');
  await act(async () =>
    arrive({ matches: [{ entry: '花子', kind: 'one', users: [{ ...hanako, affiliation: '' }] }] }),
  );
  await choose('指定した人だけ');
  expect(dialog()?.querySelector('section[aria-label="指定読者"] li')?.textContent).toContain(
    '@hanako',
  );
});

it('宛先が空なら人を追加するか共有せずに確定でき、確定後に共有を案内しない', async () => {
  const state = unpublished();
  const target = { ...state.target, visibility: 'restricted' } as const;
  await show({ ...state, target });
  await press('公開設定へ');
  const dialog = () => document.querySelector('[role=dialog]');
  expect(dialog()?.querySelector('input[aria-label="読める人を追加"]')).not.toBeNull();
  await press('共有せずに確定');
  await show({
    ...state,
    target: { ...target, publishedRevision: 1 },
    lastPublish: { kind: 'published', revision: 1 },
  });
  expect(dialog()?.textContent).toContain('共有せずに確定しました');
  expect(dialog()?.textContent).not.toContain('共有のリンク');
  expect(dialog()?.textContent).toContain('確定したバージョンを読む');
});

it('無効な指定読者を人数に含めず、再び有効になると読めることを知らせる', async () => {
  const state = unpublished();
  const retired = { id: 'u2', handle: 'hanako', displayName: '花子', disabled: true };
  await show({
    ...state,
    target: { ...state.target, visibility: 'restricted', readers: [retired] },
  });
  await press('公開設定へ');
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('共有せずに確定');
  expect(dialog?.textContent).toContain('アカウントが有効に戻ると読めます');
});

it.each([null, 1])(
  '限定公開の確認で共同編集者の名前と役割も分かる（公開中の版 %s）',
  async (publishedRevision) => {
    const state = unpublished();
    const hanako = { id: 'u2', handle: 'hanako', displayName: '花子', disabled: false };
    const taro = { id: 'u3', handle: 'taro', displayName: '太郎', disabled: false };
    const target: AutosaveState['target'] = {
      visibility: 'restricted',
      publishedRevision,
      readers: [hanako],
      coEditors: [taro],
      relationIds: [],
      relationsChanged: false,
    };
    get.mockResolvedValue({ ...state.draft, visibility: 'restricted', revision: 1 });
    await show({
      ...state,
      target,
    });
    await press(publishedRevision === null ? '公開設定へ' : '変更を確認');
    const dialog = document.querySelector('[role=dialog]');
    const people = dialog?.querySelectorAll('[aria-label="公開先の内訳"] li') ?? [];
    expect([...people].map((row) => row.textContent)).toEqual([
      '花子 @hanako指定読者',
      '太郎 @taro共同編集者',
    ]);
    expect(dialog?.textContent).toContain('計 2 人');
  },
);

it('公開済みの「指定した人だけ」の公開先は、共同編集者には、自分が選んだとは書かずに名前で出す', async () => {
  const { target, ...state } = unpublished();
  const published: AutosaveState = {
    ...state,
    target: { ...target, visibility: 'restricted', publishedRevision: 1, readers: [hanako] },
  };
  await show(published, undefined, true);
  expect(document.body.textContent).toContain('指定した人だけ（花子）');
  expect(document.body.textContent).not.toContain('自分が選んだ人');
  await show(published);
  expect(document.body.textContent).toContain('自分が選んだ人');
});

it('非公開のノートを確定できたか分からないとき、公開したようには書かない', async () => {
  const state = unpublished();
  await show({
    ...state,
    // 公開と一緒に非公開へ変えようとしたので、画面が持つ公開先はまだ公開のまま
    target: { ...state.target, visibility: 'public' },
    publishTrouble: {
      kind: 'unknown',
      clearOutdated: false,
      checking: false,
      sent: state.draft,
      audience: { visibility: 'private', readers: [] },
    },
  });
  await press('公開設定へ');
  const alert = document.querySelector('[role=dialog] [role=alert]')?.textContent;
  expect(alert).toContain('確定できたかを確認できませんでした');
  expect(alert).not.toContain('公開');
});

it('非公開で確定したノートの変更を確認するとき、比べる版を公開中とは書かない', async () => {
  const { target, ...state } = unpublished({ markdown: '直した本文' });
  const base = { title: '題', tags: [], emoji: null, aiGenerated: false, visibility: 'private' };
  const check = async (markdown: string) => {
    get.mockResolvedValue({ ...base, revision: 1, markdown });
    await show({ ...state, target: { ...target, publishedRevision: 1 } });
    await press('変更を確認');
    const text = document.querySelector('[role=dialog]')?.textContent;
    await press('キャンセル');
    return text;
  };
  const changed = await check('本文');
  expect(changed).toContain('確定済み（バージョン 1）');
  expect(changed).not.toMatch(/公開中|読者/);
  const same = await check('直した本文');
  expect(same).toContain('確定済みのバージョンと同じです');
  expect(same).not.toMatch(/公開中|読者/);
});

/** 「情報が古い」としたノートを書き直し、確認を開く。渡したイベントを返す */
async function reviewOutdated({ markdown = '直した本文', coEditing = false } = {}) {
  get.mockResolvedValue({
    ...{ title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文' },
    ...{ visibility: 'public', revision: 1, status: 'outdated', successor: { id: 'previous' } },
  });
  const { target, ...state } = unpublished({ markdown });
  const events: AutosaveEvent[] = [];
  await show(
    { ...state, target: { ...target, visibility: 'public', publishedRevision: 1 } },
    (event) => events.push(event),
    coEditing,
  );
  await press('変更を確認');
  return events;
}
const keepSwitch = () => document.querySelector<HTMLElement>('[role=dialog] [role=switch]');

it('「情報が古い」としたノートを公開し直すとき、知らせは残すで始まり、持ち主がオフにしたときだけ消す', async () => {
  const events = await reviewOutdated();
  expect(keepSwitch()?.closest('label')?.textContent).toBe('「情報が古い」の知らせを残す');
  expect(keepSwitch()?.getAttribute('aria-checked')).toBe('true');
  await press('全員に公開');
  expect(events.at(-1)).toMatchObject({ type: 'publish', clearOutdated: false });

  await press('キャンセル');
  await press('変更を確認');
  await act(async () => keepSwitch()?.click());
  await press('キャンセル');
  await press('変更を確認');
  // 確定しなかった選択は残さない
  expect(keepSwitch()?.getAttribute('aria-checked')).toBe('true');
  await act(async () => keepSwitch()?.click());
  await press('全員に公開');
  expect(events.at(-1)).toMatchObject({
    type: 'publish',
    clearOutdated: true,
    expectedSuccessorId: 'previous',
  });
});

it('共同編集者には、知らせが残ることだけを出す。公開中の版と同じで公開できないときは、何も聞かない', async () => {
  await reviewOutdated({ coEditing: true });
  expect(keepSwitch()).toBeNull();
  expect(dialog()?.textContent).toContain(
    '公開しても、知らせは残ります。消せるのは持ち主だけです。',
  );
  await press('キャンセル');
  await reviewOutdated({ markdown: '本文' });
  expect(dialog()?.textContent).not.toContain('情報が古い');
});

it('確定を続けて押しても結果が読めるよう、結果に替わった直後は、同じ位置に出たものに覆いを重ね、外を押しても閉じない', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const state = unpublished();
  await show(state);
  await press('公開設定へ');
  await act(async () => vi.advanceTimersByTime(500));
  await press('非公開で確定');
  await show({
    ...state,
    target: { ...state.target, publishedRevision: 1 },
    lastPublish: { kind: 'published', revision: 1 },
  });
  const covered = () => dialog()?.lastElementChild?.matches('[data-slot=second-press-guard]');
  // 結果は確認より小さくなるので、2 回目はダイアログの外にも当たる
  const pressOutside = () =>
    act(async () => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
        document.body.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true }));
    });
  expect(covered()).toBe(true);
  await pressOutside();
  expect(dialog()?.textContent).toContain('確定しました');
  // 非公開の版はほかの人に見えないので、公開したとは書かない
  expect(dialog()?.textContent).toContain('確定したバージョンを読む');
  expect(document.body.textContent).toContain('バージョン 1 を確定済み');
  expect(document.body.textContent).not.toMatch(/公開した|公開中/);
  await act(async () => vi.advanceTimersByTime(500));
  expect(covered()).toBe(false);
  await pressOutside();
  expect(dialog()).toBeNull();
});

it('共有していない限定公開では確定済みと書き、タグを外しても影響を案内しない', async () => {
  const state = unpublished({ markdown: '直した本文' });
  const target = { ...state.target, visibility: 'restricted' as const, publishedRevision: 1 };
  get.mockResolvedValue({
    ...state.draft,
    visibility: target.visibility,
    tags: ['規程'],
    revision: 1,
    markdown: '本文',
  });
  await show({ ...state, target });
  await press('変更を確認');
  expect(document.body.textContent).toContain('確定済み（バージョン 1）');
  expect(document.body.textContent).not.toMatch(/公開中|公開済み|外したタグ/);
});

it.each([
  ['#判定-1', true],
  ['/notes/abc#%E5%88%A4%E5%AE%9A-1', true],
  ['/notes/abc?revision=1&heading=判定-1', false],
  ['/notes/abc/revisions/1?view=full#判定', false],
])('バージョンのない節へのリンクだけ公開前に知らせる %s', async (href, warn) => {
  await show(
    unpublished({ markdown: `[再検査](${href})` }),
    undefined,
    false,
    `<p><a href="${href}">再検査</a></p><h2><a href="#判定" class="heading-anchor"></a></h2>`,
  );
  await press('公開設定へ');
  expect(document.querySelector('[role=dialog]')?.textContent?.includes('見出しを追加すると')).toBe(
    warn,
  );
});

it('同名のリンク先を調べる間は公開を送らず、結果を知らせてから確定できる', async () => {
  let finish!: (value: PreviewResult) => void;
  const held = new Promise<PreviewResult>((resolve) => {
    finish = resolve;
  });
  const events: AutosaveEvent[] = [];
  const state = unpublished({ markdown: '[[見積参照]]' });
  await show(
    { ...state, target: { ...state.target, visibility: 'public' } },
    (event) => events.push(event),
    false,
    undefined,
    () => held,
  );
  await press('公開設定へ');
  await press('全員に公開');
  expect(events.filter((event) => event.type === 'publish')).toHaveLength(0);
  const html = '<span class="wikilink-ambiguous">見積参照</span>';
  await act(async () => finish({ kind: 'shown', value: { html, converted: html, mentions: [] } }));
  expect(dialog()?.textContent).toContain('見積参照のリンク先を選んでください');
  await press('全員に公開');
  expect(events.filter((event) => event.type === 'publish')).toHaveLength(1);
});

it('公開先だけを選び直したときは本文を変換し直さず、見た目を残す', async () => {
  const state = unpublished();
  const html = '<p>変換済みの本文</p>';
  const render = vi.fn(
    async (): Promise<PreviewResult> => ({
      kind: 'shown',
      value: { html, converted: html, mentions: [] },
    }),
  );
  await show(
    { ...state, target: { ...state.target, visibility: 'public' } },
    undefined,
    false,
    undefined,
    render,
  );
  await press('公開設定へ');
  for (const name of ['非公開', '公開']) {
    await choose(name);
    expect(radio(name)?.getAttribute('aria-checked')).toBe('true');
    expect(appearance()?.textContent).toContain('変換済みの本文');
    expect(render).toHaveBeenCalledTimes(1);
  }
});

it('公開し直すときも本文の確認中と失敗後には送らず、再試行で確定できる', async () => {
  const state = unpublished({ markdown: '変更後' });
  get.mockResolvedValue({ ...state.draft, markdown: '変更前', visibility: 'public', revision: 1 });
  const events: AutosaveEvent[] = [];
  let finish!: (value: PreviewResult) => void;
  const held = new Promise<PreviewResult>((resolve) => {
    finish = resolve;
  });
  const render = vi
    .fn<() => Promise<PreviewResult>>()
    .mockReturnValueOnce(held)
    .mockResolvedValue({
      kind: 'shown',
      value: { html: '変更後', converted: '変更後', mentions: [] },
    });
  await show(
    { ...state, target: { ...state.target, publishedRevision: 1, visibility: 'public' } },
    (event) => events.push(event),
    false,
    undefined,
    render,
  );
  await press('変更を確認');
  const sent = () => events.filter((event) => event.type === 'publish');
  expect(dialog()?.textContent).toContain('本文とリンク先を確認中');
  await press('全員に公開');
  expect(sent()).toHaveLength(0);
  await act(async () => finish({ kind: 'failed', message: '変換失敗', tooComplex: false }));
  expect(dialog()?.textContent).toContain('本文を再確認');
  await press('全員に公開');
  expect(sent()).toHaveLength(0);
  await press('本文を再確認');
  await press('全員に公開');
  expect(sent()).toMatchObject([{ confirmed: { draft: { markdown: '変更後' } } }]);
});

it.each([
  [['規程'], [], true],
  [['規程'], ['規程', '手順'], false],
  [['PDF'], ['pdf'], false],
] as const)(
  '公開中のタグ %j を %j に変えるとき、外す場合だけフォローへの影響を示す',
  async (before, after, warn) => {
    const state = unpublished({ markdown: '変更後', tags: [...after] });
    const target = { ...state.target, visibility: 'public' as const, publishedRevision: 1 };
    get.mockResolvedValue({
      ...state.draft,
      visibility: 'public',
      tags: [...before],
      revision: 1,
      markdown: '旧版',
    });
    await show({ ...state, target });
    await press('変更を確認');
    expect(dialog()?.textContent?.includes('外したタグ')).toBe(warn);
    expect(dialog()?.textContent?.includes('別のノート')).toBe(warn);
  },
);

it.each([
  ['restricted', true],
  ['private', false],
] as const)(
  'タグを外す影響を案内するのは共有できる公開範囲だけ（%s）',
  async (visibility, warn) => {
    const state = unpublished({ markdown: '改訂' });
    const target = {
      ...(visibility === 'restricted' ? shared().target : state.target),
      visibility,
      publishedRevision: 1,
    };
    get.mockResolvedValue({
      ...state.draft,
      visibility,
      tags: ['規程'],
      revision: 1,
      markdown: '旧版',
    });
    await show({ ...state, target });
    await press('変更を確認');
    expect(dialog()?.textContent?.includes('外したタグ')).toBe(warn);
  },
);

it('公開を断られたら新しい案内を読み直し、確認し直すまで知らせを消さない', async () => {
  const source = unpublished({ markdown: '直した本文' });
  const state = {
    ...source,
    target: { ...source.target, visibility: 'public' as const, publishedRevision: 1 },
  };
  const sent: AutosaveEvent[] = [];
  const fire = (e: AutosaveEvent) => sent.push(e);
  const linked = (id: string) => ({
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '本文',
    visibility: 'public',
    revision: 1,
    status: 'outdated',
    successor: { id, title: id },
  });
  get.mockResolvedValue(linked('before'));
  await show(state, fire);
  await press('変更を確認');
  await act(async () => keepSwitch()?.click());
  await press('全員に公開');
  expect(sent.at(-1)).toMatchObject({ type: 'publish', expectedSuccessorId: 'before' });
  get.mockResolvedValue(linked('after'));
  await show(
    { ...state, publishTrouble: { kind: 'failed', message: 'リンク先が変わりました' } },
    fire,
  );
  expect(keepSwitch()?.getAttribute('aria-checked')).toBe('true');
  expect(sent.filter((e) => e.type === 'publish')).toHaveLength(1);
  await act(async () => keepSwitch()?.click());
  await press('全員に公開');
  expect(sent.at(-1)).toMatchObject({ type: 'publish', expectedSuccessorId: 'after' });
});

/** 下書きに付いた関係。note を渡さなければ、読めなくなった相手 */
const related = (over: object = {}) => ({
  id: 'r1',
  kind: 'exception_to',
  condition: '共有ブランチに push 済みのとき',
  note: { id: 'n-2', title: '直前のコミットを取り消す' },
  source: { heading: null, evidence: '根拠', found: true },
  target: { heading: null, evidence: '根拠', found: true, revision: 1 },
  ...over,
});
/** 公開中の版 1 と、関係だけが違うノート */
const relationOnly = (relationIds: string[]) => {
  const state = unpublished();
  const changed = { publishedRevision: 1, relationIds, relationsChanged: true };
  get.mockResolvedValue({ ...state.draft, visibility: 'private', revision: 1 });
  return {
    ...state,
    note: { ...state.note, ...changed } as AutosaveState['note'],
    target: { ...state.target, ...changed },
  };
};
const confirmable = () =>
  dialog()?.querySelector('button[data-agent-confirm]')?.getAttribute('aria-disabled') !== 'true';

it('関係だけを変えたノートは、確認に関係を出し、読めてから、見せた関係と一緒に確定する', async () => {
  getDraftRelations.mockRejectedValueOnce(new Error('通信が切れた'));
  const fired: AutosaveEvent[] = [];
  const state = relationOnly(['r1', 'r2']);
  await show(state, (event) => fired.push(event));
  await press('変更を確認');
  expect(dialog()?.textContent).toContain('ほかのノートとの関係を確認できませんでした。');
  expect(confirmable()).toBe(false);

  const hidden = related({
    id: 'r2',
    kind: 'supplements',
    condition: null,
    note: null,
    target: null,
  });
  getDraftRelations.mockResolvedValue({ relations: [related(), hidden] });
  await press('関係を再確認');
  const rows = dialog()?.querySelectorAll('[aria-label="ほかのノートとの関係"] li') ?? [];
  expect([...rows].map((row) => row.textContent)).toEqual([
    '「直前のコミットを取り消す」の例外：共有ブランチに push 済みのとき',
    '閲覧できなくなったノートの補足根拠の文を確認できないため、公開しても読者には表示されません',
  ]);
  // 中身のない「バージョン 1 との違い」の見出しも、「変更はありません」も出さない
  expect(dialog()?.textContent).not.toContain('との違い');
  expect(dialog()?.textContent).not.toContain('確定する変更はありません');
  await press('非公開のまま確定');
  expect(fired.at(-1)).toMatchObject({
    type: 'publish',
    confirmed: { target: { relationIds: ['r1', 'r2'] } },
  });
});

it('関係をすべて外したら「なし」と出して確定できる。関係がなければ読まず、欄も出さない', async () => {
  getDraftRelations.mockReset().mockResolvedValue({ relations: [] });
  await show(relationOnly([]));
  await press('変更を確認');
  expect(dialog()?.querySelector('[aria-label="ほかのノートとの関係"]')?.textContent).toContain(
    'なし',
  );
  expect(confirmable()).toBe(true);
  await press('キャンセル');

  getDraftRelations.mockClear();
  await show(unpublished());
  await press('公開設定へ');
  expect(dialog()?.textContent).not.toContain('ほかのノートとの関係');
  expect(getDraftRelations).not.toHaveBeenCalled();
});

it('確定したときに関係が変わっていたら、それを知らせて確かめ直させる', async () => {
  getDraftRelations.mockResolvedValue({ relations: [related()] });
  const state = unpublished();
  await show({
    ...state,
    targetChanged: { ...state.target, relationIds: ['r1'], relationsChanged: true },
  });
  await press('公開設定へ');
  expect(dialog()?.querySelector('[role=alert]')?.textContent).toContain(
    'ほかのノートとの関係が変更されました',
  );
  expect(confirmable()).toBe(false);
});

it('担当にした人が読める人にいなければ、公開の前に名前を出し、その場で読める人に足して公開できる（#531）', async () => {
  const kenta = { id: 'u-kenta', handle: 'kenta', displayName: '鈴木 健太', disabled: false };
  const events: AutosaveEvent[] = [];
  const state = unpublished({ markdown: '- [ ] @kenta 手順書を直す' });
  await show(
    { ...state, target: { ...shared().target, publishedRevision: null } },
    (event) => events.push(event),
    false,
    undefined,
    async () => ({
      kind: 'shown',
      value: { html: '宿題', converted: '宿題', mentions: [kenta] },
    }),
  );
  await press('公開設定へ');
  const note = () => document.querySelector('[role=dialog] [role=note]')?.textContent;
  expect(note()).toContain('本文で呼んだ次の 1 人はこのノートを読めず');
  expect(note()).toContain('鈴木 健太 @kenta');
  await press('読める人に追加');
  expect(note()).toBeUndefined();
  await press('指定した人だけに公開');
  const sent = events.find((event) => event.type === 'publish');
  expect(sent?.confirmed.audience.readers).toContainEqual(kenta);
});

const PHOTO = '/files/01a6b7c2-3456-4789-8abc-0123456789ab';

it('説明がファイル名のままの画像があれば、説明を書けることを公開の確認の最後に添え、押すと最初の画像の説明へ戻る。書かなくても公開できる', async () => {
  const described = vi.fn(() => null);
  await show(
    unpublished({
      visibility: 'public',
      markdown: `![](${PHOTO}/c.png)\n\n![image](${PHOTO}/image.png)\n\n![image](${PHOTO}/image.png)`,
    } as Partial<Draft>),
    undefined,
    false,
    undefined,
    undefined,
    described,
  );
  await press('公開設定へ');
  const dialog = () => document.querySelector('[role=dialog]');
  const review = dialog()?.querySelector('section[aria-label]');
  expect(review?.lastElementChild?.textContent).toBe(
    '画像に説明を付けられます（任意）。付けなくても、このまま公開できます。説明を書く',
  );
  const confirm = [...(dialog()?.querySelectorAll('button') ?? [])].at(-1);
  expect([confirm?.textContent, confirm?.disabled]).toEqual(['全員に公開', false]);
  await press('説明を書く');
  expect(dialog()).toBeNull();
  expect(described).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ from: 58, description: 'image' }),
  );
});

it('非公開にするか、画像に説明があれば、説明の知らせは出さない', async () => {
  await show(unpublished({ markdown: `![image](${PHOTO}/image.png)` }));
  await press('公開設定へ');
  expect(document.body.textContent).not.toContain('画像に説明を付けられます');
});
