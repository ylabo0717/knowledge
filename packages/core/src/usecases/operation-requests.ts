import {
  canReadDraft,
  type DraftHead,
  type SessionViewer,
  type TokenViewer,
  type Viewer,
} from '../domain/note.js';
import {
  OPERATION_REQUEST_KEPT_MS,
  OPERATION_REQUEST_TTL_MS,
  OPERATION_REQUESTS_PER_TOKEN,
  type OperationOutcome,
  type OperationRequest,
  type OperationRequestState,
  operationRequestState,
  type WaitingOperationRequest,
} from '../domain/operation-request.js';
import type {
  ApiTokenRepository,
  Clock,
  OperationRequestRepository,
  User,
} from '../ports/index.js';
import { usableUntil } from './tokens.js';

interface Deps {
  operationRequests: OperationRequestRepository;
  clock: Clock;
}

/** いまの状態を付けた依頼 */
export interface CurrentOperationRequest {
  request: OperationRequest;
  state: OperationRequestState;
}

const current = (
  { clock }: Pick<Deps, 'clock'>,
  request: OperationRequest | null,
): CurrentOperationRequest | null =>
  request && { request, state: operationRequestState(request, clock.now()) };

/** 依頼を預かる。同じトークンの同じ依頼がまだ待っていれば、それを返す（送り直しで、本人に 2 回確かめさせない）。このトークンの依頼が多すぎれば null */
export async function createOperationRequest(
  deps: Deps & { tokens: Pick<ApiTokenRepository, 'listActive'> },
  viewer: TokenViewer,
  { operation, input }: Pick<OperationRequest, 'operation' | 'input'>,
): Promise<CurrentOperationRequest | null> {
  const request = await deps.operationRequests.create(
    {
      userId: viewer.userId,
      tokenId: viewer.tokenId,
      operation,
      input,
      createdAt: deps.clock.now(),
      expiresAt: await usableUntil(deps, viewer, OPERATION_REQUEST_TTL_MS),
    },
    OPERATION_REQUESTS_PER_TOKEN,
  );
  return current(deps, request);
}

/** viewer が見てよい依頼を探す。ないか、ほかの人のものなら null */
export async function findOperationRequest(
  deps: Deps,
  viewer: Viewer,
  id: string,
): Promise<CurrentOperationRequest | null> {
  return current(deps, await deps.operationRequests.find(viewer.userId, id));
}

/** 一度に見せる、待っている依頼の数 */
const WAITING_LIMIT = 100;

/**
 * 本人がまだ実行していない、期限の切れていない依頼。新しい順。見せるのは本人の画面だけで、トークンには渡さない。
 * ノートの操作には、どのノートかを付ける（同じ AI が何件も公開を頼むと、操作と期限だけでは見分けられない）。
 * 本人のものでも共同編集しているものでもないノートは、あることも知らせないので null にする
 */
export async function listWaitingRequests(
  {
    operationRequests,
    clock,
    notes,
  }: Deps & {
    notes: { findDraftHead(id: string): Promise<DraftHead | null> };
  },
  viewer: SessionViewer,
): Promise<(WaitingOperationRequest & { note: Pick<DraftHead, 'number' | 'title'> | null })[]> {
  const waiting = await operationRequests.listWaiting(viewer.userId, clock.now(), WAITING_LIMIT);
  return Promise.all(
    waiting.map(async (request) => {
      const { operation, targetId } = request;
      const note =
        operation.startsWith('notes.') && targetId !== null
          ? await notes.findDraftHead(targetId)
          : null;
      // 完全に削除する依頼の対象は、持ち主だけが読めるゴミ箱のノート
      const shown = note !== null && (note.ownerId === viewer.userId || canReadDraft(note, viewer));
      return { ...request, note: shown ? { number: note.number, title: note.title } : null };
    }),
  );
}

/**
 * まだ実行していない依頼を取り消し、いまの状態を返す。もう実行したものは変えない。
 * トークンが取り消せるのは、自分が出した依頼だけ。ほかは null
 */
export async function cancelOperationRequest(
  deps: Deps,
  viewer: Viewer,
  id: string,
): Promise<CurrentOperationRequest | null> {
  const found = await findOperationRequest(deps, viewer, id);
  if (found === null) return null;
  if (viewer.kind === 'token' && viewer.tokenId !== found.request.token.id) return null;
  if (found.state !== 'pending') return found;
  return current(deps, await deps.operationRequests.cancel(id));
}

/**
 * 本人が確かめた依頼を 1 回だけ実行し、実行したあとの依頼を返す。もう終わっているか、期限が切れていれば、実行せずにいまの状態を返す。
 * 対象のいまの中身が、本人が見たもの（seen）と違えば、実行せずに changed を返す（依頼は待っているまま）。
 * 権限と競合は、実行する操作そのものが、画面から行ったときと同じに確かめる
 */
export async function approveOperationRequest(
  deps: Deps,
  viewer: SessionViewer,
  id: string,
  seen: string,
  operation: {
    /** 対象のいまの中身を表す印 */
    current: (request: OperationRequest) => Promise<string>;
    run: (request: OperationRequest) => Promise<OperationOutcome>;
  },
): Promise<CurrentOperationRequest | 'changed' | null> {
  const found = await findOperationRequest(deps, viewer, id);
  if (found === null || found.state !== 'pending') return found;
  if ((await operation.current(found.request)) !== seen) return 'changed';
  // 二重に押しても、ほかのタブで取り消しても、始められるのは 1 回だけ
  const start = await deps.operationRequests.start(id, deps.clock.now());
  if (!start?.started) return current(deps, start && start.request);
  const saved = await operation.run(start.request);
  await deps.operationRequests.finish(id, saved);
  // 読み直すと、実行が長引いて掃除（OPERATION_REQUEST_KEPT_MS）のあとになったときに、したことも発行した値も本人に返せない
  return current(deps, { ...start.request, saved });
}

/**
 * 本人が実行した依頼と、その人のいまのログインと同じ権限。書き出したファイルのように、結果をあとから受け取るのに使う。
 * 受け取れるのは、依頼したトークンだけで、依頼を残しておく時間（OPERATION_REQUEST_KEPT_MS）の間だけ。
 * 掃除はときどきしか動かないので、消えたかではなく時刻で決める。実行していないか、本人がもういなければ null
 */
export async function findApprovedRequest(
  deps: Deps & { users: { findById(id: string): Promise<Pick<User, 'id' | 'role'> | null> } },
  viewer: TokenViewer,
  id: string,
): Promise<{ request: OperationRequest; owner: SessionViewer } | null> {
  const found = await findOperationRequest(deps, viewer, id);
  if (found?.state !== 'succeeded' || found.request.token.id !== viewer.tokenId) return null;
  const keptUntil = found.request.createdAt.getTime() + OPERATION_REQUEST_KEPT_MS;
  if (deps.clock.now().getTime() >= keptUntil) return null;
  const user = await deps.users.findById(viewer.userId);
  return (
    user && {
      request: found.request,
      owner: { kind: 'session', userId: user.id, role: user.role },
    }
  );
}
