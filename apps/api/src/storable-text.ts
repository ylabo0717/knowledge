import { UNSTORABLE_TEXT } from '@knowledge/contract';
import { type MiddlewareNextFn, ORPCError } from '@orpc/server';
import type { MiddlewareHandler } from 'hono';
import { problemResponse, toProblem } from './problem.js';

/**
 * 保存できない文字（契約の UNSTORABLE_TEXT）が入った入力を、どの操作でも 400 で断る。
 * 契約の文字列ごとに検査を付けると付け忘れるので、入口でまとめて確かめる。
 * REST と MCP の手続きは storableInput、手続きにしない Hono のルートは storableUrl が確かめる
 */

const MESSAGE =
  '保存できない文字（NUL か、絵文字などが途中で切れた文字）が入っています。取り除いて送り直してください';

/** 入力の検証の誤りと同じ形の、誤りの場所と理由 */
interface Issue {
  path: (string | number)[];
  message: string;
}

/** 値の中の文字列（ファイルは名前）を調べ、保存できない文字が入っている場所を返す */
export function unstorableIssues(value: unknown, path: Issue['path'] = []): Issue[] {
  if (typeof value === 'string') {
    return value.search(UNSTORABLE_TEXT) === -1 ? [] : [{ path, message: MESSAGE }];
  }
  if (value instanceof File) return unstorableIssues(value.name, [...path, 'name']);
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => unstorableIssues(item, [...path, index]));
  }
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => unstorableIssues(item, [...path, key]));
}

/** 検証した入力を確かめる oRPC のミドルウェア。すべての手続きの起点（context.ts の os）に付ける */
export function storableInput<TOutput>(
  { next }: { next: MiddlewareNextFn<TOutput> },
  input: unknown,
) {
  const issues = unstorableIssues(input);
  if (issues.length === 0) return next();
  throw new ORPCError('BAD_REQUEST', { message: MESSAGE, data: { issues } });
}

/**
 * URL を確かめる Hono のミドルウェア。URL の文字は UTF-8 なので、入りうるのは NUL（%00）だけ。
 * 値としての % は %25 と書くので、%00 は必ず NUL を指す
 */
export const storableUrl: MiddlewareHandler = async (c, next) => {
  if (!c.req.url.includes('%00')) return next();
  return problemResponse(toProblem({ code: 'BAD_REQUEST', status: 400, message: MESSAGE }));
};
