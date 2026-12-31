import { expect, it } from 'vitest';
import { operationRequestState } from './operation-request.js';

const expiresAt = new Date('2026-12-31T10:30:00Z');
const at = (time: string) => new Date(`2026-12-31T${time}Z`);
const running = {
  saved: { state: 'running' as const },
  token: { id: 't', name: '', revokedAt: at('10:01:00') },
  expiresAt,
};

it('始めた依頼は、トークンが失効しても期限を過ぎても実行中で、10 分過ぎても結果がなければ分からないとする', () => {
  expect(operationRequestState(running, at('10:39:59'))).toBe('running');
  expect(operationRequestState(running, at('10:40:00'))).toBe('unknown');
});
