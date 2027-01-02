import type { Page } from '@playwright/test';
import { PgBoss } from 'pg-boss';
import { expect, unique } from './people.ts';

/** 切れ目のない長い語。折り返しを忘れた欄が、画面の幅を超える */
const UNBROKEN = 'supercalifragilisticexpialidocious_identifier_that_never_ends_404';
const LONG_TITLE = `とても長いタイトルが一覧や表の中でどう折り返すかを確かめるノート ${UNBROKEN}`;
const LONG_URL = `https://example.com/${'OutputABC/'.repeat(28)}`;
/** 製品の名前のような空白と大文字、URL の区切りやエンコードと紛れる記号も含める */
const LONG_TAG = 'GitHub Copilot と C++/C# の長い名前のタグ 100%?&';

/** 1 つの一覧に収まらず、続きのページができる件数 */
const MANY = 21;

/** 長い URL と多くの行でも、本文だけを送って閉じるボタンを押せるか確かめる */
export const awkwardAnnouncement = {
  id: crypto.randomUUID(),
  message: LONG_URL + '\n停止します。'.repeat(24),
};

/** 横に送る表。先頭の列は、項目名がそろって細いので、左に固定される */
const TABLE = `| 項目 | ${UNBROKEN} | 説明 |
| --- | --- | --- |
| 値 | \`${UNBROKEN}\` | ${'長い説明。'.repeat(20)} |`;

/** 「# Comments」は、画面の欄の id と見出しのアンカーが重なると見つかる */
const BODY = `${LONG_URL}

## ${UNBROKEN} の使い方

${TABLE}

\`\`\`ts
const value = '${UNBROKEN}${UNBROKEN}';
\`\`\`

- [ ] ${UNBROKEN} のタスク
- [ ] 2 つめのタスク

## まとめ

https://www.youtube.com/watch?v=aaaaaaaaaaa

<iframe src="https://contoso.sharepoint.com/_layouts/15/embed.aspx?UniqueId=00000000-0000-4000-8000-000000000000" title="${UNBROKEN}.mp4"></iframe>

### Comments

### Backlinks

### Draft links

> 引用した ${LONG_URL}
`;

/** 2 ページの PDF。両方に同じ語を置き、場所の表（xref）を省いた小さいもの（読む側が組み立て直す） */
export const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 480 270]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R/Resources 6 0 R>>endobj
4 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R/Resources 6 0 R>>endobj
5 0 obj<</Length 37>>stream
BT /F1 16 Tf 12 200 Td (Paper) Tj ET
endstream
endobj
6 0 obj<</Font<</F1 7 0 R>>>>endobj
7 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

type Sent = Pick<Parameters<Page['request']['fetch']>[1] & {}, 'data' | 'multipart' | 'headers'>;

/** 画面の API を、その人のセッションで呼ぶ */
export async function call<T>(page: Page, method: string, path: string, sent: Sent = {}) {
  const response = await page.request.fetch(`/api/v1${path}`, { method, ...sent });
  if (!response.ok())
    throw new Error(`${method} ${path} ${response.status()}: ${await response.text()}`);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

export const upload = (page: Page, name: string, mimeType: string, content: string) =>
  call<{ id: string; url: string }>(page, 'POST', '/attachments', {
    // ブラウザーが、同じサイトの画面からの送信に付けるもの
    headers: { 'Sec-Fetch-Site': 'same-origin' },
    multipart: { file: { name, mimeType, buffer: Buffer.from(content) } },
  });

/** HTML のファイルを添付する */
export const attachHtml = (page: Page, name: string) =>
  upload(page, name, 'text/html', '<!doctype html><p>報告</p>');

interface Draft {
  id: string;
  version: number;
  visibility: 'public' | 'restricted' | 'private';
  publishedRevision: number | null;
}

export const draft = (
  page: Page,
  note: { title: string; markdown: string; tags?: string[]; emoji?: string; dailyDate?: string },
) => call<Draft>(page, 'POST', '/notes', { data: note });

export async function published(page: Page, note: Parameters<typeof draft>[1]): Promise<string> {
  const { id, version, visibility, publishedRevision } = await draft(page, note);
  await call(page, 'POST', `/notes/${id}/publish`, {
    data: { visibility, publishedRevision },
    headers: { 'If-Match': String(version) },
  });
  return id;
}

/** 崩れやすい題と本文の下書きを作る */
export const awkwardDraft = async (page: Page): Promise<string> =>
  (await draft(page, { title: UNBROKEN, markdown: BODY })).id;

/** 崩れやすい下書き（BODY）へ、切れ目のない文の修正提案と、切れ目のない題のノートとの関係の提案を、その人の AI から出す */
export async function suggestAwkwardly(page: Page, id: string, secret: string): Promise<void> {
  const { version } = await call<Draft>(page, 'GET', `/notes/${id}/draft`);
  const headers = { authorization: `Bearer ${secret}`, 'If-Match': String(version) };
  const noteId = await published(page, { title: UNBROKEN, markdown: LONG_URL });
  await call(page, 'POST', `/notes/${id}/relation-suggestions`, {
    headers,
    data: {
      kind: 'exception_to',
      condition: UNBROKEN,
      // 修正提案で替わる文を根拠にすると、反映したあとは付けられなくなる
      source: { evidence: `引用した ${LONG_URL}` },
      target: { noteId, revision: 1, evidence: LONG_URL },
      reason: LONG_URL,
    },
  });
  await call(page, 'POST', `/notes/${id}/edit-suggestions`, {
    headers,
    data: {
      original: `${UNBROKEN} のタスク`,
      replacement: `${UNBROKEN}_${UNBROKEN} の作業`,
      reason: LONG_URL,
      category: 'consistency',
      priority: 'high',
      evidence: LONG_URL,
    },
  });
}

/** 下書きの題と本文の先頭を、ほかの画面で書き換えたことにする */
export async function editElsewhere(page: Page, id: string): Promise<void> {
  const current = await call<Draft & { title: string; markdown: string }>(
    page,
    'GET',
    `/notes/${id}/draft`,
  );
  await call(page, 'PATCH', `/notes/${id}`, {
    data: {
      title: `${UNBROKEN}${current.version}`,
      markdown: `${LONG_URL}${current.version} ${'改行しない長い段落。'.repeat(20)}\n\n${current.markdown}`,
    },
    headers: { 'If-Match': String(current.version) },
  });
}

/**
 * ジョブの DB につないで use を呼び、終わったら切る。定期実行と見回りは、動いているジョブ処理に任せる。
 * ジョブ処理より先に表を作ることがあるので、ジョブ処理と同じ利用者でつなぐ（ほかの利用者が作った表は、ジョブ処理が使えない）
 */
export async function withBoss(use: (boss: PgBoss) => Promise<unknown>) {
  const boss = new PgBoss({
    connectionString: process.env.WORKER_DATABASE_URL ?? '',
    createSchema: false,
    supervise: false,
    schedule: false,
  });
  await boss.start();
  try {
    await use(boss);
  } finally {
    await boss.stop();
  }
}

/**
 * 読み取りが待機中か実行中だと次の依頼は登録されない。その回が今回の添付も読めばそこで終える。
 * すでに対象を選び終えていた場合に備え、未処理の添付が残る間だけ読み取りを頼む。
 */
export async function waitForAttachmentRead(page: Page, files: readonly { id: string }[]) {
  await withBoss(async (boss) => {
    await expect
      .poll(
        async () => {
          const states = await Promise.all(
            files.map(async ({ id }) => {
              const { content } = await call<{ content: { status: string } }>(
                page,
                'GET',
                `/attachments/${id}`,
              );
              if (content.status !== 'pending' && content.status !== 'read') {
                throw new Error(`添付を読み取れません（${content.status}）`);
              }
              return content.status;
            }),
          );
          if (states.includes('pending')) await boss.send('attachments.read-contents');
          return states;
        },
        { timeout: 0 },
      )
      .toEqual(files.map(() => 'read'));
  });
}

/** 利用状況のグラフのもとになる集計を頼む。集計が済むまで利用状況のページは空 */
async function rollUpUsage(admin: Page) {
  await withBoss((boss) => boss.send('usage.rollup'));
  await expect(async () => {
    const usage = await call<{ recordedSince: string | null }>(admin, 'GET', '/usage/metrics');
    expect(usage.recordedSince).not.toBeNull();
  }).toPass();
}

/** 失敗している Webhook の送り先を足す。長い URL と失敗のわけが、操作のボタンと並ぶ。わけは、ジョブ処理が一度送ってみるまで出ない */
async function failingWebhook(admin: Page) {
  const { webhook } = await call<{ webhook: { id: string } }>(admin, 'POST', '/admin/webhooks', {
    data: { url: `http://127.0.0.1/${UNBROKEN}` },
  });
  await expect(async () => {
    const { webhooks } = await call<{ webhooks: { id: string; lastError: string | null }[] }>(
      admin,
      'GET',
      '/admin/webhooks',
    );
    expect(webhooks.find(({ id }) => id === webhook.id)?.lastError).toBe('ADDRESS_NOT_ALLOWED');
  }).toPass();
}

async function readableFiles(page: Page) {
  const pdf = await upload(page, `${UNBROKEN}.pdf`, 'application/pdf', PDF);
  const csv = await upload(
    page,
    `${UNBROKEN}.csv`,
    'text/csv',
    `item,qty\n${UNBROKEN},42\n${'Paper,1\n'.repeat(12500)}`,
  );
  await waitForAttachmentRead(page, [pdf, csv]);
  return { pdf, csv };
}

/** ページを開くのに要る ID など */
export interface Places {
  book: string;
  note: string;
  /** 公開したあとに直して、まだ公開していないノート。読む画面に「下書きを読む」が出る */
  changed: string;
  /** ほかの人のノート。修正提案を送ってある */
  theirs: string;
  draft: string;
  attachment: string;
  pdf: string;
  csv: string;
  token: string;
  /** 本人への依頼（まだ実行していない） */
  request: string;
  tag: string;
  handle: string;
  /** note を作った年（日本時間） */
  year: string;
}

/**
 * どのページにも、表示の崩れやすいデータ（長い題・切れ目のない語・題のない下書き・続きのある一覧・グラフ）が出るようにする。
 * 管理者の owner のノートと一覧を作り、other がコメントなどで反応する
 */
export async function fillWithAwkwardData(owner: Page, other: Page): Promise<Places> {
  const tag = unique(LONG_TAG);
  const { pdf, csv } = await readableFiles(owner);
  const note = await published(owner, {
    title: LONG_TITLE,
    markdown: `${BODY}\n![${UNBROKEN}](${pdf.url})\n\n[CSV](${csv.url})\n`,
    tags: [tag, UNBROKEN.slice(0, 50)],
  });
  const numbers = Array.from({ length: MANY }, (_, i) => i);
  const others = await Promise.all(
    numbers.map((i) =>
      published(owner, { title: `${i} ${LONG_TITLE}`, markdown: BODY, tags: [tag] }),
    ),
  );
  const changed = others[1] ?? '';
  await editElsewhere(owner, changed);
  const untitled = await Promise.all(
    numbers.map((i) =>
      draft(owner, { title: '', markdown: `${UNBROKEN} ${i}\n\n[[${LONG_TITLE}]]` }),
    ),
  );

  const trashed = await published(owner, {
    title: LONG_TITLE,
    markdown: BODY,
    dailyDate: '2026-12-22',
  });
  await trashDraft(owner, trashed);

  const theirs = await published(other, {
    title: LONG_TITLE,
    markdown: `[[${LONG_TITLE}]]\n\n控えを取る。\n\n${UNBROKEN} の控え。`,
  });
  // 節の見出しのすぐ下に、切れ目のない条件・長い題・「古い情報」の印・名前が 1 行に並ぶ
  const {
    relations: [, removed],
  } = await call<{ relations: { id: string }[] }>(
    other,
    'PATCH',
    `/notes/${theirs}/draft/relations`,
    {
      headers: { 'if-match': '"0"' },
      data: {
        add: [
          {
            kind: 'exception_to',
            condition: `${UNBROKEN} のとき`,
            source: { heading: null, evidence: '控えを取る。' },
            target: {
              noteId: note,
              revision: 1,
              heading: `${UNBROKEN}-の使い方`,
              evidence: '2 つめのタスク',
            },
          },
          {
            kind: 'resolves',
            condition: `${UNBROKEN} の対策`,
            source: { heading: null, evidence: `${UNBROKEN} の控え。` },
            target: {
              noteId: note,
              revision: 1,
              heading: `${UNBROKEN}-の使い方`,
              evidence: `${UNBROKEN} のタスク`,
            },
          },
        ],
      },
    },
  );
  await call(other, 'POST', `/notes/${theirs}/publish`, {
    headers: { 'if-match': '"1"' },
    data: { visibility: 'public', publishedRevision: 1 },
  });
  // 編集画面の「このノートから外した関係」にも並べる
  await call(owner, 'PUT', `/notes/${note}/relations/${removed?.id}/hidden`);
  // 編集画面の関係の一覧にも、切れ目のない条件・長い題・切れ目のない根拠の文が並ぶ
  await call(owner, 'PATCH', `/notes/${note}/draft/relations`, {
    headers: { 'if-match': '"0"' },
    data: {
      add: [
        {
          kind: 'exception_to',
          condition: `${UNBROKEN} のとき`,
          source: { heading: `${UNBROKEN}-の使い方`, evidence: `${UNBROKEN} のタスク` },
          target: { noteId: theirs, revision: 2, heading: null, evidence: '控えを取る。' },
        },
      ],
    },
  });
  await call(owner, 'POST', `/notes/${note}/publish`, {
    headers: { 'if-match': '"1"' },
    data: { visibility: 'public', publishedRevision: 1 },
  });
  // 「古い情報」の印は、一覧・検索の候補・本の目次で、長い題と並ぶ
  await call(other, 'PUT', `/notes/${theirs}/status`, { data: { status: 'outdated' } });
  await call(owner, 'PUT', `/notes/${theirs}/bookmark`);
  await call(owner, 'PUT', `/tags/${encodeURIComponent(tag)}/follow`);
  await call(other, 'PUT', `/notes/${note}/like`);
  // 年間のふりかえりは、読まれたノートがある年だけ、非公開の印と読んだ人の数を題の横に並べる
  const hidden = await published(owner, { title: UNBROKEN, markdown: BODY });
  await call(other, 'POST', `/notes/${hidden}/views`, { data: {} });
  await call(owner, 'PUT', `/notes/${hidden}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  // 古いノートの知らせは、新しいノートの長い題のリンクと、持ち主が選ぶ欄を並べる
  await call(owner, 'PUT', `/notes/${note}/status`, {
    data: { status: 'outdated', successorId: hidden },
  });
  // 指定した人だけのノートは、公開範囲の印と選んだ人の名前が、本人と選ばれた人のページに出る
  const { handle: chosen } = await call<{ handle: string }>(other, 'GET', '/me');
  const shared = await call<Draft>(owner, 'PUT', `/notes/${others[0]}/visibility`, {
    data: { visibility: 'restricted', publishedRevision: 1 },
  });
  await call(owner, 'PUT', `/notes/${others[0]}/readers/${chosen}`, {
    data: { publishedRevision: shared.publishedRevision },
  });
  // 本には、公開範囲の印の付くノートと、入れたあとに読めなくなったノート（編集画面にだけ出る）も入れる。note は前後にノートのある所に置く。
  // 見出しは、長い題と切れ目のない語のほか、読む人に出ない続いた見出しと最後の空の見出し（編集画面にだけ出る）も入れる
  const lost = await published(other, { title: LONG_TITLE, markdown: BODY });
  const books = await Promise.all(
    numbers.map(() =>
      call<{ id: string }>(owner, 'POST', '/books', {
        data: {
          title: LONG_TITLE,
          description: `${LONG_URL}\n${UNBROKEN}`,
          outline: [
            { kind: 'heading', title: LONG_TITLE },
            { kind: 'note', id: theirs },
            { kind: 'note', id: note },
            { kind: 'heading', title: LONG_TITLE },
            { kind: 'heading', title: UNBROKEN },
            { kind: 'note', id: lost },
            { kind: 'note', id: hidden },
            { kind: 'heading', title: UNBROKEN },
          ],
        },
      }),
    ),
  );
  await call(other, 'PUT', `/notes/${lost}/visibility`, {
    data: { visibility: 'private', publishedRevision: 1 },
  });
  // コメントの吹き出しは、ほかの人のものと自分のもの、返信で置き方が違う
  const body = `${LONG_URL}\n\n${UNBROKEN}`;
  const { id: parentId } = await call<{ id: string }>(other, 'POST', `/notes/${note}/comments`, {
    data: { body },
  });
  const reply = await call<{ id: string }>(owner, 'POST', `/notes/${note}/comments`, {
    // 色の付いた箱（自分の吹き出しとメッセージ）の中の表
    data: { body: `${body}\n\n${TABLE}\n\n:::message\n${TABLE}\n:::`, parentId },
  });
  await call(other, 'PUT', `/comments/${reply.id}/like`);

  const token = await call<{ id: string; secret: string }>(owner, 'POST', '/me/tokens', {
    data: { name: UNBROKEN, scopes: ['notes:write', 'notes:suggest'], expiresInDays: 1 },
  });
  await suggestAwkwardly(owner, note, token.secret);
  // 長い名前の読者から届き、持ち主の通知と編集画面に並ぶ案
  await call(other, 'POST', `/notes/${note}/reader-suggestions`, {
    data: {
      exact: '2 つめのタスク',
      prefix: 'のタスク\n',
      suffix: '\nまとめ',
      revision: 2,
      replacement: `2 つめの ${UNBROKEN}`,
      reason: LONG_URL,
    },
  });
  const suggest = (replacement: string) =>
    call<{ id: string }>(owner, 'POST', `/notes/${theirs}/reader-suggestions`, {
      data: {
        exact: UNBROKEN,
        prefix: '控えを取る。\n',
        suffix: ' の控え。',
        revision: 2,
        replacement,
        reason: LONG_URL,
      },
    });
  // 確認待ちの案と、結果の通知が届く案
  await suggest(`${UNBROKEN}_${UNBROKEN}`);
  const declined = await suggest(UNBROKEN.slice(1));
  await call(other, 'POST', `/notes/${theirs}/edit-suggestions/${declined.id}/close`, {
    data: { outcome: 'declined', reply: `${UNBROKEN}\n${LONG_URL}` },
  });
  const attachment = await attachHtml(owner, `${UNBROKEN}.html`);
  // 検索・フィード・通知にはジョブ処理があとから入れるので、すべて出るまで待つ
  await expect(async () => {
    const [found, feed, news] = await Promise.all([
      call<{ results: unknown[] }>(
        owner,
        'GET',
        `/search?${new URLSearchParams({ q: UNBROKEN, tag, limit: '100' })}`,
      ),
      call<{ items: { note: { id: string } }[] }>(owner, 'GET', '/feed?limit=100'),
      call<{ items: { kind: string; onComment?: boolean; note: { id: string } }[] }>(
        owner,
        'GET',
        '/notifications',
      ),
    ]);
    expect(found.results).toHaveLength(MANY + 1);
    const fed = feed.items.map((item) => item.note.id);
    expect(fed).toEqual(expect.arrayContaining([note, ...others]));
    const kinds = news.items
      .filter((item) => item.note.id === note)
      .map(({ kind, onComment }) => (onComment ? `${kind} on comment` : kind));
    expect(kinds).toEqual(
      expect.arrayContaining(['comment', 'like', 'like on comment', 'suggested']),
    );
    expect(news.items).toContainEqual(expect.objectContaining({ kind: 'suggestion_decided' }));
  }).toPass();
  await failingWebhook(owner);
  await rollUpUsage(owner);

  const { createdAt } = await call<{ createdAt: string }>(owner, 'GET', `/notes/${note}`);
  const me = await call<{ handle: string; displayName: string }>(owner, 'GET', '/me');
  const request = await call<{ id: string }>(owner, 'POST', '/operation-requests', {
    headers: { authorization: `Bearer ${token.secret}` },
    data: {
      operation: 'me.update',
      // 表示名は 50 文字まで
      input: {
        displayName: UNBROKEN.slice(0, 50),
        baseDisplayName: me.displayName,
        locale: 'en',
      },
    },
  });
  return {
    book: books[0]?.id ?? '',
    note,
    changed,
    theirs,
    draft: untitled[0]?.id ?? '',
    attachment: attachment.id,
    pdf: pdf.id,
    csv: csv.id,
    token: token.id,
    request: request.id,
    tag,
    handle: me.handle,
    year: new Date(createdAt).toLocaleDateString('en', {
      year: 'numeric',
      timeZone: 'Asia/Tokyo',
    }),
  };
}

export async function trashDraft(page: Page, id: string) {
  const path = `/notes/${id}`;
  const note = await call<{
    version: number;
    trashScope: string;
    publishedRevision: number | null;
  }>(page, 'GET', `${path}/draft`);
  await call(page, 'DELETE', path, {
    headers: { 'if-match': `"${note.version}:${note.publishedRevision ?? 0}:${note.trashScope}"` },
  });
}
