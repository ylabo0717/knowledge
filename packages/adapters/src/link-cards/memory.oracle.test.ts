import { linkCardImageKey } from '@knowledge/core';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryStorageCleanupRepository } from '../storage-cleanups/memory.js';
import { MemoryLinkCardRepository } from './memory.js';

/** 手。1+ はノート 1 に URL を書いて公開、1- は URL を外して公開、1c は URL のあるノート 1 へのコメントの書き込み。「間に 2+」は、読む URL を取り出してから結果を保存するまでにノート 2 が使い始める。読むのは、読む時刻の来ているときだけ */
const MOVES = [
  '1+',
  '1-',
  '1c',
  '2+',
  '2-',
  '読む',
  '画像なしで読む',
  '画像だけ失敗',
  '失敗',
  'あきらめる',
  '読む間に 2+',
  'あきらめる間に 2+',
  '古くなる',
] as const;
type Move = (typeof MOVES)[number];
const LENGTH = 5;
const URL_A = 'https://a.example.com/';

const sequences = (length: number): Move[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((s) => MOVES.map((m) => [...s, m]));

const HOUR = 3_600_000;
/** 読み直しまでの間隔。1 手は 1 時間なので、3 手の間は待つ */
const WAIT = 2.5 * HOUR;
const START = Date.parse('2027-01-01T00:00:00Z');

/** 手を順に当てはめて、約束から正しい状態を出す */
function expectedOf(moves: Move[]) {
  let card: {
    image: number | null;
    /** 最後に読めた手 */
    readAt: number | null;
    stale: boolean;
    due: number | null;
    attempts: number;
  } | null = null;
  /** ノートごとの、使い始めた手 */
  const users = new Map<string, number>();
  const dropped = new Set<number>();
  let images = 0;
  return moves.map((move, i) => {
    const note = move[0] ?? '';
    const isDue = card !== null && card.due !== null && card.due <= i * HOUR;
    if (move === '1+' || move === '2+' || move === '1c') {
      const added = users.get(note);
      users.set(note, added ?? i);
      card ??= { image: null, readAt: null, stale: false, due: i * HOUR, attempts: 0 };
      if (
        added === undefined ||
        (move !== '1c' &&
          card.due === null &&
          (card.readAt === null || card.stale || card.readAt < added))
      ) {
        card.due = i * HOUR;
        card.attempts = 0;
      }
    } else if (move === '1-' || move === '2-') {
      users.delete(note);
      if (users.size === 0) {
        if (card !== null && card.image !== null) dropped.add(card.image);
        card = null;
      }
    } else if (move === '古くなる') {
      if (card !== null) card.stale = true;
    } else if (isDue && card !== null && move.endsWith('間に 2+')) {
      const added = users.get('2');
      const late = i + 0.5;
      users.set('2', added ?? late);
      const due = added === undefined ? late * HOUR : null;
      const attempts = added === undefined ? 0 : card.attempts + 1;
      if (move === 'あきらめる間に 2+') card = { ...card, due, attempts };
      else {
        if (card.image !== null) dropped.add(card.image);
        card = { image: images++, readAt: i, stale: false, due, attempts: 0 };
      }
    } else if (isDue && card !== null) {
      if (!move.endsWith('読む')) card.attempts++;
      if (move === '画像だけ失敗') {
        card = { ...card, readAt: i, stale: false, due: i * HOUR + WAIT };
      } else if (move === '失敗') card.due = i * HOUR + WAIT;
      else if (move === 'あきらめる') card.due = null;
      else {
        if (card.image !== null) dropped.add(card.image);
        card = {
          image: move === '読む' ? images++ : null,
          readAt: i,
          stale: false,
          due: null,
          attempts: 0,
        };
      }
    }
    return {
      due: card !== null && card.due !== null && card.due <= i * HOUR ? [card.attempts] : [],
      inUse: card !== null && card.image !== null ? [card.image] : [],
      dropped: [...dropped].sort(),
      shown: ['1', '2'].filter((id) => {
        const added = users.get(id);
        return added !== undefined && card !== null && card.readAt !== null && card.readAt >= added;
      }),
    };
  });
}

oracleProperty({
  id: 'link-card-lifecycle',
  owns: [
    'src/link-cards/memory.ts#MemoryLinkCardRepository.replaceNote',
    'src/link-cards/memory.ts#MemoryLinkCardRepository.listForNote',
    'src/link-cards/memory.ts#MemoryLinkCardRepository.listDue',
    'src/link-cards/memory.ts#MemoryLinkCardRepository.recordRead',
    'src/link-cards/memory.ts#MemoryLinkCardRepository.recordFailed',
    'src/link-cards/memory.ts#MemoryLinkCardRepository.usesStorageKey',
    'src/link-cards/memory.ts#MemoryLinkCardRepository.cleanUp',
  ],
  law: {
    statement:
      'カードは、使うノートが 1 つでもある間だけ残る。相手のページを読むのは、ノートが使い始めたとき・使い始めてから読めていないとき・古くなってから公開したときだけで、前から使うノートの公開では、待っている間の予約を早めない。コメントを書いても、前から使う URL は読み直さない。ノートには、使い始めてから取り出して、読めたものだけを見せ、ほかのノートが先に使っていたかを分からせない。使っている画像は消さず、使わなくなった画像はすべて回収する。読み直しに失敗しても前の画像を残す。',
    authority: 'LinkCardRepository のコメント',
    limits: `2 つのノートが同じ 1 つの URL を使う、${LENGTH} 手の順番。読む間に割り込むのは、ノート 2 の使い始めだけ。PostgreSQL は共通テストで確かめる。`,
  },
  // カードができるのは公開からなので、公開で始まる順番だけを調べる
  histories: sequences(LENGTH - 1).map((rest): Move[] => ['1+', ...rest]),
  label: (moves) => moves.join(' '),
  model: expectedOf,
  driver: async (moves, observe) => {
    const cleanups = new MemoryStorageCleanupRepository();
    const cards = new MemoryLinkCardRepository(cleanups);
    const far = new Date(START + 1000 * HOUR);
    const dropped: number[] = [];
    let images = 0;
    /** 最後に読んだ時刻。「古くなる」は、これより後を境目にして作る */
    let staleBefore = new Date(0);
    const keyOf = (image: number) => linkCardImageKey(String(image));
    /** ノート 2 が、now に取り出してから結果を保存するまでの間に使い始める */
    const use2 = (now: Date) =>
      cards.replaceNote('2', [URL_A], { now: new Date(now.getTime() + HOUR / 2), staleBefore });
    const step = async (i: number, move: Move) => {
      const now = new Date(START + i * HOUR);
      const [due] = await cards.listDue(now, 10);
      if (move === '1+' || move === '2+') {
        await cards.replaceNote(move[0] ?? '', [URL_A], { now, staleBefore });
      } else if (move === '1c') {
        await cards.replaceNote('1', [URL_A], { now, staleBefore: null });
      } else if (move === '1-' || move === '2-') {
        await cards.replaceNote(move[0] ?? '', [], { now, staleBefore });
      } else if (move === '古くなる') staleBefore = now;
      else if (due === undefined) {
        // 読む時刻が来ていなければ、ジョブは何もしない
      } else if (move === '失敗' || move.startsWith('あきらめる')) {
        if (move === 'あきらめる間に 2+') await use2(now);
        const nextAttemptAt = move === '失敗' ? new Date(now.getTime() + WAIT) : null;
        await cards.recordFailed(due.url, { attempts: due.attempts + 1, nextAttemptAt }, now);
      } else if (move === '画像だけ失敗') {
        await cards.recordRead(
          due.url,
          { title: '題', description: null, image: 'keep' },
          {
            listedAt: now,
            retry: { attempts: due.attempts + 1, nextAttemptAt: new Date(now.getTime() + WAIT) },
          },
        );
      } else {
        const id = String(images);
        const image = { id, contentType: 'image/png', width: 1, height: 1 } as const;
        const withImage = move !== '画像なしで読む';
        if (withImage) {
          images++;
          await cleanups.reserve(linkCardImageKey(id), far);
        }
        const content = { title: '題', description: null, image: withImage ? image : null };
        if (move === '読む間に 2+') await use2(now);
        await cards.recordRead(due.url, content, { listedAt: now, retry: null });
      }
      for (;;) {
        const key = await cleanups.claimDue(now, far);
        if (key === null) break;
        dropped.push(Number(key.split('/')[1]));
      }
      const inUse: number[] = [];
      for (let n = 0; n < images; n++) if (await cards.usesStorageKey(keyOf(n))) inUse.push(n);
      return {
        due: (await cards.listDue(now, 10)).map(({ attempts }) => attempts),
        inUse,
        dropped: [...dropped].sort(),
        shown: (
          await Promise.all(
            ['1', '2'].map(async (id) => ((await cards.listForNote(id)).length > 0 ? [id] : [])),
          )
        ).flat(),
      };
    };
    for (const [i, move] of moves.entries()) {
      observe(`${i + 1} 手目`, await step(i, move).catch(String));
    }
  },
  check: (_, trace, expected) =>
    differs(
      '手の後',
      '読む予約と画像の回収',
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: 'ほかのノートのために読んだものを、すぐに見せる',
      history: { enumerated: '1+ 読む 2+ 1+ 1+' },
      law: '読む予約と画像の回収',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), shown: ['1', '2'] } })),
    },
    {
      name: '使っている画像を回収する',
      history: { enumerated: '1+ 読む 1+ 1+ 1+' },
      law: '読む予約と画像の回収',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), dropped: [0] } })),
    },
  ],
});
