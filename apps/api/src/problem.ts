import type { JSONSchema } from '@orpc/openapi';
import type { ORPCError } from '@orpc/server';

/**
 * エラーの応答を RFC 9457（application/problem+json）の形にする。
 * type は種類ごとの説明ページを用意していないので about:blank とし、機械が見分けるための
 * エラーの種類は拡張のメンバー code に入れる（oRPC の契約に定義したエラーの名前と同じ）。
 */

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export interface Problem {
  type: 'about:blank';
  title: string;
  status: number;
  code: string;
  data?: unknown;
}

export function toProblem(
  error: Pick<ORPCError<string, unknown>, 'code' | 'status' | 'message'> & { data?: unknown },
): Problem {
  return {
    type: 'about:blank',
    title: error.message,
    status: error.status,
    code: error.code,
    ...(error.data === undefined ? {} : { data: error.data }),
  };
}

export function problemResponse(problem: Problem): Response {
  return new Response(JSON.stringify(problem), {
    status: problem.status,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE },
  });
}

/** OpenAPI の仕様書に載せるエラーの形。契約に定義したエラーごとに code と data の型を示す */
export function problemJsonSchema(
  definedErrors: [
    code: string,
    defaultMessage: string,
    dataRequired: boolean,
    dataSchema: JSONSchema,
  ][],
  status: number,
): JSONSchema {
  const base = {
    type: { const: 'about:blank' },
    title: { type: 'string' },
    status: { const: status },
  };
  return {
    // 契約に定義したエラーは、最後の「そのほかのエラー」の形にも合う。1 つだけに合うことを求める oneOf にはできない
    anyOf: [
      ...definedErrors.map(([code, message, dataRequired, dataSchema]) => ({
        type: 'object',
        properties: {
          ...base,
          title: { type: 'string', default: message },
          code: { const: code },
          data: dataSchema,
        },
        required: ['type', 'title', 'status', 'code', ...(dataRequired ? ['data'] : [])],
      })),
      {
        type: 'object',
        properties: { ...base, code: { type: 'string' }, data: {} },
        required: ['type', 'title', 'status', 'code'],
      },
    ],
  };
}
