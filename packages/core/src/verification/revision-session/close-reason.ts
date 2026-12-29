import type { OpenSession, RevisionSettings } from '../../domain/revision.js';

/** 製品の既定値の誤りも検出するため、defaultRevisionSettings から値を取らない */
export const defaultLimits = { idleMs: 10 * 60_000, maxSessionMs: 60 * 60_000 };

export function modelCloseReason(
  { startedAt, lastEditedAt }: Pick<OpenSession, 'startedAt' | 'lastEditedAt'>,
  now: Date,
  { idleMs, maxSessionMs }: Pick<RevisionSettings, 'idleMs' | 'maxSessionMs'> = defaultLimits,
) {
  const idleAt = (lastEditedAt ?? startedAt).getTime() + idleMs;
  const expiresAt = startedAt.getTime() + maxSessionMs;
  if (now.getTime() < Math.min(idleAt, expiresAt)) return null;
  return now.getTime() >= idleAt ? 'idle' : 'max_duration';
}
