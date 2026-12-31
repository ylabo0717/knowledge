import { CompletionContext, startCompletion } from '@codemirror/autocomplete';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { ownTemplateSource, retrySelection } from './own-templates';
import { stateOf } from './testing/marked-state';
import { apiWith, delayedDraft, pick } from './testing/pick-template';

const selected = { id: 't-1', title: '記号見本', version: 0, tags: ['研修', 'ひな形'] };
const clean = { complete: true, findings: [] };
const replies = [
  { name: '同じ下書き', change: {} },
  { name: '本文だけ変更', change: { version: 1 } },
  { name: '別の原稿', change: { id: 't-2' } },
  { name: '改題', change: { title: '別件' } },
  { name: 'タグを外す', change: { tags: ['研修'] } },
  { name: 'タグを追加', change: { tags: ['研修', 'ひな形', '訪問'] } },
  { name: '題を消す', change: { title: '' } },
  { name: '改題と解除', change: { title: '新題', version: 2, tags: [] } },
  { name: '検査中断', change: { title: '非表示', secrets: { complete: false, findings: [] } } },
  { name: '警告あり', change: { title: '非表示', secrets: { complete: true, findings: [{}] } } },
  { name: 'タグを置換', change: { tags: ['連絡', 'ひな形'] } },
];
const examples = [
  '    [[訪問記号]] __init__',
  '\t見本  ',
  '説明  \n続き',
  '  見出し\n\n本文  ',
  '',
  '🐙'.repeat(80),
  '🐙'.repeat(80) + '外',
  'a' + '👍🏽'.repeat(41),
  'あ'.repeat(79) + 'か\u3099外',
];
const histories = replies.flatMap((reply) =>
  examples.flatMap((body, index) =>
    ['', ' \t\r\n\r\n'].map((padding) => ({ reply, body, index, padding })),
  ),
);
oracleProperty({
  id: 'template-selection',
  owns: [
    'lib/own-templates.ts#ownTemplateSource',
    'lib/own-templates.ts#insertTemplate',
    'lib/own-templates.ts#currentTemplate',
    'lib/own-templates.ts#templateOpening',
    'lib/own-templates.ts#insertTemplateSpec',
  ],
  law: {
    statement:
      '選んだ下書きが同じなら、本文が空なら入力を残し編集先を示す。本文があれば字下げと行末の空白を保つ。変更時は入力を残し、同じ原稿で安全を確認できた場合だけ今の題と書き出しを表示する。ひな形のままなら選び直し、外れたら理由が分かる。',
    authority: 'GitHub #449、#350 P07・P08・P12、web-notes-own-template の下書きの挿入',
    limits:
      '本人が行頭の候補を選ぶ。版・題・タグ・原稿と秘密情報の検査結果、書き出しの80文字の前後を含む。公開と通知の配信は含めない。',
  },
  histories,
  label: ({ reply, index, padding }) => `${reply.name}・${index}${padding ? '・空行あり' : ''}`,
  model: ({ reply, body, index }) => {
    const keep = { 読込: [[{ id: selected.id }]], 本文: '/記号' };
    if (reply.name === '同じ下書き') {
      return body === ''
        ? { ...keep, 選択結果: [['本文なし', selected.id]] }
        : { ...keep, 本文: body, 選択結果: [null] };
    }
    if (reply.name === '別の原稿') return { ...keep, 選択結果: ['読めない'] };
    const hidden = reply.name === '警告あり' || reply.name === '検査中断';
    const removed = reply.name === 'タグを外す' || reply.name === '改題と解除';
    const current = reply.change.title || (reply.name === '題を消す' ? '無題' : selected.title);
    const opening = [
      '[[訪問記号]] __init__',
      '見本',
      '説明 続き',
      '見出し 本文',
      '',
      '🐙'.repeat(80),
      '🐙'.repeat(80) + '…',
      'a' + '👍🏽'.repeat(41),
      'あ'.repeat(79) + 'か\u3099…',
    ][index];
    const detail = hidden
      ? '秘密情報が含まれている可能性があるため、タイトルと本文を表示していません。'
      : `現在のタイトルは「${current}」です。${opening ? `本文の冒頭は「${opening}」です。` : '本文は空です。'}`;
    const next = removed
      ? 'タグ「ひな形」が外れたため、候補に出ません。'
      : '候補を開き直して選び直してください。';
    return {
      ...keep,
      選択結果: [
        [`「ひな形：記号見本」が変わったため、挿入しませんでした。${detail}${next}`, selected.id],
      ],
    };
  },
  driver: async ({ reply, body, padding }, observe) => {
    let value: unknown;
    try {
      const markdown = padding + body.replaceAll('\n', '\r\n') + (padding ? '\r\n \t' : '');
      const { editor, report, getDraft } = await pick(
        '/記号«»',
        [selected],
        Promise.resolve({ ...selected, secrets: clean, ...reply.change, markdown }),
      );
      value = {
        読込: getDraft.mock.calls,
        本文: editor.state.doc.toString(),
        選択結果: report.mock.calls.map(([message, edit]) => {
          if (message?.includes('本文がありません')) return ['本文なし', edit];
          if (message?.includes('読み込めませんでした') && !edit) return '読めない';
          return edit ? [message, edit] : message;
        }),
      };
    } catch (error) {
      value = { 例外: String(error) };
    }
    observe('選択後', value);
  },
  check: (_, trace, expected) => differs('選択後', '原稿の保護', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '記法の見本がリンクになる',
      history: { enumerated: '同じ下書き・0' },
      law: '原稿の保護',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), 本文: '[[訪問記号]] __init__' },
        })),
    },
    {
      name: '選んだ版より新しい本文を入れる',
      history: { enumerated: '本文だけ変更・1' },
      law: '原稿の保護',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), 本文: '別件', 選択結果: [null] },
        })),
    },
  ],
});

const prices = [
  {
    name: '未公開',
    visibility: 'public',
    publishedRevision: null,
    hasUnpublishedChanges: true,
    amount: 50,
    source: '下書きを挿入',
  },
  {
    name: '公開中',
    visibility: 'public',
    publishedRevision: 1,
    hasUnpublishedChanges: false,
    amount: 60,
    source: '下書きを挿入',
  },
  {
    name: '公開後の変更',
    visibility: 'public',
    publishedRevision: 1,
    hasUnpublishedChanges: true,
    amount: 35,
    source: '下書きを挿入（未公開の変更あり）',
  },
  {
    name: '非公開で確定後の変更',
    visibility: 'private',
    publishedRevision: 1,
    hasUnpublishedChanges: true,
    amount: 25,
    source: '下書きを挿入（確定していない変更あり）',
  },
  {
    name: '限定公開で変更',
    visibility: 'restricted',
    publishedRevision: 1,
    hasUnpublishedChanges: true,
    amount: 45,
    source: '下書きを挿入（変更あり）',
  },
] as const;
oracleProperty({
  id: 'template-preview',
  owns: ['lib/own-templates.ts#ownTemplateSource'],
  law: {
    statement:
      '同名のひな形から案件を選ぶ前に、下書きの金額と公開範囲に応じた変更の案内を示す。選んだ下書きだけを入れ、版が変わったら入力を残す。',
    authority:
      'GitHub #350 P09・P10 と GET /me/notes の opening、visibility、publishedRevision、hasUnpublishedChanges',
    limits:
      '公開時は60万円。書き出しに金額が含まれる下書き2件を並べる。画面幅や読み上げ名は実機で確かめる。',
  },
  histories: prices.flatMap((price) =>
    [0, 1].flatMap((index) => [false, true].map((stale) => ({ price, index, stale }))),
  ),
  label: ({ price, index, stale }) => [price.name, index, stale ? '変更' : '同版'].join('・'),
  model: ({ price, stale }) => ({
    候補の種類: 'template',
    案内: `${price.source} · A社 · 2026/12/01 9:00 JST 更新\n見積は${price.amount}万円`,
    読込: [[{ id: 'a' }]],
    本文: stale ? '/商談' : `見積は${price.amount}万円`,
    再選択: stale,
  }),
  driver: async ({ price, index, stale }, observe) => {
    let value: unknown;
    try {
      const chosen = {
        id: 'a',
        title: '商談定例',
        tags: ['A社', 'ひな形'],
        version: 3,
        visibility: price.visibility,
        publishedRevision: price.publishedRevision,
        hasUnpublishedChanges: price.hasUnpublishedChanges,
        opening: `見積は${price.amount}万円`,
      };
      const other = {
        id: 'b',
        title: '商談定例',
        tags: ['ひな形', 'B社'],
        opening: '見積は80万円',
      };
      const { option, getDraft, editor, report } = await pick(
        '/商談«»',
        index === 0 ? [chosen, other] : [other, chosen],
        Promise.resolve({
          ...chosen,
          secrets: clean,
          version: stale ? 4 : 3,
          markdown: stale ? '見積は20万円' : chosen.opening,
        }),
        index,
      );
      value = {
        候補の種類: option.type,
        案内: option.detail,
        読込: getDraft.mock.calls,
        本文: editor.state.doc.toString(),
        再選択: report.mock.calls.some(([message]) => message?.includes('選び直してください')),
      };
    } catch (error) {
      value = { 例外: String(error) };
    }
    observe('候補と挿入', value);
  },
  check: (_, trace, expected) =>
    differs('候補と挿入', '案件と下書き', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '公開中の金額を案内する',
      history: { enumerated: '公開後の変更・1・同版' },
      law: '案件と下書き',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            案内: '下書きを挿入 · A社 · 2026/12/01 9:00 JST 更新\n見積は60万円',
          },
        })),
    },
  ],
});

const retry = '自分のひな形を読み込めませんでした。再試行';
const recent = Array.from({ length: 100 }, (_, i) => ({ id: String(i), title: `見積${i}` }));
const titles = recent.map(({ title }) => `ひな形：${title}`);
const first = [
  { id: 'a', title: '見積書' },
  { id: 'self', title: '自分の見積' },
];
const second = [
  { id: 'b', title: '離島見積' },
  { id: 'c', title: '議事録' },
];
const searches = [
  { name: '絞り込みなし', query: '', pages: [first], requests: 1, labels: ['ひな形：見積書'] },
  {
    name: '英語で追加',
    query: 'ＴＥＭＰＬＡＴＥ',
    pages: [first],
    requests: 1,
    labels: ['ひな形：見積書', '自分のひな形を作成'],
  },
  {
    name: '末尾で追加',
    query: 'ひな形',
    pages: [first, second],
    requests: 2,
    labels: ['ひな形：見積書', 'ひな形：離島見積', 'ひな形：議事録', '自分のひな形を作成'],
  },
  {
    name: '追加',
    query: 'ひな形',
    pages: [first],
    requests: 1,
    labels: ['ひな形：見積書', '自分のひな形を作成'],
  },
  {
    name: '上限でも追加',
    query: 'ひな形',
    pages: [recent, second],
    requests: 1,
    labels: [...titles, '自分のひな形を作成'],
  },
  { name: '未登録', query: '', pages: [[]], requests: 1, labels: ['自分のひな形を作成'] },
  { name: '該当なし', query: '見積', pages: [[]], requests: 1, labels: null },
  { name: '通常の行', query: 'etc', pages: [null], requests: 1, labels: [retry] },
  { name: '途中まで該当なし', query: 'etc', pages: [first, null], requests: 2, labels: [retry] },
  { name: '一覧で失敗', query: '', pages: [null], requests: 1, labels: [retry] },
  { name: '別名で失敗', query: 'ひながた', pages: [null], requests: 1, labels: [retry] },
  { name: '英語で失敗', query: 'template', pages: [null], requests: 1, labels: [retry] },
  { name: '先頭で失敗', query: 'ひな形', pages: [null], requests: 1, labels: [retry] },
  {
    name: '途中で失敗',
    query: '見積',
    pages: [first, null],
    requests: 2,
    labels: ['ひな形：見積書', retry],
  },
  {
    name: '部分一致',
    query: '見積',
    pages: [first, second],
    requests: 2,
    labels: ['ひな形：見積書', 'ひな形：離島見積'],
  },
  {
    name: '絞り込み前',
    query: '',
    pages: [first, second],
    requests: 1,
    labels: ['ひな形：見積書'],
  },
  { name: '上限', query: '見積', pages: [recent, second], requests: 1, labels: titles },
  {
    name: '途中で上限',
    query: '見積',
    pages: [first, recent],
    requests: 2,
    labels: ['ひな形：見積書', ...titles.slice(0, 99)],
  },
];
oracleProperty({
  id: 'template-pages',
  owns: ['lib/own-templates.ts#ownTemplateSource', 'lib/own-templates.ts#retrySelection'],
  law: {
    statement:
      '入力は送らずに編集中の原稿を除いたひな形を最大100件まで探す。未登録か「ひな形」で探したら最後に作成、失敗なら読めた候補に再試行を加える。再び失敗しても再試行は自動で選ばず、入力変更後は古い通信を中止する。',
    authority:
      'GitHub #350 P11・P13・P19 と GET /me/notes の nextCursor、既存の候補上限と編集中の原稿の除外',
    limits:
      '初回は2ページまで。各応答直前の入力変更と、再試行の先頭で再び失敗する順番を調べる。復旧と標準候補の併存はブラウザーで確かめる。',
  },
  histories: searches.flatMap((search) =>
    Array.from({ length: search.requests + 1 }, (_, cancel) => ({ search, cancel })),
  ),
  label: ({ search, cancel }) => [search.name, cancel].join('・'),
  model: ({ search, cancel }) => ({
    候補: cancel ? null : search.labels,
    開いた時の選択変更: !cancel && search.labels?.[0] === retry ? -1 : null,
    手で選んだ時の選択変更: null,
    再試行後:
      !cancel && search.labels?.includes(retry)
        ? { 候補: [retry], 選択変更: -1, 送信: [{ tag: 'ひな形', limit: 100, cursor: undefined }] }
        : null,
    送信: [
      { tag: 'ひな形', limit: 100, cursor: undefined },
      { tag: 'ひな形', limit: 100, cursor: '次' },
    ].slice(0, cancel || search.requests),
    中止: Boolean(cancel),
  }),
  driver: async ({ search, cancel }, observe) => {
    const { api, list } = apiWith([]);
    const state = stateOf(`/${search.query}«»`);
    const context = new CompletionContext(state, state.selection.main.head, false);
    let inputChanged = () => {};
    context.addEventListener = (_, abort, options) => {
      if (options?.onDocChange) inputChanged = abort;
    };
    const sent: unknown[] = [];
    let signal: AbortSignal | undefined;
    list.mockImplementation(async (...args: unknown[]) => {
      const [input, options] = args;
      signal = (options as { signal?: AbortSignal })?.signal;
      sent.push(input);
      const rows = search.pages[sent.length - 1];
      if (sent.length === cancel) inputChanged();
      if (!rows) throw new Error('取得失敗');
      const page = await apiWith(rows).list();
      return { ...page, nextCursor: sent.length < search.pages.length ? '次' : null };
    });
    const source = ownTemplateSource(api, {
      editingId: () => 'self',
      report: () => {},
      words: jaNoteWords,
      t: wordsIn('BodyEditor'),
    });
    let value: unknown;
    try {
      const result = await source(context);
      const previous = result?.options ?? [];
      const last = previous.at(-1);
      const automatic = retrySelection(previous[0] ?? null, []);
      const manual = retrySelection(last ?? null, previous);
      let again = null;
      if (last?.label === retry && last.type === 'template' && last.apply === startCompletion) {
        // 画面で矢印キーと Enter を押すと、同じ入力から補完を明示的に開き直す。
        const requests: unknown[] = [];
        list.mockImplementation(async (...args: unknown[]) => {
          requests.push(args[0]);
          throw new Error('再試行も失敗');
        });
        const next = await source(new CompletionContext(state, state.selection.main.head, true));
        again = {
          候補: next?.options.map((option) => option.label),
          選択変更: retrySelection(next?.options[0] ?? null, previous)?.effects.value ?? null,
          送信: requests,
        };
      }
      value = {
        候補: result === null ? null : result.options.map((option) => option.label),
        開いた時の選択変更: automatic?.effects.value ?? null,
        手で選んだ時の選択変更: manual?.effects.value ?? null,
        再試行後: again,
        送信: sent,
        中止: signal?.aborted,
      };
    } catch (error) {
      value = { 例外: String(error) };
    }
    observe('一覧', value);
  },
  check: (_, trace, expected) => differs('一覧', '表示と送信', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '再失敗で同じ文言の再試行が選ばれたままになる',
      history: { enumerated: '通常の行・0' },
      law: '表示と送信',
      corrupt: (trace) =>
        trace.map((o) => {
          const value = o.value as { 再試行後: object };
          return { ...o, value: { ...value, 再試行後: { ...value.再試行後, 選択変更: null } } };
        }),
    },
    {
      name: '途中の失敗を隠す',
      history: { enumerated: '途中で失敗・0' },
      law: '表示と送信',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 候補: ['ひな形：見積書'] } })),
    },
  ],
});

oracleProperty({
  id: 'template-create',
  owns: ['lib/own-templates.ts#createTemplate'],
  law: {
    statement:
      'ひな形を作るときは、打った命令だけを取り除き、以前の警告を消し、前の選択の応答を無視してひな形のタグを付けて新規画面を別のタブで開く。',
    authority: 'GitHub #350 P13',
    limits: '未登録・登録済み・読み込み中の3通り。実際のタブとタグの表示はブラウザーで確認。',
  },
  histories: [0, 1, '読み込み中'],
  label: (count) => String(count),
  model: () => ({
    本文: '前\n',
    通知: [[null]],
    候補: 'タグ「ひな形」を付けた新しいノートを開く',
    行き先: [['/notes/new?tag=ひな形', '_blank', 'noopener']],
  }),
  driver: async (count, observe) => {
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    try {
      const pending = delayedDraft();
      const { editor, report, option, choose } = await pick(
        '前\n/ひな形«»',
        count ? [selected] : [],
        pending.promise,
        count === 1 ? 1 : 0,
      );
      const create = count === '読み込み中' ? await choose(1) : option;
      if (count === '読み込み中') await pending.send(null);
      observe('作成', {
        本文: editor.state.doc.toString(),
        通知: report.mock.calls,
        候補: create.detail,
        行き先: open.mock.calls.map(([path, ...rest]) => [decodeURIComponent(path), ...rest]),
      });
    } catch (error) {
      observe('作成', String(error));
    } finally {
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => differs('作成', '登録の入口', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選んでも新しいノートが開かない',
      history: { enumerated: '1' },
      law: '登録の入口',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 行き先: [] } })),
    },
  ],
});

const choices = [
  { ...selected, markdown: '先の文' },
  { ...selected, id: 't-2', markdown: '後の文' },
];
const actions = ['同じ入力', '打ち直し', '中止'] as const;

// 最初に選ぶ候補を A に固定し、同じ題から選ぶ回数ごとに応答の順序を全て並べる。
const sequences = [
  { picks: ['A'], orders: ['1'] },
  { picks: ['AA', 'AB'], orders: ['12', '21'] },
  { picks: ['AAA', 'AAB', 'ABA', 'ABB'], orders: ['123', '132', '213', '231', '312', '321'] },
];
const selections = sequences.flatMap(({ picks: paths, orders }) =>
  paths.flatMap((picks) =>
    orders.flatMap((order) =>
      actions.flatMap((action) =>
        Array.from({ length: 2 ** picks.length }, (_, bits) => ({
          picks,
          order,
          action,
          failed: Array.from(picks, (_, i) => Boolean(bits & (1 << i))),
        })),
      ),
    ),
  ),
);

const readFailed = 'ひな形を読み込めませんでした。もう一度選んでください。';
const bodyChanged =
  'ひな形を挿入する前に本文が変わったため、挿入しませんでした。もう一度選んでください。';
const early = { 本文: '先の文', 案内: [[null]] };
const rejectedAfterInsert = { 本文: '先の文', 案内: [[null], [bodyChanged]] };
oracleProperty({
  id: 'template-reselection',
  owns: ['lib/own-templates.ts#insertTemplate'],
  law: {
    statement:
      '読み込み中に同じ位置で選び直したら、最後の選択だけが本文と案内を変える。同じ文字を打ち直しただけでも、入力を消して中止しても挿入しない。',
    authority: 'GitHub #461 と、ひな形の挿入前に本文が変われば挿入しないという画面の案内',
    limits:
      '同じ題の2件から1〜3回選んだ後、成功と失敗、全応答順を調べる。打ち直しは最初の選択直後、中止は最後の選択直後。自動保存は実画面で確かめる。',
  },
  histories: selections,
  label: ({ action, picks, failed, order }) =>
    [action, picks, failed.map((f) => (f ? '失敗' : '成功')).join('・'), order].join('・'),
  model: ({ action, picks, failed, order }) => {
    const command = action === '中止' ? '' : '/記号';
    const before = { 本文: command, 案内: [] };
    const cancelled = action === '中止' || (picks.length === 1 && action === '打ち直し');
    const result = failed.at(-1)
      ? { 本文: command, 案内: [[readFailed]] }
      : cancelled
        ? {
            本文: command,
            案内: [[bodyChanged]],
          }
        : { 本文: picks.endsWith('A') ? '先の文' : '後の文', 案内: [[null]] };
    const arrival = order.indexOf(String(picks.length));
    return Array.from(order, (_, i) => (i < arrival ? before : result));
  },
  driver: async ({ action, picks, failed, order }, observe) => {
    try {
      const first = delayedDraft();
      const requests = [first];
      const { editor, report, choose, getDraft } = await pick('/記号«»', choices, first.promise);
      if (action === '打ち直し') {
        editor.dispatch({ changes: { from: 0, to: 3 } });
        editor.dispatch({ changes: { from: 0, insert: '/記号' }, selection: { anchor: 3 } });
      }
      for (const choice of picks.slice(1)) {
        const request = delayedDraft();
        requests.push(request);
        getDraft.mockReturnValueOnce(request.promise);
        await choose(choice === 'A' ? 0 : 1);
      }
      if (action === '中止') editor.dispatch({ changes: { from: 0, to: 3 } });
      const steps = [];
      for (const position of order) {
        const i = Number(position) - 1;
        const request = requests[i];
        const item = choices.find((choice) => choice.id === getDraft.mock.calls[i]?.[0].id);
        if (!request || !item) throw new Error('読み込んだひな形が見つからない');
        await request.send(failed[i] ? null : item);
        steps.push({ 本文: editor.state.doc.toString(), 案内: [...report.mock.calls] });
      }
      observe('応答', steps);
    } catch (error) {
      observe('応答', String(error));
    }
  },
  check: (_, trace, expected) => differs('応答', '最後の選択', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '最初に届いたひな形を挿入する',
      history: { enumerated: '同じ入力・AB・成功・成功・12' },
      law: '最後の選択',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [early, rejectedAfterInsert] })),
    },
    {
      name: '先に選んだ同じ原稿の応答で早く挿入してしまう',
      history: { enumerated: '同じ入力・ABA・成功・失敗・成功・123' },
      law: '最後の選択',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [early, early, rejectedAfterInsert] })),
    },
    {
      name: '中止後に消えた位置へ挿入しようとして通信失敗と知らせる',
      history: { enumerated: '中止・AA・失敗・成功・21' },
      law: '最後の選択',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: Array(2).fill({ 本文: '', 案内: [[readFailed]] }) })),
    },
  ],
});
