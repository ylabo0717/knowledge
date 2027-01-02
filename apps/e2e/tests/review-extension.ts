import type { Page } from '@playwright/test';

/**
 * 「AI レビュー」の拡張機能（apps/web/public/ai-review/extension）を入れた人のブラウザーにする。ページを開く前に呼ぶ。
 * 拡張と連携プログラムの本物は、apps/web/lib/ai-review-*.test.ts が確かめる。ここでは、画面とのやりとりの形だけをまねる。
 * 渡された依頼の原稿の読み取りと、結果（items）の送信は、連携プログラムと同じ口で行う。読み取った原稿を、届いた順に返す
 */
export async function withReviewExtension(page: Page, items: unknown[] = []) {
  const manuscripts: string[] = [];
  await page.exposeFunction('keepManuscript', (text: string) => manuscripts.push(text));
  await page.addInitScript((items) => {
    const answers: Record<string, unknown> = {
      hello: { ok: true, protocol: 1 },
      agents: {
        ok: true,
        agents: ['claude_code', 'codex', 'copilot'].map((agent) => ({ agent, installed: true })),
        preferred: null,
      },
      stop: { ok: true },
      review: { ok: true },
    };
    addEventListener('message', async ({ source, data }) => {
      if (source !== window || data?.knowledge !== 'ai-review' || !data.ask) return;
      const { type, reviewId, secret } = data.ask;
      if (type === 'review') {
        const call = (path: string, init?: RequestInit) =>
          fetch(`/api/v1/reviews/${reviewId}/${path}`, {
            ...init,
            credentials: 'omit',
            headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
          });
        const { keepManuscript } = window as unknown as {
          keepManuscript(text: string): Promise<void>;
        };
        await keepManuscript(await (await call('manuscript')).text());
        await call('result', {
          method: 'POST',
          body: JSON.stringify({ kind: 'reviewed', items }),
        });
      }
      postMessage({ knowledge: 'ai-review', id: data.id, answer: answers[type] }, location.origin);
    });
  }, items);
  return manuscripts;
}
