import {
  contract,
  OPERATION_REQUEST_INPUT_MAX_KIB,
  type OperationAuth,
  type operationRequest,
  type operationRequestTarget,
  requestableOperation,
} from '@knowledge/contract';
import {
  approveOperationRequest,
  type CurrentOperationRequest,
  cancelOperationRequest,
  createOperationRequest,
  findOperationRequest,
  hasRecentLogin,
  hasScope,
  type OperationOutcome,
  type OperationRequest,
  type Viewer,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { createRouterClient, ORPCError, type Router, type RouterClient } from '@orpc/server';
import { z } from 'zod';
import { digest, requireScope, requireSession, requireToken, signedIn } from './authenticate.js';
import { type AppDeps, os, type RequestContext } from './context.js';

/**
 * トークン（AI エージェントなど）が、トークンではできない操作を本人に依頼し、本人が画面で確かめて実行する流れ。
 * 実行するのは本人のセッションなので、トークンの権限は広がらない。操作の権限・競合・監査も、画面から行ったときと同じ手続きが確かめる
 */

const logger = getLogger(['api']);

type Client = RouterClient<Router<typeof contract, RequestContext>>;
type Operation = z.infer<typeof requestableOperation>;
type Target = z.infer<typeof operationRequestTarget>;

/** 本人に見せる対象のいまの中身 */
interface Review {
  target: Target[];
  /** 変更する操作の、いまの値。入力と同じ形にする */
  current?: Record<string, unknown>;
  /** 本人が確かめた事実。変わっていたら実行せず、確かめ直してもらう。書き出しのように、読むたびに出ないことがあるものは入れない */
  basis: unknown;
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

/** 契約のうち、依頼できる操作の手続き */
const procedureOf = (operation: Operation) => {
  const { meta, route, inputSchema } = (at(contract, operation) as AnyProcedure)['~orpc'];
  return {
    route,
    inputSchema: inputSchema ?? z.object({}),
    writes: route.method !== 'GET',
    recentLogin: 'recentLogin' in meta.auth,
  };
};

const inputJsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;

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
type InputOf<O extends string, At = Client> = O extends `${infer Head}.${infer Rest}`
  ? Head extends keyof At
    ? InputOf<Rest, At[Head]>
    : never
  : O extends keyof At
    ? At[O] extends (...args: infer Args) => unknown
      ? Args[0]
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

const nothing = async (): Promise<Review> => ({ target: [], basis: null });

/** 操作ごとの、本人に見せる対象の読み方。本人の画面で読めるものだけを読む */
const REVIEWS: { [O in Operation]: (api: Client, input: InputOf<O>) => Promise<Review> } = {
  announcement: nothing,
  'auth.logout': nothing,
  'me.avatar.delete': nothing,
  'me.pickNotes': async (api, { noteIds }) => {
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
  'me.tokens.revert': async (api, input) => {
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
  'me.tokens.revoke': async (api, { tokenId }) => {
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
  'me.tokens.writes': async (api, { tokenId }) => {
    const { tokenName } = await api.me.tokens.writes({ tokenId });
    return { target: [row('token', tokenName, tokenId)], basis: tokenName };
  },
  'me.update': async (api, input) => {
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
  'notes.purge': async (api, { params }) => {
    const { notes } = await api.notes.listTrash();
    const note = notes.find(({ id }) => id === params.id);
    if (note === undefined) {
      throw new ORPCError('NOT_FOUND', contract.notes.purge['~orpc'].errorMap.NOT_FOUND);
    }
    return { target: [noteRow('note', note)], basis: [note.title, note.trashGeneration] };
  },
  'notes.takeOver': async (api, { params }) => {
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

/** 本人が確かめた事実を表す印 */
const seenOf = ({ basis }: Review) => digest(JSON.stringify([basis])).toString('base64url');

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

  const review = ({ operation, input }: OperationRequest, session: string) =>
    REVIEWS[operation as Operation](clientOf(session), input as never);

  const toOutput = (
    { request, state }: CurrentOperationRequest,
    viewer: Viewer,
  ): z.input<typeof operationRequest> => {
    const { saved } = request;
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
      result: shown && saved.state === 'succeeded' ? saved.result : null,
      error: shown && saved.state === 'failed' ? saved.error : null,
    };
  };

  /** 入力を確かめる。実行するときも手続きが同じ形で確かめるので、読み替えた値ではなく送られたままを預かる */
  function checkInput(operation: Operation, input: unknown) {
    const { inputSchema } = procedureOf(operation);
    if (Buffer.byteLength(JSON.stringify(input)) > OPERATION_REQUEST_INPUT_MAX_KIB * 1024) {
      throw new ORPCError('BAD_REQUEST', {
        message: `input が大きすぎます（${OPERATION_REQUEST_INPUT_MAX_KIB} KiB まで）`,
      });
    }
    const unknown = unknownFields(inputJsonSchema(inputSchema), input);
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
            const { route, inputSchema, writes, recentLogin } = procedureOf(operation);
            const detail = input.operation !== undefined;
            return {
              operation,
              summary: route.summary ?? '',
              writes,
              recentLogin,
              description: detail ? (route.description ?? null) : null,
              inputSchema: detail ? inputJsonSchema(inputSchema) : null,
            };
          },
        ),
      })),

    create: os.operationRequests.create
      .use(signedIn(deps))
      .use(requireToken)
      .use(requireScope)
      .handler(async ({ context: { viewer }, input: { operation, input = {} }, errors }) => {
        const { inputSchema, writes } = procedureOf(operation);
        if (writes && !hasScope(viewer.scopes, 'notes:write')) {
          throw errors.FORBIDDEN({
            message:
              '書き込む操作を依頼するには、「ノートの読み取り・書き込み・公開」（notes:write）の権限が必要です。',
          });
        }
        const headers = (input as { headers?: Record<string, unknown> } | null)?.headers;
        const { properties } = inputJsonSchema(inputSchema);
        if (
          properties?.headers?.properties?.['if-match'] !== undefined &&
          headers?.['if-match'] === undefined
        ) {
          // 本人に確かめてもらってから 428 で終わらないよう、先に断る
          throw errors.PRECONDITION_REQUIRED();
        }
        checkInput(operation, input);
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
          const read = await review(found.request, context.session);
          return {
            target: read.target,
            current: read.current ?? null,
            seen: seenOf(read),
            error: null,
          };
        } catch (error) {
          if (!(error instanceof ORPCError)) throw error;
          return { target: [], current: null, seen: null, error: toError(error) };
        }
      }),

    approve: os.operationRequests.approve
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const { viewer, session } = context;
        let confirmed: unknown;
        const current = async (request: OperationRequest) => {
          // 実行してから断られると依頼が終わってしまい、ログインし直しても続けられない
          const { recentLogin } = procedureOf(request.operation as Operation);
          if (recentLogin && !(await hasRecentLogin(deps, session))) {
            throw errors.RECENT_LOGIN_REQUIRED();
          }
          try {
            const read = await review(request, session);
            confirmed = read.confirmed;
            return seenOf(read);
          } catch (error) {
            // 確かめたあとに対象がなくなった。画面が読み直すと、わけが出る
            if (error instanceof ORPCError) throw errors.REQUEST_TARGET_CHANGED();
            throw error;
          }
        };
        let secret: string | null = null;
        const run = async (request: OperationRequest): Promise<OperationOutcome> => {
          const { operation } = request;
          try {
            const call = at(clientOf(session, context.resHeaders), operation as Operation) as (
              args: unknown,
            ) => Promise<unknown>;
            const output = await call(confirmed ?? request.input);
            if (output === null || typeof output !== 'object') {
              return { state: 'succeeded', result: output ?? null };
            }
            // 発行した秘密の値は、本人の画面にだけ返し、保存も依頼した側への応答もしない
            const { secret: issued = null, ...result } = output as { secret?: string };
            secret = issued;
            return { state: 'succeeded', result };
          } catch (error) {
            if (error instanceof ORPCError) return { state: 'failed', error: toError(error) };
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
          run,
        });
        if (done === null) throw errors.REQUEST_NOT_FOUND();
        if (done === 'changed') throw errors.REQUEST_TARGET_CHANGED();
        return { request: toOutput(done, viewer), secret };
      }),
  };
}
