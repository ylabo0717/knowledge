import { describe, expect, it } from 'vitest';
import { nextWebhookAttemptAt, urlWithoutQuery } from './webhook.js';

const now = new Date('2026-12-23T10:00:00+09:00');

describe('nextWebhookAttemptAt', () => {
  it('続けて失敗するほど間をあけ、7 回目からは 60 分おきに試し続ける（隔離しない）', () => {
    const minutes = [1, 2, 3, 4, 5, 6, 7, 8, 100].map(
      (attempts) => (nextWebhookAttemptAt(attempts, now).getTime() - now.getTime()) / 60_000,
    );
    expect(minutes).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
  });
});

describe('urlWithoutQuery', () => {
  it('クエリー（受け取る側の秘密の値が入ることがある）だけを落とす', () => {
    expect(urlWithoutQuery('https://search.example.com/hooks/1?key=s3cret&a=?')).toBe(
      'https://search.example.com/hooks/1',
    );
    expect(urlWithoutQuery('http://search.internal:8080/hooks')).toBe(
      'http://search.internal:8080/hooks',
    );
  });
});
