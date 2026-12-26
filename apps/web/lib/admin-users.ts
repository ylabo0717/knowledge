import { adminUserFilter } from '@knowledge/contract';
import type { z } from 'zod';
import { paramText } from './text-search';

/** 管理画面のユーザーの一覧（/admin）の検索と絞り込み */
export interface AdminUsersQuery {
  q?: string;
  filter?: z.infer<typeof adminUserFilter>;
  cursor?: string;
}

/** URL の条件を読む。知らない値は無視して絞らない */
export function adminUsersQuery(
  params: Record<string, string | string[] | undefined>,
): AdminUsersQuery {
  const q = paramText(params.q);
  const filter = adminUserFilter.safeParse(params.filter).data;
  const cursor = paramText(params.cursor);
  return { ...(q && { q }), ...(filter && { filter }), ...(cursor && { cursor }) };
}

export function adminUsersPath({ q, filter, cursor }: AdminUsersQuery): string {
  const params = new URLSearchParams({
    ...(q && { q }),
    ...(filter && { filter }),
    ...(cursor && { cursor }),
  }).toString();
  return params === '' ? '/admin' : `/admin?${params}`;
}
