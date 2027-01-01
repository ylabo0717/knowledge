import { contract } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import en from '../messages/en.json';
import { apiErrorText, useApiErrorMessage } from './api-error-message';

function Shown({ error }: { error: Error }) {
  return useApiErrorMessage()(error, 'fallback');
}

/** 英語の画面で error を出したときの説明 */
const shown = (error: Error) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <Shown error={error} />
    </NextIntlClientProvider>,
  );

const apiError = (code: string, defined: boolean) =>
  new ORPCError(code, { status: 401, message: '応答の説明', defined });

/** 契約のどこかの手続きが返すエラーの code と、その説明（手続きによって違うことがある） */
function contractErrors(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  const visit = (node: unknown) => {
    if (typeof node !== 'object' || node === null) return;
    if (!('~orpc' in node)) {
      for (const child of Object.values(node)) visit(child);
      return;
    }
    const { errorMap } = node['~orpc'] as { errorMap: Record<string, { message: string }> };
    for (const [code, { message }] of Object.entries(errorMap)) {
      found.set(code, (found.get(code) ?? new Set()).add(message));
    }
  };
  visit(contract);
  return found;
}

describe('API のエラーの説明', () => {
  it('契約にあるエラーは、応答の説明ではなく画面の言語の文言で出す', () => {
    expect(shown(apiError('LOGIN_FAILED', true))).toBe(
      'Check the code and enter it again. If it has expired, you can request a new one.',
    );
  });

  it('まだ文言のないエラーは、応答の説明をそのまま出す', () => {
    expect(shown(apiError('NEW_CODE', true))).toBe('応答の説明');
  });

  it('契約にないエラーと、届かなかったときは、次にすることを書いた渡した文を出す', () => {
    expect(shown(apiError('INTERNAL_SERVER_ERROR', false))).toBe('fallback');
    expect(shown(apiError('BAD_REQUEST', false))).toBe('fallback');
    expect(shown(new Error('HTTP 502'))).toBe('fallback');
  });

  it('大きすぎる要求は、契約になくても画面の言語で出す', () => {
    expect(shown(apiError('PAYLOAD_TOO_LARGE', false))).toBe('Content is too large');
    const text = apiErrorText(wordsIn('ApiErrors', 'en'));
    expect(text(apiError('PAYLOAD_TOO_LARGE', false))).toBe('Content is too large');
    expect(text(apiError('PAYLOAD_TOO_LARGE', true))).toBe('Content is too large');
    const tooLargeFile = new ORPCError('PAYLOAD_TOO_LARGE', {
      status: 413,
      defined: true,
      data: { fileMaxMib: 250 },
    });
    expect(text(tooLargeFile)).toBe(
      'The file is too large. Images can be up to 20 MB, and other files up to 250 MB.',
    );
  });

  it('1 人の合計の上限を超えたら、上限といまの合計を書く', () => {
    const overQuota = new ORPCError('UPLOAD_QUOTA_EXCEEDED', {
      status: 409,
      defined: true,
      data: { uploadQuotaGib: 2, usedBytes: 2 * 1024 ** 3 },
    });
    expect(apiErrorText(wordsIn('ApiErrors', 'en'))(overQuota)).toContain(
      "limit of 2 GB per person. You're using 2.0 GB.",
    );
  });

  it('読める人に選べない人がいたら、だれのことかを書く', () => {
    const notFound = new ORPCError('READERS_NOT_FOUND', {
      status: 404,
      defined: true,
      data: { handles: ['bob', 'carol'] },
    });
    expect(apiErrorText(wordsIn('ApiErrors'))(notFound)).toContain('（@bob @carol）');
  });

  it('関係を付けられなければ、契約の理由のどれでも、そのわけを書く', () => {
    const { problems } =
      contract.notes.changeDraftRelations['~orpc'].errorMap.RELATIONS_REFUSED.data.shape;
    const reasons = problems.element.shape.reason.options;
    const texts = reasons.map((reason) =>
      apiErrorText(wordsIn('ApiErrors'))(
        new ORPCError('RELATIONS_REFUSED', { defined: true, data: { problems: [{ reason }] } }),
      ),
    );
    expect(texts).not.toContain('関係を付けられませんでした。');
    expect(new Set(texts).size).toBe(reasons.length);
  });

  it('ログインが切れたら、画面には、トークンのことではなく次にすることを書く', () => {
    expect(apiErrorText(wordsIn('ApiErrors'))(apiError('UNAUTHORIZED', true))).toBe(
      'ログインの有効期限が切れました。別のタブでログインし直してから、もう一度試してください。',
    );
  });

  it('契約のエラーは、画面に出ないものを除いてどれも文言があり、日本語は応答の説明と同じ（どこでログインするかを書くログイン切れと本人確認、いまの上限を書くファイルの大きさ、できないことを書く関係の変更を除く）', () => {
    const text = apiErrorText(wordsIn('ApiErrors'));
    const missing: string[] = [];
    for (const [code, messages] of contractErrors()) {
      // 応答のデータ（いまの上限と合計、選べない人、付けられない理由）を文に入れるので、上のテストで確かめる
      if (['UPLOAD_QUOTA_EXCEEDED', 'READERS_NOT_FOUND', 'RELATIONS_REFUSED'].includes(code))
        continue;
      const shown = text(new ORPCError(code, { defined: true, status: 400, message: '文言なし' }));
      if (shown === '文言なし') missing.push(code);
      else if (
        ![
          'UNAUTHORIZED',
          'RECENT_LOGIN_REQUIRED',
          'PAYLOAD_TOO_LARGE',
          'HEADINGS_UNAVAILABLE',
        ].includes(code)
      )
        expect(messages).toContain(shown);
    }
    // 修正提案を下書きに入れるか見送るときのエラー。その操作を呼ぶ画面を作るときに、文言を足してここから除く
    const beforeScreen = [
      'PARAGRAPHS_UNAVAILABLE',
      'SUGGESTION_CLOSED',
      'SUGGESTION_NOT_FOUND',
      'SUGGESTION_OUTDATED',
    ];
    expect(missing.filter((code) => !beforeScreen.includes(code)).sort()).toEqual([
      // どれも、AI やスクリプトの要求だけに起きるか、画面が文を出さずに扱う
      'BODY_TOO_LARGE',
      'HEADING_NOT_FOUND',
      'NOT_READY',
      'ORIGINAL_NOT_PLAIN',
      'PARAGRAPH_TOO_LONG',
      'PRECONDITION_REQUIRED',
      'RELATION_REFUSED',
      'REPLACEMENT_NOT_PLAIN',
      'REVISION_CHANGED',
      'SECRETS_FOUND',
      'SECRETS_REFUSED',
      'TEXT_NOT_FOUND',
      'TEXT_NOT_UNIQUE',
      'TOO_MANY_OPERATION_REQUESTS',
      'TOO_MANY_SUGGESTIONS',
      'UPLOAD_URL_NOT_FOUND',
    ]);
  });
});
