import type { SessionRepository } from '@knowledge/core';

/** セッションを作り、秘密の値を返す。accessGeneration を省いたら、まだ一度も失効させていない人のもの */
export async function newSession(
  sessions: SessionRepository,
  session: Omit<Parameters<SessionRepository['create']>[0], 'accessGeneration' | 'confirmedAt'> & {
    accessGeneration?: number;
    confirmedAt?: Date | null;
  },
): Promise<string> {
  const secret = await sessions.create({ confirmedAt: null, accessGeneration: 0, ...session });
  if (secret === null) throw new Error('失効していないのに作れない');
  return secret;
}
