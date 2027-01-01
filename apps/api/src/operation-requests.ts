import { isDeepStrictEqual } from 'node:util';
import {
  AVATAR_MAX_BYTES,
  announcementSettings,
  contract,
  loginSettings,
  loginSettingsInput,
  mailSettings,
  mailSettingsInput,
  mailTextsInput,
  nothingToRetry,
  OPERATION_REQUEST_INPUT_MAX_KIB,
  type OperationAuth,
  type operationRequest,
  type operationRequestReview,
  type operationRequestTarget,
  ownExportInput,
  ownNotesZip,
  ownRequestInputs,
  requestableOperation,
  semanticSearchSettings,
  siteGuideInput,
  siteSettings,
  ssoSettings,
  ssoSettingsInput,
  toStorableText,
  usageRecordSettings,
  webhookUrl,
} from '@knowledge/contract';
import {
  approveOperationRequest,
  type CurrentOperationRequest,
  cancelOperationRequest,
  createOperationRequest,
  type DiffLine,
  findOperationRequest,
  findOwnSelection,
  getDraft,
  getDraftRelations,
  getRevision,
  hasRecentLogin,
  hasScope,
  isAdmin,
  isClean,
  isImageType,
  lineDiff,
  listWaitingRequests,
  mailPasswordNeed,
  type NextAudience,
  type NoteDraft,
  type OperationOutcome,
  type OperationRequest,
  peekNoteAsAdmin,
  readAttachment,
  type SecretNeed,
  type SecretsToConfirm,
  type SessionViewer,
  secretsToPublish,
  secretsToWiden,
  selectedBooks,
  selectedNotes,
  ssoSecretNeed,
  type Viewer,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { createRouterClient, ORPCError, type Router, type RouterClient } from '@orpc/server';
import { z } from 'zod';
import { digest, requireScope, requireSession, requireToken, signedIn } from './authenticate.js';
import { API_PREFIX, type AppDeps, os, type RequestContext } from './context.js';
import { exportVersions } from './notes-zip.js';
import { documented } from './openapi.js';
import { streamOf } from './stream.js';

/**
 * トークン（AI エージェントなど）が、トークンではできない操作を本人に依頼し、本人が画面で確かめて実行する流れ。
 * 実行するのは本人のセッションなので、トークンの権限は広がらない。操作の権限・競合・監査も、画面から行ったときと同じ手続きが確かめる
 */

const logger = getLogger(['api']);

type Client = RouterClient<Router<typeof contract, RequestContext>>;
type Operation = z.infer<typeof requestableOperation>;
type Target = z.infer<typeof operationRequestTarget>;
type SecretInput = NonNullable<z.infer<typeof operationRequestReview>['secretInput']>;

/** 本人に見せる対象のいまの中身 */
interface Review {
  target: Target[];
  /** 変更する操作の、いまの値。入力と同じ形にする */
  current?: Record<string, unknown>;
  /** 本人が確かめた事実。変わっていたら実行せず、確かめ直してもらう。書き出しのように、読むたびに出ないことがあるものは入れない */
  basis: unknown;
  /** 長い文章の、いまの値からの行ごとの差分。求めるのに手間がかかるので、見せるときだけ呼ぶ。全文を並べても、どこが変わるかを確かめられない */
  diffs?: () => Record<string, DiffLine[]>;
  /** ほかの人に見せる操作の、見せる内容の秘密情報の検査の結果 */
  secrets?: SecretsToConfirm;
  /** 本人に画面で入力してもらう秘密の値（契約の writeOnly の項目） */
  secretInput?: SecretInput | null;
  /** 確かめたものだけを対象にする入力。依頼の入力が、実行するまでに増えたものまで対象にするときに決める */
  confirmed?: unknown;
}

interface AnyProcedure {
  '~orpc': {
    meta: { auth: OperationAuth };
    route: { method?: string; summary?: string; description?: string };
    inputSchema?: z.ZodType;
  };
}

/** 契約か API のクライアントを、操作の名前の道でたどる */
const at = (root: unknown, operation: Operation) =>
  operation.split('.').reduce((node, key) => (node as Record<string, unknown>)[key], root);

const PUBLISH_NOTE =
  'トークンでそのまま呼べる操作だが、秘密情報の可能性がある文字列で断られた（422 SECRETS_REFUSED）ときに依頼する。見つかった文字列は画面で本人に見せるので、confirmSecrets は送らなくてよい。';

const ZIP_NOTE =
  '本人が許可すると result.path が返るので、create_download_url（POST /download-urls）の path に渡して、依頼から 2 時間以内に ZIP を受け取る。';

/** 契約の手続きと違うところ（入力は ownRequestInputs）。note は、説明に足す依頼のしかた。
 * accepted は、受け付けるだけで終わる操作の結果に足す、できたかの確かめ方。できたと受け取らせないために返す
 */
const DIFFERENCES: {
  [O in Operation]?: { writes?: false; note?: string; accepted?: string };
} = {
  'me.avatar.set': {
    note: '依頼では、file の代わりに、アップロードした画像の attachmentId を渡す。',
  },
  'me.exportZip': {
    writes: false,
    note: `依頼では、フォームではなく JSON で渡す。${ZIP_NOTE}`,
  },
  'admin.deliveries.retry': {
    accepted:
      '数秒待ってから admin.deliveries.get を依頼し、failed にこの ID がなければ、また失敗してはいない。pending が 0 なら配り終えている（ほかのイベントも数えるので、0 でなくても終わっていることがある。failed に並ぶのは 100 件まで）。',
  },
  'admin.semanticIndex.retry': {
    accepted:
      '1 分ほど待ってから admin.semanticIndex.get を依頼し、failed にこの ID がなければ、また失敗してはいない。pending が 0 なら作り終えている（ほかのノートも数えるので、0 でなくても終わっていることがある。failed に並ぶのは 100 件まで）。',
  },
  'admin.webhooks.retry': {
    // 送り終えるまで lastError は前の失敗のまま。1 回にかかるのは長くて WEBHOOK_TIMEOUT_MS
    accepted:
      '15 秒ほど待ってから admin.webhooks.list を依頼し、lastError が null なら届いている。null でなくても、nextAttemptAt が過ぎた時刻なら、まだ送り終えていない（lastError は前の失敗）。先の時刻なら、また失敗している。',
  },
  // ほかのサイトから監査ログに書かせないために POST なだけで、読む操作
  'admin.notes.get': { writes: false },
  // 設定や文面を本文で送るために POST なだけで、何も変えず、メールも送らない
  'admin.mailTemplates.preview': { writes: false },
  'admin.semanticSearchSettings.check': { writes: false },
  'admin.ssoSettings.check': { writes: false },
  'admin.users.transferNotes': {
    note: '依頼では、expected を省くと、引き継げるノートと公開中の本をすべて引き継ぐ。本人が画面で確かめたものから増えも減りもしていないときだけ実行する。',
  },
  'notes.exportZip': { note: ZIP_NOTE },
  'notes.addReader': { note: PUBLISH_NOTE },
  'notes.changeVisibility': { note: PUBLISH_NOTE },
  'notes.publish': { note: PUBLISH_NOTE },
};

const SECRET_NOTE = (path: string[]) =>
  `${path.join('.')} は依頼に入れられない。必要なら、本人が実行する画面で入力する。`;

/** args の path に値を入れる。path の途中がなければ、使わない値なので何もしない */
function withSecret(args: unknown, path: string[], value: string) {
  const copy = structuredClone(args);
  const name = path.at(-1) as string;
  const parent = path
    .slice(0, -1)
    .reduce((node, key) => (node as Record<string, unknown> | undefined)?.[key], copy);
  if (parent) (parent as Record<string, unknown>)[name] = value;
  return copy;
}

/** 契約のうち、依頼できる操作の手続き */
const procedureOf = (operation: Operation) => {
  const { meta, route, inputSchema } = (at(documented, operation) as AnyProcedure)['~orpc'];
  const differs = DIFFERENCES[operation];
  const own: Partial<Record<Operation, z.ZodType>> = ownRequestInputs;
  return {
    route,
    description: [differs?.note, route.description].filter((text) => text).join('\n\n') || null,
    inputSchema: own[operation] ?? inputSchema ?? z.object({}),
    writes: differs?.writes ?? route.method !== 'GET',
    recentLogin: 'recentLogin' in meta.auth,
    adminOnly: meta.auth.kind === 'admin',
  };
};

/**
 * 依頼の input の形と、契約が秘密とした値（writeOnly）の場所。秘密の値を依頼に入れると、AI のモデルと、預かった依頼に残る。
 * 依頼ではその項目をないものとして断り、本人が実行する画面で入力してもらう
 */
function inputForm(inputSchema: z.ZodType) {
  const schema = z.toJSONSchema(inputSchema, {
    io: 'input',
    unrepresentable: 'any',
  }) as JsonSchema;
  return { secret: takeSecret(schema), schema };
}

/** schema から秘密の値の項目を取り除き、その場所を返す。1 つの操作に 1 つまで */
function takeSecret({ properties = {} }: JsonSchema): string[] | null {
  for (const [name, child] of Object.entries(properties)) {
    if (child.writeOnly) {
      delete properties[name];
      return [name];
    }
    const inner = takeSecret(child);
    if (inner) return [name, ...inner];
  }
  return null;
}

interface JsonSchema {
  [key: string]: unknown;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
}

/** schema にない項目の場所。読み捨てて依頼すると、頼んだ側は送った値で確かめてもらえると思い込む */
function unknownFields(schema: JsonSchema, value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => unknownFields(schema.items ?? {}, item, `${path}[${i}]`));
  }
  if (value === null || typeof value !== 'object') return [];
  const { properties } =
    [schema, ...(schema.anyOf ?? [])].find((candidate) => candidate.properties) ?? {};
  if (properties === undefined) return [];
  return Object.entries(value).flatMap(([name, child]) => {
    const at = path === '' ? name : `${path}.${name}`;
    const known = Object.hasOwn(properties, name) ? properties[name] : undefined;
    return known === undefined ? [at] : unknownFields(known, child, at);
  });
}

/** 操作の入力の形。検証は依頼を受けたときに済んでいる */
type InputOf<O extends string> = O extends keyof typeof ownRequestInputs
  ? z.input<(typeof ownRequestInputs)[O]>
  : InputAt<O, typeof documented>;
type InputAt<O extends string, At> = O extends `${infer Head}.${infer Rest}`
  ? Head extends keyof At
    ? InputAt<Rest, At[Head]>
    : never
  : O extends keyof At
    ? At[O] extends { '~orpc': { inputSchema?: infer Schema } }
      ? Schema extends z.ZodType
        ? z.input<Schema>
        : undefined
      : never
    : never;

const row = (
  field: Target['field'],
  value: string | null,
  ...detail: (string | null)[]
): Target => ({
  field,
  value,
  detail: detail.filter((part) => part).join(' · ') || null,
});

/** 名前のないノートでも見分けられるよう、書き出しと ID を添える */
const noteRow = (
  field: Target['field'],
  note: { id: string; title: string; provisionalTitle?: string | null; opening?: string | null },
) => row(field, note.title || note.provisionalTitle || '', note.opening ?? null, note.id);

/** まとめて戻すときにノートごとにすることの、見せ方 */
const REVERTS = {
  restore: 'restoredNote',
  trash: 'trashedNote',
  republish: 'republishNote',
  keep: 'keptNote',
} as const;

/** 関係の種類ごとの、相手のノートの見せ方 */
const RELATED = {
  exception_to: 'exceptedNote',
  supplements: 'supplementedNote',
  depends_on: 'requiredNote',
  resolves: 'resolvedNote',
} as const;

const nothing = async (): Promise<Review> => ({ target: [], basis: null });

/** アイコンにする画像。替えるときと同じ種類と大きさかを、本人に見せる前に確かめる */
async function avatarImage(api: Client, id: string) {
  const image = await api.attachments.get({ id });
  const { PAYLOAD_TOO_LARGE, UNSUPPORTED_MEDIA_TYPE } = contract.me.avatar.set['~orpc'].errorMap;
  if (!isImageType(image.contentType)) {
    throw new ORPCError('UNSUPPORTED_MEDIA_TYPE', UNSUPPORTED_MEDIA_TYPE);
  }
  if (image.size > AVATAR_MAX_BYTES) throw new ORPCError('PAYLOAD_TOO_LARGE', PAYLOAD_TOO_LARGE);
  return image;
}

interface Reviewing {
  api: Client;
  deps: AppDeps;
  viewer: SessionViewer;
}

async function draftOf({ deps, viewer }: Reviewing, id: string): Promise<NoteDraft> {
  const draft = await getDraft(deps, viewer, id);
  if (draft === null) {
    throw new ORPCError('NOT_FOUND', contract.notes.getDraft['~orpc'].errorMap.NOT_FOUND);
  }
  return draft;
}

/** 警告を見せたときだけ、本人が確かめたことにする。見せていなければ、操作そのものが調べて止める */
const confirmation = (secrets: SecretsToConfirm | null) => ({
  confirmSecrets: secrets !== null && !isClean(secrets),
});

const handles = (people: { handle: string }[]) => people.map(({ handle }) => handle);

/** ノートを見せる相手の、いまの設定。変える操作に添えると、違っていれば何も変えない */
const audienceOf = ({ visibility, readers, coEditors }: NoteDraft) => ({
  visibility,
  readers: handles(readers),
  coEditors: handles(coEditors),
});

/** 非公開にすると外れる共同編集者 */
const removedCoEditors = ({ coEditors }: NoteDraft, next: NextAudience | undefined) =>
  next?.visibility === 'private'
    ? coEditors.map(({ displayName, handle }) => row('removedCoEditor', displayName, `@${handle}`))
    : [];

/** 公開すると関係が変わるなら、公開したあとの関係。公開すると、相手のノートにも出る */
async function changedRelations(
  deps: AppDeps,
  viewer: Viewer,
  { id, relationsChanged }: NoteDraft,
): Promise<Target[]> {
  if (!relationsChanged) return [];
  const read = await getDraftRelations(deps, viewer, id);
  if (read.kind !== 'found') {
    const { errorMap } = contract.notes.publish['~orpc'];
    // 見出しを取り出せない本文は、公開しても同じ理由で断られる
    throw read.kind === 'too_complex'
      ? new ORPCError('BODY_TOO_COMPLEX', errorMap.BODY_TOO_COMPLEX)
      : new ORPCError('NOT_FOUND', errorMap.NOT_FOUND);
  }
  if (read.relations.length === 0) return [row('relations', null)];
  return read.relations.map(({ relation: { kind, condition }, target }) => ({
    ...row(RELATED[kind], target?.note.title ?? null, condition),
    ...(target && { page: `/notes/${target.note.id}` }),
  }));
}

/** 公開範囲か読める人を next に変える操作で、本人に見せるもの。新しく読めるのは公開中の版なので、下書きではなくその版を見せる */
async function sharing(id: string, next: NextAudience, reviewing: Reviewing) {
  const { deps, viewer } = reviewing;
  const draft = await draftOf(reviewing, id);
  const number = draft.publishedRevision;
  const published = number === null ? null : await getRevision(deps, viewer, id, number, null);
  const secrets = await secretsToWiden(deps, viewer, draft, next);
  const audience = audienceOf(draft);
  const { title } = published?.revision ?? draft;
  return {
    target: {
      ...noteRow('note', { id, title }),
      page: published === null ? `/notes/${id}/edit` : `/notes/${id}/revisions/${number}`,
    },
    draft,
    audience,
    ...(secrets && { secrets }),
    basis: [audience, number, title, secrets?.findings],
    confirmation: confirmation(secrets),
  };
}

/** 操作の対象のユーザー。状態も照合するので、確かめたあとに役割や有効・無効が変わっていれば、確かめ直してもらう */
async function userTarget({ deps }: Reviewing, id: string) {
  const user = await deps.users.findById(id);
  if (user === null) {
    const { USER_NOT_FOUND } = contract.admin.users.update['~orpc'].errorMap;
    throw new ORPCError('USER_NOT_FOUND', USER_NOT_FOUND);
  }
  const { handle, displayName, email, role, disabled, pending } = user;
  return {
    user,
    // いまの状態も見せる。もう無効な人を無効にするような、意味のない依頼に気づけるようにする
    target: [
      row('user', displayName, `@${handle} · ${email}`),
      row('userState', disabled ? 'disabled' : pending ? 'pending' : 'active'),
    ],
    basis: [id, handle, displayName, email, role, disabled, pending],
  };
}

const userReview = async ({ id }: { id: string }, reviewing: Reviewing): Promise<Review> => {
  const { target, basis } = await userTarget(reviewing, id);
  return { target, basis };
};

/** 引き継ぐノートと本。見せたものだけを引き継ぐよう、件数と選択をいまの対象から作り直す */
async function transferReview(
  input: InputOf<'admin.users.transferNotes'>,
  reviewing: Reviewing,
): Promise<Review> {
  const { errorMap } = contract.admin.users.transferNotes['~orpc'];
  const { deps, api } = reviewing;
  const [from, [recipient], preview] = await Promise.all([
    userTarget(reviewing, input.id),
    deps.users.findActiveByHandles([input.to]),
    api.admin.users.transferPreview({ id: input.id }),
  ]);
  if (recipient === undefined) {
    throw new ORPCError('NEW_OWNER_NOT_FOUND', errorMap.NEW_OWNER_NOT_FOUND);
  }
  const to = await userTarget(reviewing, recipient.userId);
  const { expected } = input;
  const notes = selectedNotes(preview.notes, expected);
  const books = expected ? selectedBooks(preview.publicBooks, expected) : preview.publicBooks;
  if (notes === null || books === null) {
    throw new ORPCError('TRANSFER_CHANGED', errorMap.TRANSFER_CHANGED);
  }
  const counts = {
    count: notes.length,
    changed: notes.filter(({ changed }) => changed).length,
    books: books.length,
  };
  if (
    expected &&
    (expected.count !== counts.count ||
      expected.changed !== counts.changed ||
      expected.books !== counts.books)
  ) {
    throw new ORPCError('TRANSFER_CHANGED', errorMap.TRANSFER_CHANGED);
  }
  const selection = expected?.selection ?? {
    noteNumbers: notes.map(({ number }) => number),
    bookIds: books.map(({ id }) => id),
    totalNotes: preview.count,
    totalBooks: preview.books,
  };
  const some = notes.length + books.length > 0;
  return {
    target: [
      ...from.target,
      row('newOwner', to.user.displayName, `@${to.user.handle} · ${to.user.email}`),
      // 題を読むと監査ログに残すノートは、番号だけで見せる
      ...notes.map(({ number, title }) =>
        row('transferredNote', title ?? `#${number}`, title === null ? null : `#${number}`),
      ),
      ...(notes.length === 0 ? [row('transferredNote', null)] : []),
      ...books.map(({ id, title }) => row('transferredBook', title, id)),
    ],
    basis: [from.basis, to.basis, preview],
    confirmed: {
      ...input,
      expected: { ...counts, ...((expected?.selection || some) && { selection }) },
    },
  };
}

/** 設定を変える操作の確認。shape にある項目のいまの値を並べ、確かめたあとに設定が変われば確かめ直してもらう */
function settingsReview(
  shape: z.ZodType<Record<string, unknown>>,
  now: Record<string, unknown>,
  next?: Record<string, unknown>,
): Review {
  requireEditable(now, next);
  return { target: [], current: shape.parse(now), basis: now };
}

/**
 * 環境変数で決めた設定は、変えることも、ほかの値で試すこともできない。本人が実行する前に知らせる。
 * 項目ごとに環境変数で決められる設定（ログイン）では、next がその項目を変えるときだけ断る
 */
function requireEditable(
  { managedByEnv, ...now }: Record<string, unknown>,
  next: Record<string, unknown> = {},
) {
  const managed = Array.isArray(managedByEnv)
    ? managedByEnv.some((key) => JSON.stringify(next[key]) !== JSON.stringify(now[key]))
    : managedByEnv;
  if (managed !== true) return;
  throw new ORPCError(
    'SETTING_MANAGED_BY_ENV',
    contract.admin.mailSettings.update['~orpc'].errorMap.SETTING_MANAGED_BY_ENV,
  );
}

/** 設定を試す操作の確認。draft があればそれを（画面には依頼の内容として出る）、なければいまの設定のつなぐ先を見せる */
function trialReview(
  now: { managedByEnv: boolean },
  draft: unknown,
  server: string,
  ...target: Target[]
): Review {
  if (draft !== undefined) requireEditable(now);
  return {
    target: [...target, ...(draft === undefined ? [row('server', server || null)] : [])],
    basis: [now, target],
  };
}

const secretInput = (name: SecretInput['name'], need: SecretNeed) =>
  need === 'none' ? null : { name, required: need === 'required' };

/** 対象を ID だけで持つノート。題を読むと監査ログに残すノートは番号で、もうないノートは ID で見せる */
async function adminNoteRow({ deps, viewer }: Reviewing, id: string): Promise<Target> {
  const note = await peekNoteAsAdmin(deps, viewer, id);
  return note === null ? row('note', id) : { ...peekedRow(id, note), page: `/admin/notes/${id}` };
}
const peekedRow = (id: string, { title, number }: { title: string | null; number: number }) =>
  row('note', title ?? `#${number}`, id);

/**
 * 失敗した一覧から、やり直すものを選ぶ。自動ではやり直さないもの（隔離）だけをやり直せる。
 * ほかはやり直しても何も起きないのに成功と返るので、本人が実行する前に知らせる。
 * 一覧は隔離したものを先に 100 件まで返す。載り切らない隔離があれば、見つからなくても断らずに null を返す
 */
function findQuarantined<T extends { nextAttemptAt: string | null }>(
  { failed, quarantined }: { failed: T[]; quarantined: number },
  isTarget: (one: T) => boolean,
): T | null {
  const listed = failed.filter(({ nextAttemptAt }) => nextAttemptAt === null);
  const found = listed.find(isTarget);
  if (!found && listed.length >= quarantined) throw noRetry();
  return found ?? null;
}
const noRetry = () => new ORPCError(nothingToRetry.code, nothingToRetry);

/** 使い始めた人のトップに出すものを、題と、開いて確かめるページで見せる */
async function startHereRow(
  api: Client,
  chosen: z.infer<typeof siteGuideInput>['startHere'],
): Promise<Target> {
  if (chosen === null) return row('startHere', null);
  const { kind, id } = chosen;
  const opened = await (kind === 'note'
    ? api.notes.get({ id, format: 'none' })
    : api.books.get({ id }));
  return { ...noteRow('startHere', opened), page: `/${kind}s/${id}` };
}

async function findWebhook({ api }: Reviewing, id: string) {
  const { webhooks } = await api.admin.webhooks.list();
  const webhook = webhooks.find((one) => one.id === id);
  if (webhook === undefined) {
    const { WEBHOOK_NOT_FOUND } = contract.admin.webhooks.retry['~orpc'].errorMap;
    throw new ORPCError('WEBHOOK_NOT_FOUND', WEBHOOK_NOT_FOUND);
  }
  return webhook;
}
/**
 * 同じ URL を 2 つ登録できるので、追加した日時と最後に届いた日時で見分ける。
 * 届いた日時は届くたびに変わるので、basis には入れない
 */
const webhookTarget = ({
  url,
  createdAt,
  lastDeliveredAt,
}: Awaited<ReturnType<typeof findWebhook>>): Review => ({
  target: [
    row('webhook', url),
    row('webhookAdded', createdAt),
    row('lastDelivered', lastDeliveredAt),
  ],
  basis: url,
});
const webhookReview = async ({ id }: { id: string }, reviewing: Reviewing) =>
  webhookTarget(await findWebhook(reviewing, id));

/** 操作ごとの、本人に見せる対象の読み方。本人の画面で読めるものだけを読む */
const REVIEWS: {
  [O in Operation]: (input: InputOf<O>, reviewing: Reviewing) => Promise<Review>;
} = {
  'admin.announcement.get': nothing,
  'admin.announcement.update': async (_, { api }) =>
    settingsReview(announcementSettings, await api.admin.announcement.get()),
  'admin.attachments.usage': nothing,
  'admin.auditLogs': nothing,
  'admin.deliveries.get': nothing,
  'admin.deliveries.retry': async ({ id }, reviewing) => {
    const found = findQuarantined(
      await reviewing.api.admin.deliveries.get(),
      (event) => event.id === id,
    );
    // 画面には、依頼の ID だけが出る
    if (found === null) return { target: [], basis: id };
    const { type, target } = found;
    return {
      target: [
        row('event', type),
        target.kind === 'note'
          ? await adminNoteRow(reviewing, target.id)
          : row(target.kind, target.id),
      ],
      basis: [type, target],
    };
  },
  'admin.loginSettings.get': nothing,
  'admin.loginSettings.update': async (input, { api }) =>
    settingsReview(
      loginSettings,
      await api.admin.loginSettings.get(),
      loginSettingsInput.parse(input),
    ),
  'admin.mailSettings.get': nothing,
  'admin.mailSettings.test': async ({ settings }, { api, deps, viewer }) => {
    const [now, user] = await Promise.all([
      api.admin.mailSettings.get(),
      deps.users.findById(viewer.userId),
    ]);
    const server = now.host && `${now.host}:${now.port}`;
    return {
      ...trialReview(now, settings, server, row('mailTo', user?.email ?? null)),
      secretInput:
        settings &&
        secretInput('password', mailPasswordNeed(now, mailSettingsInput.parse(settings))),
    };
  },
  'admin.mailSettings.update': async (input, { api }) => {
    const now = await api.admin.mailSettings.get();
    const need = mailPasswordNeed(now, mailSettingsInput.parse(input));
    return { ...settingsReview(mailSettings, now), secretInput: secretInput('password', need) };
  },
  'admin.mailTemplates.list': nothing,
  'admin.mailTemplates.preview': nothing,
  'admin.mailTemplates.update': async (input, { api }) => {
    const { templates } = await api.admin.mailTemplates.list();
    const { ja, en } = templates.find(({ kind }) => kind === input.kind) as (typeof templates)[0];
    const next = mailTextsInput.parse(input);
    return {
      target: [],
      current: { ja: { subject: ja.subject }, en: { subject: en.subject } },
      diffs: () => ({
        'ja.text': lineDiff(ja.text, next.ja.text),
        'en.text': lineDiff(en.text, next.en.text),
      }),
      basis: [ja, en],
    };
  },
  'admin.notes.get': async ({ id }, { deps, viewer }) => {
    const note = await peekNoteAsAdmin(deps, viewer, id);
    if (note === null) {
      throw new ORPCError('NOT_FOUND', contract.admin.notes.get['~orpc'].errorMap.NOT_FOUND);
    }
    const { number, title, owner, revision } = note;
    return {
      target: [peekedRow(id, note), row('noteOwner', owner.displayName, `@${owner.handle}`)],
      basis: [number, title, owner.id, revision],
    };
  },
  'admin.semanticIndex.get': nothing,
  'admin.semanticIndex.retry': async ({ id }, reviewing) => {
    const [index, note] = await Promise.all([
      reviewing.api.admin.semanticIndex.get(),
      adminNoteRow(reviewing, id),
    ]);
    if (!index.configured) {
      const { SEMANTIC_SEARCH_NOT_CONFIGURED } =
        contract.admin.semanticSearchSettings.check['~orpc'].errorMap;
      throw new ORPCError('SEMANTIC_SEARCH_NOT_CONFIGURED', SEMANTIC_SEARCH_NOT_CONFIGURED);
    }
    findQuarantined(index, ({ noteId }) => noteId === id);
    return { target: [note], basis: id };
  },
  'admin.semanticSearchSettings.check': async ({ settings }, { api }) => {
    const now = await api.admin.semanticSearchSettings.get();
    return trialReview(now, settings, now.url);
  },
  'admin.semanticSearchSettings.get': nothing,
  'admin.semanticSearchSettings.update': async (_, { api }) =>
    settingsReview(semanticSearchSettings, await api.admin.semanticSearchSettings.get()),
  'admin.settings.get': nothing,
  'admin.settings.update': async (_, { api }) =>
    settingsReview(siteSettings, await api.admin.settings.get()),
  'admin.siteGuide.get': nothing,
  'admin.siteGuide.update': async (input, { api }) => {
    const { ja, en, startHere, startHereTitle } = await api.admin.siteGuide.get();
    const next = siteGuideInput.parse(input);
    return {
      // 変えないときは、あとで読めなくなったものでも案内の文を直せるよう、開かない
      target: isDeepStrictEqual(startHere, next.startHere)
        ? startHere === null
          ? []
          : [row('startHere', startHereTitle, startHere.id)]
        : [await startHereRow(api, next.startHere)],
      diffs: () => ({ ja: lineDiff(ja, next.ja), en: lineDiff(en, next.en) }),
      basis: [ja, en, startHere],
    };
  },
  'admin.ssoSettings.check': async ({ settings }, { api }) => {
    const now = await api.admin.ssoSettings.get();
    return {
      ...trialReview(now, settings, now.issuer),
      secretInput:
        settings &&
        secretInput('clientSecret', ssoSecretNeed(now, ssoSettingsInput.parse(settings))),
    };
  },
  'admin.ssoSettings.get': nothing,
  'admin.ssoSettings.update': async (input, { api }) => {
    const now = await api.admin.ssoSettings.get();
    const need = ssoSecretNeed(now, ssoSettingsInput.parse(input));
    return { ...settingsReview(ssoSettings, now), secretInput: secretInput('clientSecret', need) };
  },
  'admin.usageRecords.get': nothing,
  'admin.usageRecords.update': async (_, { api }) =>
    settingsReview(usageRecordSettings, await api.admin.usageRecords.get()),
  'admin.users.approve': userReview,
  'admin.users.disable': userReview,
  'admin.users.enable': userReview,
  'admin.users.list': nothing,
  'admin.users.reject': userReview,
  'admin.users.revokeAccess': userReview,
  'admin.users.transferNotes': transferReview,
  'admin.users.transferPreview': userReview,
  'admin.users.update': async ({ id }, reviewing) => {
    const { user, target, basis } = await userTarget(reviewing, id);
    return { target, current: { role: user.role }, basis };
  },
  'admin.version': nothing,
  'admin.webhooks.create': async (sent, { deps }) => {
    // 預かった入力は送られたままなので、見た目と違うホストに送る書き方がある。登録する形にそろえて見せる
    const url = webhookUrl.parse(sent.url);
    if (!deps.outbound.allows(url)) {
      const { HOST_NOT_ALLOWED } = contract.admin.webhooks.create['~orpc'].errorMap;
      throw new ORPCError('HOST_NOT_ALLOWED', HOST_NOT_ALLOWED);
    }
    return { target: [row('webhook', url)], basis: url };
  },
  'admin.webhooks.delete': webhookReview,
  'admin.webhooks.list': nothing,
  'admin.webhooks.retry': async ({ id }, reviewing) => {
    const webhook = await findWebhook(reviewing, id);
    if (webhook.nextAttemptAt === null) throw noRetry();
    return webhookTarget(webhook);
  },
  'admin.webhooks.rotateSecret': webhookReview,
  announcement: nothing,
  'auth.logout': nothing,
  'me.avatar.delete': nothing,
  'me.avatar.set': async ({ attachmentId }, { api }) => {
    const { id, filename, url } = await avatarImage(api, attachmentId);
    return { target: [{ ...row('newAvatar', filename), image: url }], basis: id };
  },
  'me.exportZip': async (sent, { deps, viewer }) => {
    // 預かった入力は送られたままなので、ID の大文字と小文字をそろえる
    const input = ownExportInput.parse(sent);
    if (input.mode === 'all') return nothing();
    const { errorMap } = ownNotesZip['~orpc'];
    const notes = await findOwnSelection(deps, viewer.userId, input.id, exportVersions(input));
    if (notes === null) throw new ORPCError('NOT_FOUND', errorMap.NOT_FOUND);
    if (notes === 'changed') throw new ORPCError('CONFLICT', errorMap.CONFLICT);
    return {
      target: notes.map((note) => noteRow('note', note)),
      basis: notes.map(({ id, title }) => [id, title]),
    };
  },
  'me.pickNotes': async ({ noteIds }, { api }) => {
    const { handle } = await api.me.get();
    const [{ pickedNotes }, picked] = await Promise.all([
      api.users.get({ handle }),
      Promise.all(noteIds.map((id) => api.notes.get({ id, format: 'none' }))),
    ]);
    const rows = (field: Target['field'], notes: { id: string; title: string }[]) =>
      notes.length === 0 ? [row(field, null)] : notes.map((note) => noteRow(field, note));
    return {
      target: [...rows('currentPickedNote', pickedNotes), ...rows('pickedNote', picked)],
      basis: [pickedNotes, picked].map((notes) => notes.map(({ id, title }) => [id, title])),
      // 依頼したときの並びを元にすると、あとから足したノートと合わさって、見せた並びと違うものになる
      confirmed: { baseNoteIds: pickedNotes.map(({ id }) => id), noteIds },
    };
  },
  'me.tokens.create': nothing,
  'me.tokens.list': nothing,
  'me.tokens.revert': async (input, { api }) => {
    const { tokenId, since, selected } = input;
    const { tokenName, notes } = await api.me.tokens.writes({
      tokenId,
      since: since ?? undefined,
    });
    const written = notes.filter(
      ({ id, revision }) =>
        selected === undefined ||
        selected.some((note) => note.id === id && note.revision === revision),
    );
    return {
      target: [
        row('token', tokenName, tokenId),
        ...(written.length === 0 ? [row('restoredNote', null)] : []),
        // 同じ見出しの下にまとまるよう、することの順に並べる
        ...Object.entries(REVERTS).flatMap(([action, field]) =>
          written.filter((note) => note.action === action).map((note) => noteRow(field, note)),
        ),
      ],
      basis: [
        tokenName,
        written.map(({ id, title, revision, action }) => [id, title, revision, action]),
      ],
      confirmed: { ...input, selected: written.map(({ id, revision }) => ({ id, revision })) },
    };
  },
  'me.tokens.revoke': async ({ tokenId }, { api }) => {
    const { tokens, revoked } = await api.me.tokens.list();
    const token = [...tokens, ...revoked].find(({ id }) => id === tokenId);
    if (token === undefined) {
      throw new ORPCError(
        'TOKEN_NOT_FOUND',
        contract.me.tokens.revoke['~orpc'].errorMap.TOKEN_NOT_FOUND,
      );
    }
    return {
      target: [row('token', token.name, token.id)],
      basis: [token.name, 'revokedAt' in token],
    };
  },
  'me.tokens.writes': async ({ tokenId }, { api }) => {
    const { tokenName } = await api.me.tokens.writes({ tokenId });
    return { target: [row('token', tokenName, tokenId)], basis: tokenName };
  },
  'me.update': async (input, { api }) => {
    const me = await api.me.get();
    const { displayName, editorMode, locale, notificationMails } = me;
    const { affiliation, bio, interests } = me.introduction;
    const now = {
      displayName,
      introduction: { affiliation, bio, interests },
      editorMode,
      locale,
    };
    const current = {
      ...Object.fromEntries(Object.entries(now).filter(([name]) => Object.hasOwn(input, name))),
      ...(input.notificationMails && {
        // 送った種類だけを変えるので、いまの値も送った種類だけを見せる
        notificationMails: Object.fromEntries(
          Object.entries(notificationMails).filter(([kind]) =>
            Object.hasOwn(input.notificationMails ?? {}, kind),
          ),
        ),
      }),
    };
    return { target: [], current, basis: current };
  },
  'notes.addReader': async (input, reviewing) => {
    const next = { visibility: 'restricted' as const, readers: [input.handle] };
    const [{ target, secrets, basis, confirmation }, reader] = await Promise.all([
      sharing(input.id, next, reviewing),
      reviewing.api.users.get({ handle: input.handle }),
    ]);
    return {
      target: [target, row('reader', reader.displayName, `@${reader.handle}`)],
      ...(secrets && { secrets }),
      basis: [basis, reader.id],
      confirmed: { ...input, ...confirmation },
    };
  },
  'notes.changeVisibility': async (input, reviewing) => {
    const shared = await sharing(input.id, input, reviewing);
    const { target, draft, audience, secrets, basis, confirmation } = shared;
    const { visibility, readers } = audience;
    // 指定した人だけのままで readers を省けば、いまの人が残る。なくなるようには見せない
    const keeps = input.visibility === 'restricted' && input.readers === undefined;
    return {
      target: [target, ...removedCoEditors(draft, input)],
      current: { visibility, ...(!keeps && { readers }) },
      ...(secrets && { secrets }),
      basis,
      confirmed: { ...input, confirmed: audience, ...confirmation },
    };
  },
  'notes.exportZip': nothing,
  'notes.publish': async (input, reviewing) => {
    const { deps, viewer } = reviewing;
    const draft = await draftOf(reviewing, input.params.id);
    const { audience } = input.body;
    const secrets = await secretsToPublish(deps, viewer, draft, audience);
    const { coEditors } = audienceOf(draft);
    return {
      target: [
        { ...noteRow('note', draft), page: `/notes/${draft.id}/edit` },
        ...removedCoEditors(draft, audience),
        ...(await changedRelations(deps, viewer, draft)),
      ],
      secrets,
      basis: [draft.version, draft.title, coEditors, secrets?.findings],
      confirmed: {
        ...input,
        body: {
          ...input.body,
          coEditors,
          relationIds: draft.relations.map(({ id }) => id),
          ...confirmation(secrets),
        },
      },
    };
  },
  'notes.purge': async ({ params }, { api }) => {
    const { notes } = await api.notes.listTrash();
    const note = notes.find(({ id }) => id === params.id);
    if (note === undefined) {
      throw new ORPCError('NOT_FOUND', contract.notes.purge['~orpc'].errorMap.NOT_FOUND);
    }
    return { target: [noteRow('note', note)], basis: [note.title, note.trashGeneration] };
  },
  'notes.takeOver': async ({ params }, { api }) => {
    const { id, title, editing } = await api.notes.getDraft({ id: params.id });
    return {
      target: [
        noteRow('note', { id, title }),
        editing === null
          ? row('editing', null)
          : row('editing', editing.editor.displayName, `@${editing.editor.handle}`),
      ],
      basis: [title, editing?.generation],
    };
  },
};

/** 書き出しは大きいので、実行では許すだけにする。依頼したトークンが、一時 URL で受け取るときに作る（downloads.ts） */
const allowFile = async (_: unknown, { id }: { id: string }) => ({
  path: `${API_PREFIX}/operation-requests/${id}/file`,
});

/** 手続きをそのまま呼ぶのと違う実行のしかた */
const RUNS: {
  [O in Operation]?: (input: InputOf<O>, running: Reviewing & { id: string }) => Promise<unknown>;
} = {
  'admin.webhooks.rotateSecret': async (input, { api }) => {
    // URL には受け取る側の合言葉が入ることがある。頼まれたのは値の交換だけなので、依頼した側に渡さない
    const { webhook: _, ...rotated } = await api.admin.webhooks.rotateSecret(input);
    return rotated;
  },
  'me.avatar.set': async ({ headers, attachmentId }, { api, deps, viewer }) => {
    const found = await readAttachment(deps, viewer, attachmentId);
    if (found === null) {
      throw new ORPCError(
        'ATTACHMENT_NOT_FOUND',
        contract.attachments.get['~orpc'].errorMap.ATTACHMENT_NOT_FOUND,
      );
    }
    const bytes = await new Response(streamOf(found.body.pieces())).arrayBuffer();
    return api.me.avatar.set({
      headers,
      body: { file: new File([bytes], found.attachment.filename) },
    });
  },
  'me.exportZip': allowFile,
  'notes.exportZip': allowFile,
};

/** 本人が確かめた事実を表す印 */
const seenOf = ({ basis }: Review) => digest(JSON.stringify([basis])).toString('base64url');

/** 結果は DB に残す。つないだ先のサーバーの返事などに混じる、保存できない文字を除く */
const storable = <T>(outcome: T): T =>
  JSON.parse(JSON.stringify(outcome), (_, value) =>
    typeof value === 'string' ? toStorableText(value) : value,
  );

const toError = ({ code, message, data }: ORPCError<string, unknown>) => ({
  code,
  message,
  ...(data !== undefined && { data }),
});

export function operationRequestsRouter(
  deps: AppDeps,
  router: () => Router<typeof contract, RequestContext>,
) {
  /** 本人のセッションで、画面から呼んだのと同じに手続きを呼ぶ。resHeaders を渡すと、ログアウトのように Cookie を変える操作の応答がブラウザーに届く */
  const clientOf = (session: string, resHeaders?: Headers): Client =>
    createRouterClient(router(), {
      context: {
        authorization: undefined,
        session,
        loginChallenge: undefined,
        writer: undefined,
        entry: 'api',
        resHeaders,
      },
    });

  const review = async (
    { operation, input }: OperationRequest,
    session: string,
    viewer: SessionViewer,
  ) => {
    // 管理者でなくなっていれば、対象も見せず、実行もしない
    if (procedureOf(operation as Operation).adminOnly && !isAdmin(viewer)) {
      throw new ORPCError('FORBIDDEN', contract.admin.users.list['~orpc'].errorMap.FORBIDDEN);
    }
    return REVIEWS[operation as Operation](input as never, {
      api: clientOf(session),
      deps,
      viewer,
    });
  };

  const toOutput = async (
    { request, state }: CurrentOperationRequest,
    viewer: Viewer,
  ): Promise<z.input<typeof operationRequest>> => {
    const { saved } = request;
    // 管理者でなくなった人には、実行したときの結果も、断られたわけも渡さない
    const allowed =
      !procedureOf(request.operation as Operation).adminOnly ||
      (await deps.users.findById(viewer.userId))?.role === 'admin';
    // 同じ人のほかのトークンは、依頼したトークンより権限が狭いことがある
    const shown = viewer.kind === 'session' || viewer.tokenId === request.token.id;
    return {
      id: request.id,
      operation: request.operation as Operation,
      tokenName: request.token.name,
      state,
      url: `${deps.webOrigin}/requests/${request.id}`,
      createdAt: request.createdAt.toISOString(),
      expiresAt: request.expiresAt.toISOString(),
      input: shown ? request.input : null,
      result: shown && allowed && saved.state === 'succeeded' ? saved.result : null,
      error: shown && allowed && saved.state === 'failed' ? saved.error : null,
    };
  };

  /** 入力を確かめる。実行するときも手続きが同じ形で確かめるので、読み替えた値ではなく送られたままを預かる */
  function checkInput(
    operation: Operation,
    inputSchema: z.ZodType,
    { schema, secret }: ReturnType<typeof inputForm>,
    input: unknown,
  ) {
    if (Buffer.byteLength(JSON.stringify(input)) > OPERATION_REQUEST_INPUT_MAX_KIB * 1024) {
      throw new ORPCError('BAD_REQUEST', {
        message: `input が大きすぎます（${OPERATION_REQUEST_INPUT_MAX_KIB} KiB まで）`,
      });
    }
    const unknown = unknownFields(schema, input);
    if (secret && unknown.includes(secret.join('.'))) {
      throw new ORPCError('BAD_REQUEST', { message: SECRET_NOTE(secret) });
    }
    if (unknown.length > 0) {
      throw new ORPCError('BAD_REQUEST', {
        message: `${operation} の input にない項目です: ${unknown.join('、')}`,
      });
    }
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) {
      throw new ORPCError('BAD_REQUEST', {
        message: `${operation} の input の形が正しくありません`,
        data: { issues: parsed.error.issues },
      });
    }
  }

  return {
    operations: os.operationRequests.operations
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ input }) => ({
        operations: (input.operation ? [input.operation] : requestableOperation.options).map(
          (operation) => {
            const { route, description, inputSchema, writes, recentLogin, adminOnly } =
              procedureOf(operation);
            const form = input.operation === undefined ? null : inputForm(inputSchema);
            const note = form?.secret && SECRET_NOTE(form.secret);
            return {
              operation,
              summary: route.summary ?? '',
              writes,
              recentLogin,
              adminOnly,
              description:
                form && ([note, description].filter((text) => text).join('\n\n') || null),
              inputSchema: form?.schema ?? null,
            };
          },
        ),
      })),

    waiting: os.operationRequests.waiting
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context }) => ({
        requests: (await listWaitingRequests(deps, context.viewer))
          .map(({ id, operation, token, expiresAt, note }) => ({
            id,
            operation: operation as Operation,
            tokenName: token.name,
            expiresAt: expiresAt.toISOString(),
            note,
          }))
          // 管理者でなくなった人には実行できない（review が断る）ので、待っているものに数えない
          .filter(({ operation }) => isAdmin(context.viewer) || !procedureOf(operation).adminOnly),
      })),

    create: os.operationRequests.create
      .use(signedIn(deps))
      .use(requireToken)
      .use(requireScope)
      .handler(async ({ context: { viewer }, input: { operation, input = {} }, errors }) => {
        const { inputSchema, writes, adminOnly } = procedureOf(operation);
        if (adminOnly && (await deps.users.findById(viewer.userId))?.role !== 'admin') {
          throw errors.FORBIDDEN({ message: 'この操作を依頼できるのは管理者だけです。' });
        }
        if (writes && !hasScope(viewer.scopes, 'notes:write')) {
          throw errors.FORBIDDEN({
            message:
              '書き込む操作を依頼するには、「ノートの読み取り・書き込み・公開」（notes:write）の権限が必要です。',
          });
        }
        const headers = (input as { headers?: Record<string, unknown> } | null)?.headers;
        const form = inputForm(inputSchema);
        if (
          form.schema.properties?.headers?.properties?.['if-match'] !== undefined &&
          headers?.['if-match'] === undefined
        ) {
          // 本人に確かめてもらってから 428 で終わらないよう、先に断る
          throw errors.PRECONDITION_REQUIRED();
        }
        checkInput(operation, inputSchema, form, input);
        if (operation === 'me.tokens.create') {
          // 依頼を通して、持っている権限より広いトークンを作らせない
          const { scopes } = input as InputOf<'me.tokens.create'>;
          if (!scopes.every((scope) => hasScope(viewer.scopes, scope))) {
            throw errors.FORBIDDEN({
              message: '依頼元のトークンにない権限は、発行するトークンに付けられません。',
            });
          }
        }
        const created = await createOperationRequest(deps, viewer, { operation, input });
        if (created === null) throw errors.TOO_MANY_OPERATION_REQUESTS();
        return toOutput(created, viewer);
      }),

    get: os.operationRequests.get
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const found = await findOperationRequest(deps, viewer, input.id);
        if (found === null) throw errors.REQUEST_NOT_FOUND();
        return toOutput(found, viewer);
      }),

    cancel: os.operationRequests.cancel
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const found = await cancelOperationRequest(deps, viewer, input.id);
        if (found === null) throw errors.REQUEST_NOT_FOUND();
        return toOutput(found, viewer);
      }),

    review: os.operationRequests.review
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const found = await findOperationRequest(deps, context.viewer, input.id);
        if (found === null) throw errors.REQUEST_NOT_FOUND();
        try {
          const read = await review(found.request, context.session, context.viewer);
          const { inputSchema } = procedureOf(found.request.operation as Operation);
          return {
            target: read.target,
            current: read.current ?? null,
            // 送られたままの書き方で比べると、変わらない項目まで変わるように見える
            next: read.current ? inputSchema.parse(found.request.input) : null,
            diffs: read.diffs?.() ?? null,
            secrets: read.secrets ?? null,
            secretInput: read.secretInput ?? null,
            seen: seenOf(read),
            error: null,
          };
        } catch (error) {
          if (!(error instanceof ORPCError)) throw error;
          return {
            target: [],
            current: null,
            next: null,
            diffs: null,
            secrets: null,
            secretInput: null,
            seen: null,
            error: toError(error),
          };
        }
      }),

    approve: os.operationRequests.approve
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const { viewer, session } = context;
        let confirmed: unknown;
        const withTyped = ({ operation }: OperationRequest, args: unknown) => {
          const { secret } = inputForm(procedureOf(operation as Operation).inputSchema);
          return secret && input.secretInput ? withSecret(args, secret, input.secretInput) : args;
        };
        const usableSecret = (request: OperationRequest, { required }: SecretInput) =>
          input.secretInput === undefined
            ? !required
            : procedureOf(request.operation as Operation).inputSchema.safeParse(
                withTyped(request, request.input),
              ).success;
        const current = async (request: OperationRequest) => {
          // 実行してから断られると依頼が終わってしまい、ログインし直しても続けられない
          const { recentLogin } = procedureOf(request.operation as Operation);
          if (recentLogin && !(await hasRecentLogin(deps, session))) {
            throw errors.RECENT_LOGIN_REQUIRED();
          }
          let read: Review;
          try {
            read = await review(request, session, viewer);
            confirmed = read.confirmed;
          } catch (error) {
            // 確かめたあとに対象がなくなった。画面が読み直すと、わけが出る
            if (error instanceof ORPCError) throw errors.REQUEST_TARGET_CHANGED();
            throw error;
          }
          const seen = seenOf(read);
          // 空白だけのシークレットのように、入力しても使えない値で実行すると、断られて依頼が終わってしまう
          if (seen === input.seen && read.secretInput && !usableSecret(request, read.secretInput)) {
            throw read.secretInput.name === 'password'
              ? errors.MAIL_PASSWORD_REQUIRED()
              : errors.SSO_SECRET_REQUIRED();
          }
          return seen;
        };
        let secret: string | null = null;
        const run = async (request: OperationRequest): Promise<OperationOutcome> => {
          const { operation } = request;
          try {
            const api = clientOf(session, context.resHeaders);
            const args = withTyped(request, confirmed ?? request.input);
            const own = RUNS[operation as Operation];
            const output = own
              ? await own(args as never, { api, deps, viewer, id: request.id })
              : await (at(api, operation as Operation) as (args: unknown) => Promise<unknown>)(
                  args,
                );
            if (output === null || typeof output !== 'object') {
              const accepted = DIFFERENCES[operation as Operation]?.accepted;
              const note = accepted && `まだやり直していない。${accepted}`;
              return { state: 'succeeded', result: note ? { accepted: true, note } : null };
            }
            // 発行した秘密の値は、本人の画面にだけ返し、保存も依頼した側への応答もしない
            const { secret: issued = null, ...result } = output as { secret?: string };
            secret = issued;
            return { state: 'succeeded', result };
          } catch (error) {
            if (error instanceof ORPCError) {
              const { data, ...reason } = toError(error);
              // 管理者が許したのは変更だけなので、競合に添えるいまの設定は、依頼した側に渡さず保存もしない
              const { adminOnly } = procedureOf(operation as Operation);
              const hidden = adminOnly && error.code === 'CONFLICT';
              return {
                state: 'failed',
                error: hidden || data === undefined ? reason : { ...reason, data },
              };
            }
            logger.error('依頼された {operation} で想定外のエラー', { operation, error });
            return {
              state: 'failed',
              error: {
                code: 'INTERNAL_SERVER_ERROR',
                message: 'サーバーで問題が起き、実行できたかどうかを確認できませんでした。',
              },
            };
          }
        };
        const done = await approveOperationRequest(deps, viewer, input.id, input.seen, {
          current,
          run: async (request) => storable(await run(request)),
        });
        if (done === null) throw errors.REQUEST_NOT_FOUND();
        if (done === 'changed') throw errors.REQUEST_TARGET_CHANGED();
        return { request: await toOutput(done, viewer), secret };
      }),
  };
}
