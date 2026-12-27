import type { apiToken } from '@knowledge/contract';
import {
  type ApiTokenSummary,
  issueToken,
  listTokens,
  listTokenWrites,
  revertTokenWrites,
  revokeToken,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireSession, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 中核のトークンを、持ち主に見せる応答の形にする */
const toTokenOutput = (token: ApiTokenSummary): z.input<typeof apiToken> => ({
  id: token.id,
  name: token.name,
  scopes: token.scopes,
  createdAt: token.createdAt.toISOString(),
  lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
  expiresAt: token.expiresAt?.toISOString() ?? null,
});

/**
 * 自分の API トークンの発行・一覧・失効と、トークンの書き込みをまとめて戻す操作。
 * 画面のログインのセッションからだけ受け付ける（requireSession）
 */
export function tokensRouter(deps: AppDeps) {
  return {
    list: os.me.tokens.list
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context }) => {
        const { active, revoked } = await listTokens(deps, context.viewer);
        return {
          tokens: active.map(toTokenOutput),
          revoked: revoked.map((token) => ({
            ...toTokenOutput(token),
            revokedAt: token.revokedAt.toISOString(),
          })),
        };
      }),
    create: os.me.tokens.create
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const issued = await issueToken(deps, context.viewer, context.session, input);
        if (issued === 'signed_out') throw errors.UNAUTHORIZED();
        if (issued === 'forbidden') {
          throw errors.FORBIDDEN({
            message: '利用状況の統計を読み取るトークンは、管理者だけが発行できます',
          });
        }
        const { token, secret } = issued;
        return { ...toTokenOutput(token), secret };
      }),
    revoke: os.me.tokens.revoke
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        if ((await revokeToken(deps, context.viewer, input.tokenId)) === 'not_found') {
          throw errors.TOKEN_NOT_FOUND();
        }
      }),
    writes: os.me.tokens.writes
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const since = input.since === undefined ? null : new Date(input.since);
        const found = await listTokenWrites(deps, context.viewer, input.tokenId, since);
        if (found === null) throw errors.TOKEN_NOT_FOUND();
        return {
          ...found,
          notes: found.notes.map((note) => ({ ...note, updatedAt: note.updatedAt.toISOString() })),
        };
      }),
    revert: os.me.tokens.revert
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const since = input.since === null ? null : new Date(input.since);
        const notes = await revertTokenWrites(
          deps,
          context.viewer,
          input.tokenId,
          since,
          input.selected,
        );
        if (notes === null) throw errors.TOKEN_NOT_FOUND();
        return { notes };
      }),
  };
}
