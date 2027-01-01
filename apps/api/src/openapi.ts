import { WEBHOOK_TIMEOUT_MS } from '@knowledge/adapters';
import {
  contract,
  downloadFromUrl,
  noteMarkdown,
  notesZip,
  type OperationAuth,
  ownNotesZip,
  tooManyRequests,
  tooManyWaiting,
} from '@knowledge/contract';
import { WEBHOOK_RETRY_LAST_MINUTES, WEBHOOK_RETRY_MINUTES } from '@knowledge/core';
import { type OpenAPI, OpenAPIGenerator } from '@orpc/openapi';
import { traverseContractProcedures } from '@orpc/server';
import { ZodToJsonSchemaConverter } from '@orpc/zod/zod4';
import { SESSION_COOKIE } from './authenticate.js';
import { PROBLEM_CONTENT_TYPE, problemJsonSchema } from './problem.js';

const openApiGenerator = new OpenAPIGenerator({
  schemaConverters: [new ZodToJsonSchemaConverter()],
});

/** 仕様書に載せる操作。Markdown と ZIP を返すルートは手続きではないが、同じ URL の下で外部に出しているので足す */
export const documented = {
  ...contract,
  downloadFromUrl,
  notes: { ...contract.notes, getMarkdown: noteMarkdown, exportZip: notesZip },
  me: { ...contract.me, exportZip: ownNotesZip },
};

/** OpenAPI 3.1 では、oauth2 でない方式の security の値にも、要る役割（ここではスコープ）の名前を並べてよい */
const securitySchemes = {
  bearerAuth: {
    type: 'http',
    scheme: 'bearer',
    description:
      'API トークン。security の値は要るスコープで、空ならスコープによらずどのトークンでもよい。notes:write は notes:draft を、notes:draft は notes:read を含む。notes:suggest は notes:read を含み、ほかのどれにも含まれない。usage:read は持ち主がいまも管理者のときだけ使える。足りなければ 403',
  },
  sessionCookie: {
    type: 'apiKey',
    in: 'cookie',
    name: SESSION_COOKIE,
    description:
      '画面のログインのセッション（POST /auth/login が返す Cookie）。security の値の admin は、管理者のセッションが要ること。Authorization: Bearer も付けると Cookie は見ない。本文がないかフォームの POST は、API と同じオリジンからの要求（Sec-Fetch-Site か Origin で確かめる）だけを受け付ける',
  },
} satisfies Record<string, OpenAPI.SecuritySchemeObject>;

type SecurityRequirement = { [scheme in keyof typeof securitySchemes]?: string[] };

/** knowledge の部品（画面サーバーと、書き手の PC でレビューの結果を待つプログラム）だけが使う操作の認証。外のシステムに約束しないので載せない */
type InternalAuth = Extract<OperationAuth, { kind: 'webServer' | 'reviewGrant' }>;
const isInternal = (auth: OperationAuth): auth is InternalAuth =>
  auth.kind === 'webServer' || auth.kind === 'reviewGrant';

/** 並びのどれか 1 つを満たせばよい。認証の要らない操作は空にする */
function securityOf(auth: Exclude<OperationAuth, InternalAuth>): SecurityRequirement[] {
  switch (auth.kind) {
    case 'none':
      return [];
    case 'signedIn':
      return [{ bearerAuth: auth.scope === null ? [] : [auth.scope] }, { sessionCookie: [] }];
    case 'token':
      return [{ bearerAuth: [auth.scope] }];
    case 'session':
      return [{ sessionCookie: [] }];
    case 'admin':
      return [{ sessionCookie: ['admin'] }];
    case 'adminOrToken':
      return [{ bearerAuth: [auth.scope] }, { sessionCookie: ['admin'] }];
  }
}

/** 生成した操作のうち、実際の API に合わせて直すところ。生成器は $ref を使わない */
interface GeneratedOperation {
  security?: SecurityRequirement[];
  parameters?: OpenAPI.ParameterObject[];
  requestBody?: OpenAPI.RequestBodyObject;
  responses: Record<string, OpenAPI.ResponseObject>;
}

/** 契約に定義したエラーのない状態の応答 */
const problem = (status: number): OpenAPI.ResponseObject => ({
  description: String(status),
  content: { [PROBLEM_CONTENT_TYPE]: { schema: problemJsonSchema([], status) as object } },
});

/** 生成器が契約の型からは分からず、実際の API と違えて書くところを直す */
function matchActualApi({ parameters = [], requestBody, responses }: GeneratedOperation) {
  for (const parameter of parameters) {
    // 省くと 400 ではなく 428 で知らせるために、契約では省略を許している
    if (parameter.name === 'if-match' && responses['428']) parameter.required = true;
    // 配列は ids[]=…&ids[]=… で受ける。ids=… が 1 つだけだと文字列と読んで 400 になる
    if (parameter.in === 'query' && parameter.schema && 'items' in parameter.schema) {
      Object.assign(parameter, { name: `${parameter.name}[]`, style: 'form', explode: true });
    }
  }
  // 入力の検証と本文の上限は、どの操作でも共通の処理が断るので、契約のエラーには並ばない
  if (parameters.length > 0 || requestBody) responses['400'] ??= problem(400);
  if (requestBody) responses['413'] ??= problem(413);
  // 要求の多すぎも、手続きに届く前に断る。Cookie かトークンが付いていれば、認証の要らない操作でも数える
  // ログインの操作は、試行回数の上限の 429 を契約に持つので、その本文の形は残す
  responses['429'] = {
    ...(responses['429'] ?? problem(429)),
    description: `${tooManyRequests.message}\n${tooManyWaiting.message}`,
    headers: { 'Retry-After': { schema: { type: 'integer' } } },
  };
  // ファイルは JSON では受け取れない
  if (requestBody?.content['multipart/form-data']) delete requestBody.content['application/json'];
  for (const [status, response] of Object.entries(responses)) {
    // 204 は本文がない。契約の出力（z.void()）から、生成器は JSON の本文があるように書く
    if (status === '204') delete response.content;
    const json = response.content?.['application/json'];
    if (Number(status) >= 400 && json) response.content = { [PROBLEM_CONTENT_TYPE]: json };
    if (status === '401') {
      response.headers = { 'WWW-Authenticate': { schema: { type: 'string', enum: ['Bearer'] } } };
    }
  }
}

/** API を使う外のシステムに約束することのうち、1 つの操作の説明に収まらないもの */
const DESCRIPTION = `画面・AI エージェント・ほかのシステムが共通に使う API。

## 互換性

パスの \`v1\` は API の版。互換性を壊す変更は、\`v2\` を並行して用意してから行う。最初のリリースより前は、\`v1\` のまま変えることがある。

## Webhook

送り先は管理者が登録する（\`POST /admin/webhooks\`）。ノートに変更があると、\`{"type":"notes.changed","at":"<送った日時>"}\` を JSON で \`POST\` する。知らせるのは変更があったことだけで、題・本文・ID は入れない。非公開のノートの変更でも送るので、\`GET /changes\` を読んでも何も増えていないことがある。

送り方は公開の仕様 Standard Webhooks に従うので、その仕様のライブラリで署名を確かめられる。

- \`webhook-id\`: 知らせの ID。送り直しでは、その間に新しい変更がなければ同じ
- \`webhook-timestamp\`: 送った時刻（UNIX 時間の秒）
- \`webhook-signature\`: \`v1,\` に続けて、\`<webhook-id>.<webhook-timestamp>.<本文>\` の HMAC-SHA256 を Base64 にしたもの。鍵を交換してからしばらくは、前の鍵で作ったものも空白で区切って並ぶので、どれか 1 つが合えばよい。鍵は、登録したときと交換したとき（\`POST /admin/webhooks/{id}/rotate-secret\`）に一度だけ返す \`whsec_…\` の \`whsec_\` を除いた部分を Base64 で戻した 32 バイト

受け取る側は、次のようにする。

1. 署名を計算し直して比べ、\`webhook-timestamp\` がいまから 5 分より離れていれば捨てる。写し取った要求を送り直されるのを防ぐため
2. すぐ 2xx を返す。${WEBHOOK_TIMEOUT_MS / 1000} 秒のうちに返らないか、2xx のほか（転送も）なら失敗とみなし、${WEBHOOK_RETRY_MINUTES.join('・')} 分後、その後は ${WEBHOOK_RETRY_LAST_MINUTES} 分おきに送り直す
3. 覚えておいた \`cursor\` から、\`hasMore\` が false になるまで \`GET /changes\` を読む
4. 1 時間に 1 回など、間をあけて \`GET /changes\` を読みに行く。長く止まっていた間の変更も拾える`;

/** GET /openapi.json で返す API の仕様書。契約から作る。serverUrl は操作のパスの前に付く URL */
export async function generateOpenApi(serverUrl: string) {
  const authOf = (procedure: { '~orpc': { meta: { auth: OperationAuth } } }) =>
    procedure['~orpc'].meta.auth;
  const doc = await openApiGenerator.generate(documented, {
    info: { title: 'knowledge API', version: '0.1.0', description: DESCRIPTION },
    servers: [{ url: serverUrl }],
    components: { securitySchemes },
    customErrorResponseBodySchema: problemJsonSchema,
    filter: ({ contract: procedure }) => !isInternal(authOf(procedure)),
  });
  const operations = doc.paths as Record<string, Record<string, GeneratedOperation>>;
  traverseContractProcedures({ path: [], router: documented }, ({ contract: procedure }) => {
    const auth = authOf(procedure);
    const { method = '', path = '' } = procedure['~orpc'].route;
    const operation = operations[path]?.[method.toLowerCase()];
    if (isInternal(auth) || operation === undefined) return;
    operation.security = securityOf(auth);
    if (path === ownNotesZip['~orpc'].route.path && operation.requestBody) {
      const json = operation.requestBody.content['application/json'];
      if (json) operation.requestBody.content = { 'application/x-www-form-urlencoded': json };
    }
    matchActualApi(operation);
  });
  return doc;
}
