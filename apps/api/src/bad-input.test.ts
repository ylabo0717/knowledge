import {
  MemoryMailer,
  MemoryObjectStorage,
  memoryMailServer,
  memorySemanticSearch,
  memorySsoServer,
  PostgresApiTokenRepository,
  PostgresAttachmentRepository,
  PostgresAuditLogRepository,
  PostgresBookmarkRepository,
  PostgresBookRepository,
  PostgresCommentRepository,
  PostgresEventOutbox,
  PostgresFeedRepository,
  PostgresFollowRepository,
  PostgresLikeRepository,
  PostgresLinkCardRepository,
  PostgresLoginAttemptRepository,
  PostgresLoginCodeRepository,
  PostgresManualRepository,
  PostgresNoteRepository,
  PostgresNoteViewRepository,
  PostgresNotificationRepository,
  PostgresOperationRequestRepository,
  PostgresPeerReviewRepository,
  PostgresReviewRepository,
  PostgresSearchIndex,
  PostgresSemanticIndex,
  PostgresSessionRepository,
  PostgresSettingGroupRepository,
  PostgresSiteSettingsRepository,
  PostgresStorageCleanupRepository,
  PostgresSuggestionRepository,
  PostgresUsageEventRepository,
  PostgresUsageStatsRepository,
  PostgresUserRepository,
  PostgresWebhookRepository,
  uuidV7Ids,
  WorkerMarkdownRenderer,
} from '@knowledge/adapters';
import {
  deliverEvents,
  type Embedder,
  embedPendingNotes,
  MAIL_TEMPLATES,
  SITE_GUIDE_TEMPLATES,
} from '@knowledge/core';
import { createDb, type Db, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_PREFIX, createApp } from './app.js';
import { SESSION_COOKIE } from './authenticate.js';
import { generateOpenApi } from './openapi.js';
import { type Endpoint, endpointsOf, type JsonSchema, type Operation, png } from './testing.js';

/**
 * GET /openapi.json に載る全操作の全入力に、悪い値を 1 つずつ入れて送り、応答が文書のとおりか（500 にならないか）を確かめる。
 * 値の範囲や文字の種類は PostgreSQL で初めて落ちるので、メモリーの実装ではなく本物の接続口で組み立てる。
 * 操作と入力は文書から数え上げ、入れる値も文書の型から選ぶので、操作や項目を足すとここでも確かめられる
 */

/** TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる */
const baseUrl = process.env.TEST_DATABASE_URL;

const now = new Date('2026-12-21T10:00:00+09:00');
const clock = { now: () => now };
const markdown = new WorkerMarkdownRenderer();
const embedder: Embedder = {
  model: { name: 'test', revision: '1', dimensions: schema.EMBEDDING_DIMENSIONS },
  embed: async (inputs) =>
    inputs.map(() => Array.from({ length: schema.EMBEDDING_DIMENSIONS }, () => 1)),
};

/** 利用の記録の失敗は、API がログに書くだけで応答に出さないので、ここに集めて確かめる */
const usageFailures: unknown[] = [];
class ObservedUsageEvents extends PostgresUsageEventRepository {
  override async record(...args: Parameters<PostgresUsageEventRepository['record']>) {
    try {
      await super.record(...args);
    } catch (error) {
      usageFailures.push(error);
      throw error;
    }
  }
}

const compose = (db: Db) => ({
  notes: new PostgresNoteRepository(db),
  attachments: new PostgresAttachmentRepository(db),
  storage: new MemoryObjectStorage(),
  storageCleanups: new PostgresStorageCleanupRepository(db),
  search: new PostgresSearchIndex(db),
  ...memorySemanticSearch({ index: new PostgresSemanticIndex(db), embedder }),
  outbox: new PostgresEventOutbox(db),
  // ジョブの記録の表は、ジョブ処理が起動したときに作る
  jobs: { lastCompletedAt: async () => now },
  feed: new PostgresFeedRepository(db),
  linkCards: new PostgresLinkCardRepository(db),
  likes: new PostgresLikeRepository(db),
  bookmarks: new PostgresBookmarkRepository(db),
  books: new PostgresBookRepository(db),
  manual: new PostgresManualRepository(db),
  follows: new PostgresFollowRepository(db),
  comments: new PostgresCommentRepository(db),
  suggestions: new PostgresSuggestionRepository(db),
  reviews: new PostgresReviewRepository(db),
  peerReviews: new PostgresPeerReviewRepository(db),
  notifications: new PostgresNotificationRepository(db),
  views: new PostgresNoteViewRepository(db),
  usage: new ObservedUsageEvents(db),
  usageStats: new PostgresUsageStatsRepository(db),
  tokens: new PostgresApiTokenRepository(db),
  operationRequests: new PostgresOperationRequestRepository(db),
  users: new PostgresUserRepository(db),
  auditLogs: new PostgresAuditLogRepository(db),
  webhooks: new PostgresWebhookRepository(db, memorySsoServer().cipher),
  siteSettings: new PostgresSiteSettingsRepository(db),
  adminEmails: new Set(['alice@example.com']),
  settingGroups: new PostgresSettingGroupRepository(db),
  loginEnv: { emailDomains: ['example.com'] },
  sessions: new PostgresSessionRepository(db),
  loginCodes: new PostgresLoginCodeRepository(db),
  loginAttempts: new PostgresLoginAttemptRepository(db),
  mailer: new MemoryMailer(),
  mailServer: memoryMailServer(),
  ssoServer: memorySsoServer(),
  webReaderSecret: 'web-reader-secret',
  version: 'dev',
  webOrigin: 'https://knowledge.example.com',
  ids: uuidV7Ids,
  clock,
  markdown,
  secrets: { scan: async () => ({ findings: [], complete: true }) },
});

const endpoints = endpointsOf(
  (await generateOpenApi(API_PREFIX)) as unknown as Parameters<typeof endpointsOf>[0],
);

const ZERO_ID = '00000000-0000-0000-0000-000000000000';
const base64url = (text: string) => Buffer.from(text).toString('base64url');

/** どの型の値にも入れる悪い値。空と、PostgreSQL の text に入らない NUL */
const ANY_TYPE = ['', 'a\0b', 'x'];
/** 文字列に入れる悪い値。対になっていないサロゲート、制御文字、長い、記号、絵文字 */
const TEXTS = [
  ' ',
  'a\ud800',
  'a\u0001\u001b[31mb\u2028',
  'あ'.repeat(5000),
  `'";--%_\\(((a+)+$[`,
  '𠮷👨‍👩‍👧',
  '__proto__',
  '../..',
];
/** ID に入れる悪い値。どれのものでもない ID、PostgreSQL は読む別の書き方、書き損じ */
const IDS = [ZERO_ID, `{${ZERO_ID}}`, ZERO_ID.replaceAll('-', ''), '9'.repeat(30)];
/** 日時と日付に入れる悪い値。暦の端、ない日、広げた年の書き方 */
const DATES = [
  '0000-01-01T00:00:00Z',
  '0001-01-01T00:00:00Z',
  '1970-01-01T00:00:00+23:59',
  '9999-12-31T23:59:59-23:59',
  '2026-02-30T00:00:00Z',
  '2026-01-01T00:00:00.123456789123Z',
  '+275760-09-13T00:00:00Z',
  '0000-01-01',
  '1970-01-01',
  '9999-12-31',
];
/** 数に入れる悪い値（JSON と URL に書く形）。int と bigint と安全な整数の端、小数、負、数の広い書き方 */
const NUMBERS = [
  '-1',
  '0',
  '1.5',
  '2147483648',
  '9007199254740991',
  '9223372036854775808',
  '1e400',
];
/** 正しい値の種類に合わせて選ぶ悪い値。決まった選択肢から選ぶ値には、どの型にも入れる値だけを入れる */
function badTexts(correct: unknown, schema?: JsonSchema): string[] {
  if (typeof correct === 'number') return [...ANY_TYPE, ...NUMBERS];
  // 省いたときの null からは、何の文字列か分からない
  if (correct === null) return [...ANY_TYPE, ...IDS, ...TEXTS];
  if (typeof correct !== 'string' || schema?.enum || schema?.const) return ANY_TYPE;
  if (/^[\da-f]{8}-[\da-f-]{27}$/.test(correct)) return [...ANY_TYPE, ...IDS];
  if (/^\d{4}-\d\d-\d\d/.test(correct)) return [...ANY_TYPE, ...DATES];
  return [...ANY_TYPE, ...TEXTS];
}
/** 型の違う値（JSON に書く形） */
const WRONG_TYPES = ['null', 'true', '-1', '[null]', '{}'];
/** 配列に入れる悪い値（JSON に書く形）。空、多すぎる、深すぎる */
const ARRAYS = [
  '[]',
  JSON.stringify(Array.from({ length: 2000 }, () => 'a')),
  `${'['.repeat(300)}${']'.repeat(300)}`,
];
/** どの操作の nextCursor でもない cursor */
const CURSORS = ['!!!', ...['null', '[]', '{}', '{"__proto__":{"seq":1}}'].map(base64url)];
/** URL に書けるが、読めないか別の意味になるもの */
const RAW_SEGMENTS = ['%ff', 'a%2Fb'];
const HEADERS = ['', 'W/"1"', '"1", "2"', '2147483648', '9'.repeat(400), 'a b', 'ÿ'];
const CONTENT_TYPES = ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'];
const BROKEN_BODIES: BodyInit[] = [
  '',
  '{"a":',
  'null',
  '[]',
  '{"__proto__":{"a":1},"constructor":1}',
  '['.repeat(20_000),
  Uint8Array.of(0x22, 0xff, 0xfe, 0x22),
  `{"a":"${'a'.repeat(1024 * 1024)}"}`,
];

/** 文字列を URL に入れる形にする。対になっていないサロゲートは encodeURIComponent が受け付けないので、バイトのまま書く */
const encodeUrl = (text: string) =>
  text.replace(/\p{Surrogate}|\P{Surrogate}/gu, (char) =>
    /\p{Surrogate}/u.test(char) ? '%ED%A0%80' : encodeURIComponent(char),
  );
/** JSON に書いた値に、対になっていないサロゲートがあるか。受け付けると、書いた人に知らせずに別の文字（U+FFFD）で保存する */
const lone = (json: string) => /\\ud[89a-f]/.test(json);

/** null を許すだけの型なら、null でない方の型 */
const concrete = (schema: JsonSchema): JsonSchema =>
  (schema.anyOf?.find((variant) => typeof variant === 'object' && variant.type !== 'null') ??
    schema) as JsonSchema;

/** 文書の型に合う値を作る。型だけでは決まらない項目は、名前ごとの値（known）を使う */
function sample(schema: JsonSchema, known: Record<string, unknown>, name = ''): unknown {
  if (name in known) return known[name];
  const type = concrete(schema);
  if (type.const !== undefined) return type.const;
  if (type.enum !== undefined) return type.enum[0];
  switch (type.type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(type.properties ?? {}).map(([key, property]) => [
          key,
          sample(property as JsonSchema, known, key),
        ]),
      );
    case 'array':
      // 固定長の組は items ではなく、位置ごとの prefixItems を持つ。
      if (type.prefixItems)
        return type.prefixItems.map((item) => sample(item as JsonSchema, known));
      return Array.from({ length: Math.max(type.minItems ?? 1, 1) }, () =>
        sample(type.items as JsonSchema, known),
      );
    case 'integer':
      return Math.max(type.minimum ?? 1, 1);
    case 'boolean':
      return true;
    default:
      if (type.format === 'date-time') return '2026-12-01T00:00:00Z';
      if (type.format === 'date') return '2026-12-01';
      if (type.format === 'uuid') return ZERO_ID;
      return 'a';
  }
}

type Path = (string | number)[];

/** 本文の中の値を差し替える場所と、そこの型と正しい値 */
function* places(
  schema: JsonSchema,
  value: unknown,
  at: Path = [],
): Generator<[Path, JsonSchema, unknown]> {
  const type = concrete(schema);
  if (at.length > 0) yield [at, type, value];
  const inside = type.prefixItems ?? (type.items ? { 0: type.items } : type.properties);
  for (const [key, inner] of Object.entries(inside ?? {})) {
    yield* places(inner as JsonSchema, Reflect.get(Object(value), key), [...at, key]);
  }
}

/** value の at を、JSON に書いた値（literal）に差し替えた JSON。literal が undefined なら項目を省く */
function replaced(value: unknown, at: Path, literal: string | undefined): string {
  const mark = '差し替える場所';
  const copy = structuredClone(value);
  const parent = at
    .slice(0, -1)
    .reduce<unknown>((node, key) => Reflect.get(Object(node), key), copy);
  Reflect.set(Object(parent), at.at(-1) ?? '', literal === undefined ? undefined : mark);
  return JSON.stringify(copy).replace(JSON.stringify(mark), () => literal ?? '');
}

/** 正しい値の種類に合わせて選ぶ悪い値（JSON に書く形）。数は、文字列ではなく数として書く */
function badLiterals(correct: unknown, schema?: JsonSchema): string[] {
  if (typeof correct === 'number') return [...WRONG_TYPES, ...NUMBERS];
  const texts = badTexts(correct, schema).map((text) => JSON.stringify(text));
  return [...WRONG_TYPES, ...texts, ...(Array.isArray(correct) ? ARRAYS : [])];
}

/** 検査用に組み立てた JSON を送信形式に合わせる。フォームでは配列の各値に同じ名前を使う。 */
function encodeBody(mediaType: string, json: string): string {
  if (mediaType !== 'application/x-www-form-urlencoded') return json;
  const form = new URLSearchParams();
  for (const [name, value] of Object.entries(JSON.parse(json) as Record<string, unknown>)) {
    for (const item of Array.isArray(value) ? value : [value]) form.append(name, String(item));
  }
  return form.toString();
}

/** 1 つの要求。path と query の値は URL に書く形 */
interface Sent {
  label: string;
  path?: Record<string, string>;
  query?: Record<string, string>;
  /** 決まった形でないクエリー（重なり、配列、オブジェクト） */
  rawQuery?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  /** 対になっていないサロゲートを入れたので、受け付けてはならない */
  mustRefuse?: boolean;
}

/** 文書の型から選んだ、1 か所だけが悪い要求。known は、型だけでは決まらない正しい値 */
function* badInputs(
  { parameters = [], requestBody }: Operation,
  known: Record<string, unknown>,
): Generator<Sent> {
  for (const { name, in: where, schema } of parameters) {
    const key = name.replace(/\[\]$/, '');
    if (where === 'header') {
      for (const value of HEADERS) {
        yield { label: `${name}: ${value.slice(0, 20)}`, headers: { [name]: value } };
      }
      continue;
    }
    const values = [
      ...badTexts([sample(schema, known, key)].flat()[0], schema).map(encodeUrl),
      ...(name === 'cursor' ? CURSORS : []),
      ...(where === 'path' ? RAW_SEGMENTS : []),
    ];
    for (const value of values) {
      // 空のパスは、ほかの操作の URL になる
      if (where === 'path' && value === '') continue;
      yield { label: `${name}=${value.slice(0, 60)}`, [where]: { [name]: value } };
    }
    if (where === 'path') continue;
    for (const rawQuery of [`${key}=1&${key}=2`, `${key}[]=1`, `${key}[a]=1`, `${key}=%ff`]) {
      yield { label: rawQuery, rawQuery };
    }
  }
  if (parameters.some((parameter) => parameter.in === 'query')) {
    const rawQuery = '%&constructor=1&__proto__[a]=1&a[9999]=1';
    yield { label: rawQuery, rawQuery };
  }
  for (const [mediaType, { schema }] of Object.entries(requestBody?.content ?? {})) {
    if (mediaType === 'multipart/form-data') {
      yield* badFiles(known.file as File);
      continue;
    }
    for (const body of BROKEN_BODIES) {
      yield { label: `本文 ${String(body).slice(0, 40)}`, body };
    }
    for (const type of CONTENT_TYPES) {
      yield { label: type, body: '{}', headers: { 'content-type': type } };
    }
    for (const variant of variantsOf(schema)) {
      const base = sample(variant, known);
      for (const [at, type, correct] of places(variant, base)) {
        for (const literal of [undefined, ...badLiterals(correct, type)]) {
          yield {
            label: `${at.join('.')}: ${literal?.slice(0, 60) ?? '省く'}`,
            body: encodeBody(mediaType, replaced(base, at, literal)),
            mustRefuse: lone(literal ?? ''),
          };
        }
      }
    }
  }
}

/** 値の中の、差し替える場所と値 */
function* leaves(value: unknown, at: Path = []): Generator<[Path, unknown]> {
  if (typeof value !== 'object' || value === null) yield [at, value];
  else for (const [key, item] of Object.entries(value)) yield* leaves(item, [...at, key]);
}

/** 応答の nextCursor の中身を 1 か所だけ悪い値にした要求 */
function* badCursors(position: unknown, query: Record<string, string>): Generator<Sent> {
  for (const [at, correct] of leaves(position)) {
    for (const literal of [undefined, ...badLiterals(correct)]) {
      yield {
        label: `cursor の ${at.join('.')}: ${literal?.slice(0, 60) ?? '省く'}`,
        query: { ...query, cursor: base64url(replaced(position, at, literal)) },
        mustRefuse: lone(literal ?? ''),
      };
    }
  }
}

/** 本文の型の選択肢（種類ごとに項目が違う本文） */
const variantsOf = (schema: JsonSchema) => (schema.anyOf ?? [schema]) as JsonSchema[];

const formOf = (...values: (File | string)[]) => {
  const body = new FormData();
  for (const value of values) body.append('file', value);
  return body;
};

/** multipart の本文に入れる悪い値。ファイルがない、文字列、空、重なり、悪い名前 */
function* badFiles(file: File): Generator<Sent> {
  yield { label: 'ファイルがない', body: formOf() };
  yield { label: 'ファイルでなく文字列', body: formOf('x') };
  yield { label: '空のファイル', body: formOf(new File([], file.name)) };
  yield { label: '2 つのファイル', body: formOf(file, file) };
  yield { label: 'JSON', body: '{"file":"x"}', headers: { 'content-type': 'application/json' } };
  for (const name of TEXTS) {
    yield { label: `名前 ${name.slice(0, 40)}`, body: formOf(new File([file], name)) };
  }
}

/** 応答。本文は、要求の書き込みを巻き戻す前に読み終える */
interface Answer {
  status: number;
  headers: Headers;
  text: string;
}

const parsers = new Map<JsonSchema, z.ZodType>();
/** 応答が文書のとおりでなければ、どう違うかを返す */
function mismatch({ responses }: Operation, { status, headers, text }: Answer): string | null {
  const documented = responses[status];
  if (documented === undefined || status >= 500) return `文書にない状態: ${text.slice(0, 200)}`;
  if (!headers.has('cache-control')) return 'Cache-Control がない';
  if (documented.content === undefined) return text === '' ? null : '文書にない本文がある';
  const type = headers.get('content-type')?.split(';')[0] ?? '';
  // 種類を決めないファイルは */* で示す
  const schema = (documented.content[type] ?? documented.content['*/*'])?.schema;
  if (schema === undefined) return `文書にない Content-Type: ${type}`;
  if (!type.endsWith('json')) return null;
  const parser = parsers.get(schema) ?? z.fromJSONSchema(schema);
  parsers.set(schema, parser);
  const issues = parser.safeParse(JSON.parse(text)).error?.issues;
  return issues === undefined ? null : `文書と違う形: ${JSON.stringify(issues).slice(0, 300)}`;
}

/** 送る人のヘッダー。文書の security に合わせて選ぶ */
interface Callers {
  anyone: Record<string, string>;
  /** 管理者のセッション */
  session: Record<string, string>;
  /** 管理者の notes:write のトークン */
  token: Record<string, string>;
}

/**
 * どの操作も成功できるだけのデータを入れる。続きのある一覧を読めるよう、並ぶものは 2 つ以上作る。
 * 返す known は、文書の型だけでは決まらない項目の、名前ごとの正しい値。overrides は、操作によって違うもの
 */
async function plant(db: Db, sql: TestDatabase['sql']) {
  const deps = compose(db);
  const app = createApp(deps);
  const file = png();
  const anyone = { 'sec-fetch-site': 'same-origin' };
  const signIn = async (name: string, options?: { pending: boolean }) => {
    const user = await deps.users.signIn(`${name}@example.com`, now, options);
    const expiresAt = new Date(now.getTime() + 86_400_000);
    const secret = await deps.sessions.create({
      userId: user.id,
      createdAt: now,
      expiresAt,
      confirmedAt: now,
      accessGeneration: 0,
    });
    return {
      id: user.id,
      displayName: user.displayName,
      headers: { ...anyone, cookie: `${SESSION_COOKIE}=${secret}` },
    };
  };
  const call = async <T = { id: string; version: number }>(
    headers: Record<string, string>,
    operation: string,
    body?: unknown,
  ): Promise<T> => {
    const [method, path] = operation.split(' ');
    const sent = new Headers(headers);
    if (body !== undefined && !(body instanceof FormData))
      sent.set('content-type', 'application/json');
    const res = await app.request(`${API_PREFIX}${path}`, {
      method,
      headers: sent,
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${operation}: ${res.status} ${text}`);
    return JSON.parse(text === '' ? '{}' : text);
  };

  const alice = await signIn('alice');
  await sql`update users set role = 'admin' where id = ${alice.id}`;
  const bob = await signIn('bob');
  const carol = await signIn('carol', { pending: true });
  const dave = await signIn('dave');
  await sql`update users set status = 'disabled' where id = ${dave.id}`;

  /** 2 回公開して、版を 2 つにしたノート */
  const publishNote = async (owner: typeof alice, title: string, text: string) => {
    const { id, version } = await call(owner.headers, 'POST /notes', { title, markdown: '下書き' });
    let current = version;
    let trashScope = '';
    let publishedRevision: number | null = null;
    for (const markdown of ['はじめの本文', text]) {
      const ifMatch = { ...owner.headers, 'if-match': `"${current}"` };
      const saved = await call(ifMatch, `PATCH /notes/${id}`, { markdown, tags: ['api'] });
      const published: { version: number; publishedRevision: number; trashScope: string } =
        await call(
          { ...owner.headers, 'if-match': `"${saved.version}"` },
          `POST /notes/${id}/publish`,
          { visibility: 'public', publishedRevision },
        );
      current = published.version;
      trashScope = published.trashScope;
      publishedRevision = published.publishedRevision;
    }
    return { id, version: current, revision: publishedRevision, trashScope };
  };
  const theirs = await publishNote(bob, '検索の手順', '## 見出し\n\n検索の本文');
  const theirSecond = await publishNote(bob, '検索の手順 2', '検索の本文 2');
  const text = `## 見出し\n\n検索の本文 [手順](/notes/${theirs.id})\n\n- [ ] やること 1\n- [ ] やること 2`;
  const mine = await publishNote(alice, '検索の記録', text);
  await publishNote(alice, '検索の記録 2', text);
  /** alice が外せる、bob のノートからの関係 */
  const related = await publishNote(bob, '検索の補足', '補足の本文');
  const place = { heading: '見出し', evidence: '検索の本文 手順' };
  const added = await call<{ version: number; relations: { id: string }[] }>(
    { ...bob.headers, 'if-match': `"${related.version}"` },
    `PATCH /notes/${related.id}/draft/relations`,
    {
      add: [
        {
          kind: 'supplements',
          condition: null,
          source: { heading: null, evidence: '補足の本文' },
          target: { noteId: mine.id, revision: mine.revision, ...place },
        },
      ],
    },
  );
  await call(
    { ...bob.headers, 'if-match': `"${added.version}"` },
    `POST /notes/${related.id}/publish`,
    { visibility: 'public', publishedRevision: related.revision },
  );
  for (const title of ['検索の下書き 1', '検索の下書き 2']) {
    await call(alice.headers, 'POST /notes', { title, markdown: '本文' });
  }
  // 日付を指定する復元が成功するのは、元のメモと同じ日だけ。
  const dailyDate = '2026-12-01';
  const trashed = await call<{ id: string; trashScope: string }>(alice.headers, 'POST /notes', {
    title: 'ゴミ箱',
    markdown: '本文',
    dailyDate,
  });
  await call(
    { ...alice.headers, 'if-match': `"0:0:${trashed.trashScope}"` },
    `DELETE /notes/${trashed.id}`,
  );

  /** 読める人を足せる、指定した人だけのノート */
  const limited = await call(alice.headers, 'POST /notes', {
    title: '指定した人だけ',
    markdown: '本文',
    visibility: 'restricted',
  });

  const comment = await call(alice.headers, `POST /notes/${mine.id}/comments`, {
    body: 'コメント',
  });
  for (const body of ['返信 1', '返信 2']) {
    await call(bob.headers, `POST /notes/${mine.id}/comments`, { body, parentId: comment.id });
  }
  for (const { id } of [theirs, theirSecond]) {
    await call(alice.headers, `PUT /notes/${id}/bookmark`);
    await call(alice.headers, `POST /admin/notes/${id}/read`);
  }
  await call(alice.headers, 'PUT /users/bob/follow');
  for (const role of ['admin', 'member']) {
    await call(alice.headers, `PATCH /admin/users/${bob.id}`, { role });
  }

  await deps.manual.replaceAll([
    {
      locale: 'ja',
      slug: 'getting-started',
      section: 'start',
      title: 'はじめに',
      html: '',
      markdown: '',
      searchText: '',
    },
  ]);

  const books = [];
  for (const title of ['検索の本', '検索の本 2', '消す本']) {
    books.push(await call(alice.headers, 'POST /books', { title, noteIds: [mine.id, theirs.id] }));
  }

  const settings = await call(alice.headers, 'PATCH /admin/settings', {
    defaultEditorMode: 'live',
    searchParaphrases: [['手順', 'やり方']],
    fileMaxMib: 100,
    uploadQuotaGib: null,
    showProfileEmail: false,
    linkCards: true,
    linkCardExcludedHosts: ['blocked.example'],
    timeZone: 'Asia/Tokyo',
    base: await call(alice.headers, 'GET /admin/settings'),
  });
  const loginSettings = await call(alice.headers, 'PATCH /admin/settings/login', {
    emailDomains: ['example.com'],
    requireApproval: false,
    emailGuide: '',
    base: await call(alice.headers, 'GET /admin/settings/login'),
  });
  const mailSettings = {
    host: 'mail.example.com',
    port: 587,
    security: 'starttls',
    username: 'knowledge',
    fromAddress: 'knowledge@example.com',
    fromName: 'Knowledge',
  };
  await call(alice.headers, 'PATCH /admin/settings/mail', {
    ...mailSettings,
    password: 'p',
    base: await call(alice.headers, 'GET /admin/settings/mail'),
  });

  const mailTexts = MAIL_TEMPLATES.approved.defaults;
  const ssoSettings = { issuer: 'https://idp.example.com', clientId: 'id', trustEmail: false };
  await call(alice.headers, 'PATCH /admin/settings/sso', {
    ...ssoSettings,
    clientSecret: 's',
    base: await call(alice.headers, 'GET /admin/settings/sso'),
  });
  const semanticSearchSettings = {
    url: 'http://tei.example.com',
    model: embedder.model.name,
    revision: embedder.model.revision,
    minSimilarity: 0,
  };
  await call(alice.headers, 'PATCH /admin/settings/semantic-search', {
    ...semanticSearchSettings,
    base: await call(alice.headers, 'GET /admin/settings/semantic-search'),
  });

  const form = new FormData();
  form.set('file', file);
  const attachment = await call(alice.headers, 'POST /attachments', form);
  const hook = { url: 'https://search.example.com/hooks' };
  const { webhook }: { webhook: { id: string } } = await call(
    alice.headers,
    'POST /admin/webhooks',
    hook,
  );
  const issued = await call<{ id: string; secret: string }>(alice.headers, 'POST /me/tokens', {
    name: '連携',
    scopes: ['notes:write', 'notes:suggest'],
    expiresInDays: 90,
  });
  const token = { authorization: `Bearer ${issued.secret}` };
  await call(token, 'POST /notes', { title: 'AI のノート', markdown: '本文' });
  const upload = await call<{ url: string }>(token, 'POST /attachments/upload-urls');
  const download = await call<{ url: string }>(token, 'POST /download-urls', {
    path: `/api/v1/notes/${mine.id}.md`,
  });

  const relation = {
    kind: 'supplements',
    condition: '検索するとき',
    source: { heading: '見出し', evidence: '検索の本文' },
    target: {
      noteId: theirs.id,
      revision: theirs.revision,
      heading: '見出し',
      evidence: '検索の本文',
    },
  };
  const suggestion = { heading: '見出し', original: '検索の本文', replacement: '別の本文' };
  const suggested = await call<{ id: string }>(
    { ...token, 'if-match': `"${mine.version}"` },
    `POST /notes/${mine.id}/edit-suggestions`,
    { ...suggestion, reason: '理由' },
  );

  // 自分のノートには送れないので、読むだけのノートに送る
  const correction = {
    ...{ exact: '検索の本文', prefix: '見出し\n', suffix: '', revision: theirs.revision },
    ...{ replacement: '別の本文', reason: '理由' },
  };
  const corrected = await call<{ id: string }>(
    alice.headers,
    `POST /notes/${theirs.id}/reader-suggestions`,
    { ...correction, replacement: 'ほかの本文' },
  );

  const toReview = {
    agent: 'codex',
    focus: ['typo'],
    instruction: '指示',
    scope: { start: 0, end: 3 },
  };
  const { review } = await call<{ review: { id: string } }>(
    { ...alice.headers, 'if-match': `"${mine.version}"` },
    `POST /notes/${mine.id}/reviews`,
    toReview,
  );

  // alice は、自分のノートの確認を bob に頼み、bob のノートの確認を頼まれている
  const askPeer = async (writer: typeof alice, note: typeof mine, reviewer: string) => {
    const { reviews } = await call<{ reviews: { id: string }[] }>(
      { ...writer.headers, 'if-match': `"${note.version}"` },
      `POST /notes/${note.id}/peer-reviews`,
      { reviewers: [reviewer] },
    );
    return reviews[0]?.id ?? '';
  };
  const askedPeer = { reviewId: await askPeer(alice, mine, 'bob') };
  const received = { reviewId: await askPeer(bob, theirs, 'alice') };
  const remark = {
    original: '検索の本文',
    around: { prefix: '', suffix: '' },
    ...{ replacement: '別の本文', reason: '理由' },
  };
  const returned = await call<{ id: string }>(
    alice.headers,
    `POST /peer-reviews/${received.reviewId}/suggestions`,
    { ...remark, replacement: 'ほかの本文' },
  );

  const request = { operation: 'me.tokens.list', input: {} };
  const asked = await call<{ id: string }>(token, 'POST /operation-requests', request);
  const reviewed = await call<{ seen: string }>(
    alice.headers,
    `GET /operation-requests/${asked.id}/review`,
  );

  await deliverEvents({
    ...deps,
    semantic: deps.semanticIndex,
    linkCards: { replaceNote: async () => {} },
    clock,
    ids: uuidV7Ids,
  });
  await embedPendingNotes({ ...deps, semantic: deps.semanticIndex, embedder });
  const [event] = await sql`select id from outbox_events limit 1`;
  const [notification] =
    await sql`select id from notifications where recipient_id = ${alice.id} limit 1`;

  const challenge = await app.request(`${API_PREFIX}/auth/code`, {
    method: 'POST',
    headers: { ...anyone, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'alice@example.com' }),
  });
  const callers: Callers = {
    anyone: { ...anyone, cookie: challenge.headers.get('set-cookie')?.split(';')[0] ?? '' },
    session: alice.headers,
    token,
  };
  const known: Record<string, unknown> = {
    id: mine.id,
    noteId: mine.id,
    noteIds: [mine.id],
    ids: [mine.id],
    searchId: ZERO_ID,
    parentId: null,
    tokenId: issued.id,
    suggestionId: suggested.id,
    reviewId: review.id,
    through: notification?.id,
    'if-match': `"${mine.version}"`,
    'idempotency-key': 'key-1',
    publishedRevision: mine.revision,
    readers: [],
    coEditors: [],
    relationIds: [],
    audience: { visibility: 'public' },
    confirmed: { visibility: 'public', readers: [], coEditors: [] },
    // まだ編集していないコメント
    baseVersion: 0,
    revision: mine.revision,
    number: 1,
    year: 2026,
    q: '検索',
    tag: 'api',
    author: 'bob',
    handle: 'bob',
    relationId: added.relations[0]?.id,
    email: 'bob@example.com',
    secret: upload.url.split('/').at(-1),
    exact: '検索の本文',
    // 取消線は開始位置より後で、引用した文の中で終わる。
    strikes: [[0, 2]],
    emoji: '🎉',
    url: hook.url,
    searchParaphrases: [['検索', 'サーチ']],
    fileMaxMib: 100,
    uploadQuotaGib: null,
    showProfileEmail: false,
    linkCards: true,
    linkCardExcludedHosts: ['blocked.example'],
    timeZone: 'Asia/Tokyo',
    // いまの全体設定
    base: settings,
    file,
  };
  const overrides: Record<string, Record<string, unknown>> = {
    // 画像のない利用者から始め、置換の後も巻き戻す。
    'PUT /me/avatar': { 'if-match': '"none"' },
    'DELETE /me/avatar': { 'if-match': '"none"' },
    'POST /me/notes.zip': { id: [mine.id], version: [String(mine.version)] },
    'POST /auth/login': { code: deps.mailer.sent.at(-1)?.text.match(/\d{6}/)?.[0] },
    'POST /auth/login-link': {
      token: await deps.loginCodes.issueLink('alice@example.com', new Date('9999-01-01')),
    },
    'PATCH /me': {
      baseDisplayName: alice.displayName,
      baseIntroduction: { affiliation: '', bio: '', interests: [] },
    },
    'POST /operation-requests': request,
    'GET /operation-requests/{id}': { id: asked.id },
    'POST /operation-requests/{id}/cancel': { id: asked.id },
    'GET /operation-requests/{id}/review': { id: asked.id },
    'POST /operation-requests/{id}/approve': { id: asked.id, seen: reviewed.seen },
    'PATCH /admin/settings/login': {
      emailDomains: ['example.com'],
      requireApproval: true,
      emailGuide: '',
      base: loginSettings,
    },
    'PATCH /admin/settings/mail': { ...mailSettings, password: 'p', base: mailSettings },
    'POST /admin/settings/mail/test': { settings: { ...mailSettings, password: 'p' } },
    'PATCH /admin/settings/mail-templates/{kind}': {
      kind: 'approved',
      ...mailTexts,
      base: mailTexts,
    },
    'POST /admin/settings/mail-templates/{kind}/preview': { kind: 'approved', ...mailTexts },
    'PATCH /admin/settings/sso': { ...ssoSettings, clientSecret: 's', base: ssoSettings },
    'POST /admin/settings/sso/check': { settings: { ...ssoSettings, clientSecret: 's' } },
    'PATCH /admin/settings/usage-records': {
      keepSearchWords: false,
      retentionDays: 90,
      base: { keepSearchWords: true, retentionDays: null },
    },
    'PATCH /admin/settings/site-guide': {
      ja: 'a',
      en: 'b',
      base: SITE_GUIDE_TEMPLATES,
    },
    'PATCH /admin/settings/announcement': {
      message: 'x',
      expiresAt: '2026-12-22T00:00:00Z',
      base: { message: '' },
    },
    'PATCH /admin/settings/semantic-search': {
      ...semanticSearchSettings,
      base: semanticSearchSettings,
    },
    'POST /admin/settings/semantic-search/check': { settings: semanticSearchSettings },
    'DELETE /notes/{id}': {
      'if-match': `"${mine.version}:${mine.revision ?? 0}:${mine.trashScope}"`,
    },
    'PATCH /notes/{id}/draft/section': { heading: '見出し', oldText: '検索の本文' },
    'PATCH /notes/{id}/draft/relations': { add: [relation], remove: ['relation-1'] },
    'POST /notes/{id}/edit-suggestions': suggestion,
    'POST /notes/{id}/relation-suggestions': { ...relation, reason: '理由' },
    'POST /notes/{id}/reader-suggestions': { id: theirs.id, ...correction },
    'POST /notes/{id}/reader-suggestions/{suggestionId}/withdraw': {
      id: theirs.id,
      suggestionId: corrected.id,
    },
    'POST /notes/{id}/reviews': toReview,
    'POST /notes/{id}/peer-reviews': { reviewers: ['bob'] },
    'GET /notes/{id}/peer-reviews/{reviewId}/diff': askedPeer,
    'POST /notes/{id}/peer-reviews/{reviewId}/cancel': askedPeer,
    'GET /peer-reviews/{reviewId}': received,
    'GET /peer-reviews/{reviewId}/diff': { ...received, from: received.reviewId },
    'POST /peer-reviews/{reviewId}/suggestions': { ...received, ...remark },
    'POST /peer-reviews/{reviewId}/suggestions/{suggestionId}/withdraw': {
      ...received,
      suggestionId: returned.id,
    },
    'POST /peer-reviews/{reviewId}/confirm': received,
    'POST /notes/{id}/restore': { id: trashed.id, trashGeneration: 1, dailyDate },
    'DELETE /trash/{id}': { id: trashed.id, 'if-match': '1' },
    'PUT /notes/{id}/readers/{handle}': { id: limited.id, publishedRevision: null },
    'DELETE /notes/{id}/readers/{handle}': { id: limited.id },
    'PUT /notes/{id}/bookmark/review': {
      id: theirs.id,
      revision: theirs.revision,
      bookmarkedAt: now.toISOString(),
    },
    'PUT /notes/{id}/mute': { id: theirs.id },
    'GET /books/{id}': { id: books[0]?.id },
    'GET /books/{id}/reads': { id: books[0]?.id },
    // リンクを選ぶ要求には候補の公開版を添え、外すときだけ使う照合先は省く
    'PUT /notes/{id}/status': {
      status: 'outdated',
      successorId: theirs.id,
      successorRevision: theirs.revision,
      expectedSuccessorId: undefined,
    },
    // 並びは noteIds か outline のどちらか 1 つで送る。題を持つ outline を送る
    'POST /books': { noteIds: undefined },
    'PATCH /books/{id}': { id: books[1]?.id, 'if-match': '"1"', noteIds: undefined },
    'DELETE /books/{id}': { id: books[2]?.id, 'if-match': '"1"' },
    'GET /books': { author: 'alice' },
    'GET /manual/{slug}': { slug: 'getting-started' },
    'PUT /me/picked-notes': { baseNoteIds: [] },
    'PATCH /comments/{id}': { id: comment.id },
    'DELETE /comments/{id}': { id: comment.id, 'if-match': '"0"' },
    'PUT /comments/{id}/like': { id: comment.id },
    'DELETE /comments/{id}/like': { id: comment.id },
    'POST /download-urls': { path: '/files/f-1/a.png' },
    'GET /downloads/{secret}': { secret: download.url.split('/').at(-1) },
    'GET /attachments/{id}': { id: attachment.id },
    'GET /attachments/{id}/text': { id: attachment.id },
    'POST /admin/notes/{id}/read': { id: theirs.id },
    'PATCH /admin/users/{id}': { id: bob.id },
    'POST /admin/users/{id}/approve': { id: carol.id },
    'POST /admin/users/{id}/reject': { id: carol.id },
    'POST /admin/users/{id}/disable': { id: carol.id },
    'POST /admin/users/{id}/enable': { id: carol.id },
    'POST /admin/users/{id}/revoke-access': { id: carol.id },
    'GET /admin/users/{id}/transfer-preview': { id: dave.id },
    'POST /admin/users/{id}/transfer-notes': {
      id: dave.id,
      to: 'bob',
      expected: { count: 0, changed: 0, books: 0 },
    },
    'POST /admin/deliveries/{id}/retry': { id: event?.id },
    'DELETE /admin/webhooks/{id}': { id: webhook.id },
    'POST /admin/webhooks/{id}/retry': { id: webhook.id },
    'POST /admin/webhooks/{id}/rotate-secret': { id: webhook.id },
  };
  return { callers, knownOf: (name: string) => ({ ...known, ...overrides[name] }) };
}

/** 必須のものに正しい値を入れ、sent のところだけを差し替えた要求を作る */
function requestOf(
  { method, path, operation }: Endpoint,
  known: Record<string, unknown>,
  callers: Callers,
  sent: Sent,
): Request {
  const { parameters = [], requestBody, security } = operation;
  const headers = new Headers(callers[callerOf(security)]);
  let url = path;
  const query: string[] = [];
  for (const { name, in: where, required, schema } of parameters) {
    const replacement = sent[where === 'header' ? 'headers' : where]?.[name];
    if (replacement === undefined && !required) continue;
    const correct = [sample(schema, known, name.replace(/\[\]$/, ''))].flat().map(String);
    const values = replacement === undefined ? correct.map(encodeUrl) : [replacement];
    if (where === 'path') url = url.replace(`{${name}}`, () => values.join());
    else if (where === 'header') headers.set(name, replacement ?? correct.join());
    else query.push(...values.map((value) => `${name}=${value}`));
  }
  if (sent.rawQuery !== undefined) query.push(sent.rawQuery);
  let body = sent.body;
  for (const [mediaType, { schema }] of Object.entries(requestBody?.content ?? {})) {
    if (mediaType === 'multipart/form-data') {
      body ??= formOf(known.file as File);
    } else {
      headers.set('content-type', mediaType);
      body ??= encodeBody(mediaType, JSON.stringify(sample(schema, known)));
    }
  }
  for (const [name, value] of Object.entries(sent.headers ?? {})) headers.set(name, value);
  return new Request(`http://localhost${API_PREFIX}${url}?${query.join('&')}`, {
    method,
    headers,
    body,
  });
}

const callerOf = (security: Operation['security']): keyof Callers => {
  if (security.length === 0) return 'anyone';
  return security.some((one) => one.sessionCookie) ? 'session' : 'token';
};

/** 1 つの操作に、正しい要求と、1 か所だけが悪い要求を送り、応答が合わなかったものを返す */
async function probe(
  { method, operation }: Endpoint,
  known: Record<string, unknown>,
  send: (sent: Sent) => Promise<Answer>,
): Promise<string[]> {
  const { parameters = [], requestBody } = operation;
  const problems: string[] = [];
  const check = async (sent: Sent, mustSucceed = false): Promise<void> => {
    const answer = await send(sent);
    const report = (problem: string) =>
      problems.push(`${sent.label} → ${answer.status} ${problem}`);
    const difference = mismatch(operation, answer);
    if (difference !== null) report(difference);
    if (mustSucceed && answer.status >= 400) report(`正しい値が通らない: ${answer.text}`);
    if (sent.mustRefuse && answer.status < 400) report('対になっていないサロゲートを受け付けた');
  };
  const checkAll = async (inputs: Iterable<Sent>): Promise<void> => {
    // 読むだけの操作は、ほかの要求の影響を受けないので、まとめて送って DB の往復を待つ時間を減らす
    if (method === 'GET') await Promise.all(Array.from(inputs, (sent) => check(sent)));
    else for (const sent of inputs) await check(sent);
  };

  // ここが通らなければ、下の悪い値は別のわけで断られるだけになる
  const variants = Object.entries(requestBody?.content ?? {}).flatMap(([mediaType, { schema }]) =>
    variantsOf(schema).map((one) => ({ mediaType, one })),
  );
  const bodies =
    variants.length > 1
      ? variants.map(({ mediaType, one }) =>
          encodeBody(mediaType, JSON.stringify(sample(one, known))),
        )
      : [undefined];
  for (const body of bodies) await check({ label: '正しい値', body }, true);

  // 選択肢のすべてと、省ける項目の正しい値。ほかの項目と組み合わせて初めて使えるものもあるので、通るとは限らない
  const optional: Sent[] = parameters
    .filter(({ name, in: where }) => where === 'query' && name !== 'cursor')
    .flatMap(({ name, required, schema }) =>
      (schema.enum ?? (required ? [] : [sample(schema, known, name)])).map((value) => ({
        label: `${name}=${value}`,
        query: { [name]: encodeUrl(String(value)) },
      })),
    );
  await checkAll([...optional, ...badInputs(operation, known)]);

  if (parameters.some(({ name }) => name === 'cursor')) {
    // 続きを読む位置は、文書に形がないので、応答から受け取った形ごとに中身を悪い値にする
    const shapes = new Set<string>();
    for (const { query } of [{ query: {} }, ...optional]) {
      const { text } = await send({ label: '', query: { ...query, limit: '1' } });
      const { cursor, nextCursor = cursor } = JSON.parse(text);
      if (!nextCursor) continue;
      const position = JSON.parse(Buffer.from(nextCursor, 'base64url').toString());
      const shape = Array.from(leaves(position), ([at]) => at.join('.')).join();
      if (shapes.has(shape)) continue;
      shapes.add(shape);
      await checkAll(badCursors(position, { ...query, limit: '1' }));
    }
    if (shapes.size === 0) problems.push('続きのある一覧になるだけのデータがない');
  }
  return [...problems, ...usageFailures.splice(0).map((error) => `利用を記録できない: ${error}`)];
}

it('配列の中の組は位置ごとに型を読み、両方の値を一つずつ差し替える', () => {
  const schema: JsonSchema = {
    type: 'array',
    items: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer', minimum: 2 }] },
  };
  const base = sample(schema, {});
  expect(base).toEqual([['a', 2]]);
  const inputs = [...places(schema, base)].map(([at]) => replaced(base, at, 'null'));
  expect(inputs).toEqual(['[null]', '[[null,2]]', '[["a",null]]']);
});

describe.skipIf(!baseUrl)('PostgreSQL で組み立てた API に、悪い値を 1 つずつ送る', () => {
  let testDb: TestDatabase;
  let seed: Awaited<ReturnType<typeof plant>>;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    // イベントの配信は、トランザクションの中から別の接続で読み書きするので、接続を 2 つ以上使う
    const pool = createDb(testDb.url);
    seed = await plant(pool.db, testDb.sql);
    await pool.close();
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  /** 1 つのトランザクションの中で run を呼び、終わったら巻き戻す */
  async function undone(run: (tx: Db) => Promise<void>): Promise<void> {
    const undo = new Error('巻き戻す');
    await testDb.db
      .transaction(async (tx) => {
        await run(tx as unknown as Db);
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
  }

  it.each(endpoints.map((endpoint) => [endpoint.name, endpoint] as const))(
    '%s は、正しい値で成功し、悪い値を文書どおりに断る',
    async (name, endpoint) => {
      const known = seed.knownOf(name);
      const senderTo = (db: Db, done?: () => Promise<unknown>) => {
        const app = createApp(compose(db));
        return async (sent: Sent): Promise<Answer> => {
          const res = await app.request(requestOf(endpoint, known, seed.callers, sent));
          const text = await res.text();
          await done?.();
          return { status: res.status, headers: res.headers, text };
        };
      };
      let problems: string[] = [];
      if (endpoint.method === 'GET') {
        problems = await probe(endpoint, known, senderTo(testDb.db));
      } else {
        await undone(async (tx) => {
          await tx.execute('savepoint planted');
          // 書き込みと失敗を巻き戻し、どの要求も同じデータから始める。送る順番は結果に影響しない
          const undoOne = () => tx.execute('rollback to savepoint planted');
          problems = await probe(endpoint, known, senderTo(tx, undoOne));
        });
      }
      expect(problems).toEqual([]);
    },
  );

  it('ID を大文字で書いても、同じコメントのいいねとして数えて返す', async () => {
    await undone(async (tx) => {
      const app = createApp(compose(tx));
      const send = async (name: string, sent: Partial<Sent> = {}) => {
        const endpoint = endpoints.find((e) => e.name === name);
        if (endpoint === undefined) throw new Error(`${name} がない`);
        const known = seed.knownOf(name);
        const id = String(known.id).toUpperCase();
        const req = requestOf(endpoint, known, seed.callers, {
          label: name,
          path: { id },
          ...sent,
        });
        return (await app.request(req)).json();
      };
      const liked = { count: 1, liked: true };
      expect(await send('PUT /comments/{id}/like')).toEqual(liked);
      const body = JSON.stringify({ body: '直した', baseVersion: 0 });
      expect(await send('PATCH /comments/{id}', { body })).toMatchObject({ likes: liked });
      expect(await send('DELETE /comments/{id}/like')).toEqual({ count: 0, liked: false });
    });
  });

  it('ない「使い方」のページは、決まったコードの 404 で断る', async () => {
    await undone(async (tx) => {
      const app = createApp(compose(tx));
      const read = (slug: string) =>
        app.request(`${API_PREFIX}/manual/${slug}?locale=ja`, { headers: seed.callers.session });
      expect(await (await read('getting-started')).json()).toMatchObject({ title: 'はじめに' });
      const missing = await read('missing');
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ code: 'MANUAL_PAGE_NOT_FOUND' });
    });
  });
});
