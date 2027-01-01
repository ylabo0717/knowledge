import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { BODY_START_LENGTH } from '../domain/note.js';
import { listTrash } from './notes.js';

const at = new Date('2026-12-31T10:00:00+09:00').getTime();
const LIMIT = 3000;
const KEY = ['-----BEGIN PGP', ' PRIVATE KEY BLOCK-----'].join('');
const bodies = {
  ふつう: '書き出し',
  長い: `書き出し\n${'あ'.repeat(BODY_START_LENGTH)}`,
  // 終わりの行が読む範囲の外にあり、秘密情報の検査では見つからない
  途中で切れた鍵: `書き出し\n${KEY}\n${'a'.repeat(BODY_START_LENGTH)}`,
  鍵の説明: `書き出し\n${KEY} で始まる`,
  調べきれない: '書き出し TOO_LONG',
  消えた: null,
};
const kinds = Object.keys(bodies) as (keyof typeof bodies)[];
/** 一覧に出る書き出し。ないものは出さない */
const SHOWN: Partial<Record<keyof typeof bodies, string>> = {
  ふつう: '書き出し',
  // 読む範囲の終わりで切れた行は出さない
  長い: '書き出し',
  鍵の説明: `書き出し ${KEY} で始まる`,
};

oracleProperty({
  id: 'recovery-previews',
  owns: ['src/usecases/notes.ts#withRecoveryPreviews', 'src/usecases/notes.ts#listTrash'],
  law: {
    statement:
      '件数によらず、すべてのノートを元の順に返す。本文は本人が読めるものだけを 100 件ずつ読む。時間の上限を過ぎたら、残りは読まずに書き出しなしで返す。秘密情報のおそれを調べきれない本文の断片は出さない。',
    authority: '2026-12-31 の依頼「5 種類だけ直す」、withRecoveryPreviews のコメント',
    limits:
      '250 件までと、100 件読むたびに同じだけ時間がかかる場合。下書きの読み出しの範囲は保存先の共通テストで確かめる。',
  },
  histories: [0, 1, 99, 100, 101, 200, 201, 250].flatMap((count) =>
    [0, LIMIT - 1, LIMIT].map((elapsed) => ({ count, elapsed })),
  ),
  label: ({ count, elapsed }) => `${count} 件・100 件ごとに ${elapsed} ミリ秒`,
  model: ({ count, elapsed }) => {
    const items = Array.from({ length: count }, (_, i) => {
      const read = Math.floor(i / 100) * elapsed < LIMIT;
      const shown = read ? SHOWN[kinds[i % kinds.length] ?? '消えた'] : undefined;
      return [`n-${i}`, shown ?? null];
    });
    const reads = Array.from({ length: Math.ceil(count / 100) }, (_, batch) =>
      batch * elapsed < LIMIT ? [['owner', Math.min(100, count - batch * 100)]] : [],
    ).flat();
    return { items, reads };
  },
  driver: async ({ count, elapsed }, observe) => {
    let now = at;
    const reads: [string, number][] = [];
    const deps = {
      clock: { now: () => new Date(now) },
      secrets: {
        scan: async (text: string) => ({ findings: [], complete: !text.includes('TOO_LONG') }),
      },
      notes: {
        listTrash: async () =>
          Array.from({ length: count }, (_, i) => ({ id: `n-${i}`, title: '題' })),
        draftBodyStarts: async (userId: string, ids: readonly string[], length: number) => {
          reads.push([userId, ids.length]);
          now += elapsed;
          return new Map(
            ids.flatMap((id) => {
              const body = bodies[kinds[Number(id.slice(2)) % kinds.length] ?? '消えた'];
              return body === null ? [] : [[id, body.slice(0, length)] as const];
            }),
          );
        },
      },
    } as unknown as Parameters<typeof listTrash>[0];
    try {
      const items = await listTrash(deps, { kind: 'session', role: 'member', userId: 'owner' });
      observe('一覧', { items: items.map(({ note, opening }) => [note.id, opening]), reads });
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('一覧', '書き出しと読み方', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '1 件のゴミ箱を空で返す',
      history: { enumerated: '1 件・100 件ごとに 0 ミリ秒' },
      law: '書き出しと読み方',
      corrupt: () => [{ checkpoint: '一覧', value: { items: [], reads: [['owner', 1]] } }],
    },
  ],
});
