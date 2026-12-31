import { createHash } from 'node:crypto';
import {
  contract,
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
  type TokenViewer,
  type Viewer,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { createRouterClient, ORPCError, type Router, type RouterClient } from '@orpc/server';
import { z } from 'zod';
import { requireScope, requireSession, requireToken, signedIn } from './authenticate.js';
import { type AppDeps, os, type RequestContext } from './context.js';

/**
 * トークン（AI エージェントなど）が、トークンではできない操作を本人に依頼し、本人が画面で確かめて実行する流れ。
 * 実行するのは本人のセッションなので、トークンの権限は広がらない。操作の権限・競合・監査も、画面から行ったときと同じ手続きが確かめる
 */

const logger = getLogger(['api']);

type Client = RouterClient<Router<typeof contract, RequestContext>>;
type Operation = z.infer<typeof requestableOperation>;
type Target = z.infer<typeof operationRequestTarget>;

/** 本人に見せる対象のいまの中身。basis は、見せないが変わったら確かめ直すもの */
interface Review {
  target: Target[];
  basis?: unknown;
}

interface AnyProcedure {
  '~orpc': {
    meta: { auth: OperationAuth };
    route: { method?: string; summary?: string; description?: string };
    inputSchema?: z.ZodType;
    errorMap: Record<string, { status?: number; message?: string } | undefined>;
  };
}

/** 契約か API のクライアントを、操作の名前の道でたどる */
const at = (root: unknown, operation: Operation) =>
  operation.split('.').reduce((node, key) => (node as Record<string, unknown>)[key], root);

/** 契約のうち、依頼できる操作の手続き */
const procedureOf = (operation: Operation) => {
  const { meta, route, inputSchema, errorMap } = (at(contract, operation) as AnyProcedure)['~orpc'];
  return {
    route,
    errorMap,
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

/** 契約が決めた、操作のエラー */
const definedError = (operation: Operation, code: string) =>
  new ORPCError(code, procedureOf(operation).errorMap[code]);

const row = (
  field: Target['field'],
  value: string | null,
  ...detail: (string | null)[]
): Target => ({
  field,
  value,
  detail: detail.filter((part) => part).join(' · ') || null,
});

const tokenTarget = async (api: Client, tokenId: string): Promise<Review> => {
  const { tokens, revoked } = await api.me.tokens.list();
  const token = [...tokens, ...revoked].find(({ id }) => id === tokenId);
  if (token === undefined) throw definedError('me.tokens.revoke', 'TOKEN_NOT_FOUND');
  return { target: [row('token', token.name, token.id)], basis: 'revokedAt' in token };
};

const nothing = async (): Promise<Review> => ({ target: [] });

/** 操作ごとの、本人に見せる対象の読み方。本人の画面で読めるものだけを読む */
const REVIEWS: { [O in Operation]: (api: Client, input: InputOf<O>) => Promise<Review> } = {
  announcement: nothing,
  'auth.logout': nothing,
  'me.avatar.delete': nothing,
  'me.pickNotes': async (api, { noteIds }) => ({
    target:
      noteIds.length === 0
        ? [row('pickedNote', null)]
        : await Promise.all(
            noteIds.map(async (id) =>
              row('pickedNote', (await api.notes.get({ id, format: 'none' })).title),
            ),
          ),
  }),
  'me.tokens.create': nothing,
  'me.tokens.list': nothing,
  'me.tokens.revert': async (api, { tokenId, since, selected }) => {
    const { tokenName, notes } = await api.me.tokens.writes({
      tokenId,
      since: since ?? undefined,
    });
    const reverted = notes.filter(
      ({ id, revision, action }) =>
        (action === 'restore' || action === 'trash') &&
        (selected === undefined ||
          selected.some((note) => note.id === id && note.revision === revision)),
    );
    return {
      target: [
        row('token', tokenName, tokenId),
        ...(reverted.length === 0 ? [row('restoredNote', null)] : []),
        ...reverted.map(({ id, title, provisionalTitle, opening, action }) =>
          row(
            action === 'trash' ? 'trashedNote' : 'restoredNote',
            title || provisionalTitle || '',
            opening,
            id,
          ),
        ),
      ],
      basis: reverted.map(({ id, revision }) => [id, revision]),
    };
  },
  'me.tokens.revoke': (api, { tokenId }) => tokenTarget(api, tokenId),
  'me.tokens.writes': (api, { tokenId }) => tokenTarget(api, tokenId),
  'me.update': async (api, input) => {
    const me = await api.me.get();
    const now: Partial<Record<Target['field'], string | null>> = {
      ...(input.displayName !== undefined && { displayName: me.displayName }),
      ...(input.introduction !== undefined && {
        affiliation: me.introduction.affiliation,
        bio: me.introduction.bio,
        interests: me.introduction.interests.join('、'),
      }),
      ...(input.editorMode !== undefined && { editorMode: me.editorMode }),
      ...(input.locale !== undefined && { locale: me.locale }),
    };
    return {
      target: Object.entries(now).map(([field, value]) =>
        row(field as Target['field'], value || null),
      ),
      basis: input.notificationMails && me.notificationMails,
    };
  },
  'notes.purge': async (api, { params }) => {
    const { notes } = await api.notes.listTrash();
    const note = notes.find(({ id }) => id === params.id);
    if (note === undefined) throw definedError('notes.purge', 'NOT_FOUND');
    return {
      target: [row('note', note.title || note.provisionalTitle || '', note.opening, note.id)],
      basis: note.trashGeneration,
    };
  },
  'notes.takeOver': async (api, { params }) => {
    const draft = await api.notes.getDraft({ id: params.id });
    return {
      target: [
        row('note', draft.title),
        ...(draft.editing === null
          ? []
          : [row('editing', draft.editing.editor.displayName, `@${draft.editing.editor.handle}`)]),
      ],
      basis: draft.editing?.generation,
    };
  },
};

/** 本人が見た対象を表す印 */
const seenOf = (review: Review) =>
  createHash('sha256').update(JSON.stringify(review)).digest('base64url');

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
  function validInput(operation: Operation, viewer: TokenViewer, input: unknown): unknown {
    const { inputSchema } = procedureOf(operation);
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
    if (operation === 'me.tokens.create') {
      // 依頼を通して、持っている権限より広いトークンを作らせない
      const { scopes } = input as InputOf<'me.tokens.create'>;
      if (!scopes.every((scope) => hasScope(viewer.scopes, scope))) return null;
    }
    return input;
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
        if (procedureOf(operation).writes && !hasScope(viewer.scopes, 'notes:write')) {
          throw errors.FORBIDDEN({
            message:
              '書き込む操作を依頼するには、「ノートの読み取り・書き込み・公開」（notes:write）の権限が必要です。',
          });
        }
        const headers = (input as { headers?: Record<string, unknown> } | null)?.headers;
        const { properties } = inputJsonSchema(procedureOf(operation).inputSchema);
        if (
          properties?.headers?.properties?.['if-match'] !== undefined &&
          headers?.['if-match'] === undefined
        ) {
          // 本人に確かめてもらってから 428 で終わらないよう、先に断る
          throw errors.PRECONDITION_REQUIRED();
        }
        const valid = validInput(operation, viewer, input);
        if (valid === null) {
          throw errors.FORBIDDEN({
            message: '依頼元のトークンにない権限は、発行するトークンに付けられません。',
          });
        }
        return toOutput(
          await createOperationRequest(deps, viewer, { operation, input: valid }),
          viewer,
        );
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
          const current = await review(found.request, context.session);
          return { target: current.target, seen: seenOf(current), error: null };
        } catch (error) {
          if (!(error instanceof ORPCError)) throw error;
          return { target: [], seen: null, error: toError(error) };
        }
      }),

    approve: os.operationRequests.approve
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const { viewer, session } = context;
        const found = await findOperationRequest(deps, viewer, input.id);
        if (found === null) throw errors.REQUEST_NOT_FOUND();
        const operation = found.request.operation as Operation;
        // 実行してから断られると依頼が終わってしまい、ログインし直しても続けられない
        if (procedureOf(operation).recentLogin && !(await hasRecentLogin(deps, session))) {
          throw errors.RECENT_LOGIN_REQUIRED();
        }
        let secret: string | null = null;
        const run = async (request: OperationRequest): Promise<OperationOutcome> => {
          try {
            const call = at(clientOf(session, context.resHeaders), operation) as (
              args: unknown,
            ) => Promise<unknown>;
            const output = await call(request.input);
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
          current: async (request) => seenOf(await review(request, session)),
          run,
        });
        if (done === null) throw errors.REQUEST_NOT_FOUND();
        if (done === 'changed') throw errors.REQUEST_TARGET_CHANGED();
        return { request: toOutput(done, viewer), secret };
      }),
  };
}
