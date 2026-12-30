import { describe, expect, it } from 'vitest';
import { type EmbeddingGeneration, embeddingGeneration } from '../domain/embedding.js';
import type { Note } from '../domain/note.js';
import type {
  Embedder,
  FailedEmbedding,
  NoteRepository,
  SemanticDocument,
  SemanticIndex,
} from '../ports/index.js';
import {
  EMBEDDING_BATCH,
  EMBEDDING_REQUEST_CHUNKS,
  embedPendingAttachments,
  embedPendingNotes,
} from './embeddings.js';

const at = new Date('2026-12-19T10:00:00+09:00');
const model = { name: 'cl-nagoya/ruri-v3-130m', revision: 'rev-1', dimensions: 3 };
const generation = embeddingGeneration(model).id;

const note = (id: string, over: Partial<Note> = {}): Note => ({
  readerIds: [],
  coEditorIds: [],
  id,
  owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
  published: true,
  title: '先頭ゼロの対処',
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: at,
  updatedAt: at,
  firstPublishedAt: at,
  body: '書き出し。\n# 手順\n文字列で読む。',
  renderedHtml: '',
  headings: [{ depth: 1, text: '手順', anchor: 'tejun', offset: 6 }],
  revision: 3,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
  ...over,
});

/** 手元に持つ予約。failed は隔離していれば nextAttemptAt が null */
interface Reservation {
  ticket: number;
  initial: boolean;
  failed: Omit<FailedEmbedding, 'noteId'> | null;
  inProgress: boolean;
}

/**
 * 予約と節を手元に持つ意味検索の索引、ノートのいまの状態、入力ごとに決まるベクトルを返す埋め込みを用意する。
 * onEmbed は埋め込むあいだに起きること（ほかの人の公開、推論の失敗など）を差し込む。
 * reserved は初期構築の対象の予約。作り始めている世代（builtAt が null）なら、これが尽きるまで作り終えない
 */
function setup(
  notes: Note[],
  {
    builtAt = null,
    reserved = notes.map((n) => n.id),
  }: { builtAt?: Date | null; reserved?: string[] } = {},
) {
  const current = new Map(notes.map((n) => [n.id, n]));
  const reservations = new Map<string, Reservation>();
  let ticket = 0;
  const time = { now: at };
  const chunks = new Map<string, SemanticDocument>();
  const removed: string[] = [];
  const begun: EmbeddingGeneration[] = [];
  const finished: { generation: string; at: Date }[] = [];
  const embedded: string[][] = [];
  const hooks: { onEmbed: (inputs: string[]) => Promise<void> } = { onEmbed: async () => {} };
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const isQuarantined = (r: Reservation) => r.failed !== null && r.failed.nextAttemptAt === null;
  const semantic: SemanticIndex = {
    pendingAttachment: unused,
    replaceAttachment: unused,
    failAttachment: unused,
    beginAttachment: unused,
    postponeAttachment: unused,
    reserve: async (noteId) => {
      const initial = reservations.get(noteId)?.initial ?? false;
      reservations.set(noteId, { ticket: ++ticket, initial, failed: null, inProgress: false });
    },
    pending: async (limit, now) =>
      [...reservations]
        .filter(([, r]) => !isQuarantined(r) && (r.failed?.nextAttemptAt ?? now) <= now)
        .sort(([, a], [, b]) => a.ticket - b.ticket)
        .slice(0, limit)
        .map(([noteId, r]) => ({
          noteId,
          ticket: r.ticket,
          attempts: r.failed?.attempts ?? 0,
          interrupted: r.inProgress,
        })),
    release: async (r) => {
      if (reservations.get(r.noteId)?.ticket === r.ticket) reservations.delete(r.noteId);
    },
    begin: async (r) => {
      const reservation = reservations.get(r.noteId);
      if (reservation?.ticket === r.ticket) reservation.inProgress = true;
    },
    postpone: async (r) => {
      const reservation = reservations.get(r.noteId);
      if (reservation?.ticket !== r.ticket) return;
      reservation.ticket = ++ticket;
      reservation.inProgress = false;
    },
    fail: async (r, failed) => {
      const reservation = reservations.get(r.noteId);
      if (reservation?.ticket !== r.ticket) return false;
      reservation.failed = failed;
      reservation.inProgress = false;
      return true;
    },
    retry: async (noteId) => {
      const reservation = reservations.get(noteId);
      if (reservation && isQuarantined(reservation)) reservation.failed = null;
    },
    initialBuild: async () => {
      const targets = [...reservations.values()].filter((r) => r.initial);
      const quarantined = targets.filter(isQuarantined).length;
      return {
        remaining: targets.length - quarantined,
        quarantined,
        indexed: [...current.values()].filter((n) => n.deletedAt === null).length,
      };
    },
    status: unused,
    replace: async (document) => {
      chunks.set(`${document.noteId}/${document.generation}`, document);
    },
    remove: async (noteId) => {
      removed.push(noteId);
      for (const key of [...chunks.keys()]) if (key.startsWith(`${noteId}/`)) chunks.delete(key);
    },
    beginGeneration: async (g) => {
      begun.push(g);
      return { builtAt };
    },
    finishGeneration: async (g, when) => {
      finished.push({ generation: g, at: when });
    },
    generationBuiltAt: unused,
    search: unused,
  };
  for (const id of reserved) {
    reservations.set(id, {
      ticket: ++ticket,
      initial: builtAt === null,
      failed: null,
      inProgress: false,
    });
  }
  const embedder: Embedder = {
    model,
    embed: async (inputs) => {
      embedded.push(inputs);
      await hooks.onEmbed(inputs);
      return inputs.map((_, i) => [i, 1, 0]);
    },
  };
  const noteRepository: Pick<NoteRepository, 'findById'> = {
    findById: async (id) => current.get(id) ?? null,
  };
  return {
    deps: { notes: noteRepository, semantic, embedder, clock: { now: () => time.now } },
    time,
    current,
    reservations,
    chunks,
    removed,
    begun,
    finished,
    embedded,
    hooks,
    /** 本文に text を含む節を埋め込むときだけ失敗させる */
    failOn: (text: string) => {
      hooks.onEmbed = async (inputs) => {
        if (inputs.some((input) => input.includes(text))) throw new Error('このノートだけ失敗');
      };
    },
  };
}

const minutesLater = (minutes: number) => new Date(at.getTime() + minutes * 60_000);

/** 本文に自分の ID を持つノート */
const noteWith = (id: string) => note(id, { body: `本文 ${id}`, headings: [] });

describe('embedPendingNotes', () => {
  it('予約したノートの公開中の版を節に分けて埋め込み、ノート×世代の節を入れ替えて予約を消す', async () => {
    const s = setup([note('n-1')]);
    expect(await embedPendingNotes(s.deps)).toMatchObject({ embedded: 1, failed: [] });
    // 埋め込みには、文書のプレフィックスと題・見出しの階層を付けた節の文字をそのまま渡す
    expect(s.embedded).toEqual([
      ['検索文書: 先頭ゼロの対処\n書き出し。', '検索文書: 先頭ゼロの対処\n手順\n文字列で読む。'],
    ]);
    expect(s.chunks.get(`n-1/${generation}`)).toEqual({
      noteId: 'n-1',
      revision: 3,
      generation,
      chunks: [
        { index: 0, anchor: null, start: 0, end: 5, embedding: [0, 1, 0] },
        { index: 1, anchor: 'tejun', start: 11, end: 18, embedding: [1, 1, 0] },
      ],
    });
    expect(s.reservations.size).toBe(0);
  });

  it('まだ公開していない・ゴミ箱にある・消えたノートは、埋め込まずにどの世代の節も外す', async () => {
    const s = setup([note('n-trashed', { deletedAt: at })], { reserved: ['n-trashed', 'n-gone'] });
    s.chunks.set('n-gone/old', { noteId: 'n-gone', revision: 1, generation: 'old', chunks: [] });
    expect(await embedPendingNotes(s.deps)).toMatchObject({ embedded: 2, failed: [] });
    expect(s.embedded).toEqual([]);
    expect(s.removed).toEqual(['n-trashed', 'n-gone']);
    expect(s.chunks.size).toBe(0);
    expect(s.reservations.size).toBe(0);
  });

  it('本文に節がなければ、埋め込まずにその世代の節を空にする', async () => {
    const s = setup([note('n-1', { body: ' \n', headings: [] })]);
    await embedPendingNotes(s.deps);
    expect(s.embedded).toEqual([]);
    expect(s.chunks.get(`n-1/${generation}`)?.chunks).toEqual([]);
  });

  it('埋め込むあいだに公開し直したら古い版の節は書かず、公開のイベントで予約し直した分を次の回に新しい版で作る', async () => {
    const s = setup([note('n-1')]);
    s.hooks.onEmbed = async () => {
      s.hooks.onEmbed = async () => {};
      s.current.set('n-1', note('n-1', { revision: 4, body: '新しい本文。', headings: [] }));
      // 公開のイベントを配ると予約し直す
      await s.deps.semantic.reserve('n-1', at);
    };
    await embedPendingNotes(s.deps);
    expect(s.chunks.size).toBe(0);
    expect(s.reservations.has('n-1')).toBe(true);

    await embedPendingNotes(s.deps);
    expect(s.chunks.get(`n-1/${generation}`)?.revision).toBe(4);
    expect(s.reservations.size).toBe(0);
  });

  it('埋め込むあいだにゴミ箱に移したら、節を書かない', async () => {
    const s = setup([note('n-1')]);
    s.hooks.onEmbed = async () => {
      s.current.set('n-1', note('n-1', { deletedAt: at }));
    };
    await embedPendingNotes(s.deps);
    expect(s.chunks.size).toBe(0);
  });

  it('推論サーバー全体が止まっていれば、短い入力で 1 回だけ確かめてこの回をやめ、エラーを投げる。失敗した回数には数えない', async () => {
    const s = setup([noteWith('n-1'), noteWith('n-2')]);
    s.hooks.onEmbed = async () => {
      throw new Error('推論サーバーに届かない');
    };
    await expect(embedPendingNotes(s.deps)).rejects.toThrow('推論サーバーに届かない');
    // 1 つ目のノートと、確かめる短い入力の 2 回だけ
    expect(s.embedded).toHaveLength(2);
    expect(s.embedded[1]?.join('')).not.toContain('n-');
    expect(s.chunks.size).toBe(0);
    expect(s.finished).toEqual([]);
    // 推論サーバーを落とすノートがあってもほかのノートが進むよう、後ろに回す
    expect(await s.deps.semantic.pending(10, at)).toEqual([
      { noteId: 'n-2', ticket: expect.any(Number), attempts: 0, interrupted: false },
      { noteId: 'n-1', ticket: expect.any(Number), attempts: 0, interrupted: false },
    ]);

    // 直れば、次の回に続きから作る
    s.hooks.onEmbed = async () => {};
    expect(await embedPendingNotes(s.deps)).toEqual({ embedded: 2, failed: [], state: 'ready' });
    expect([...s.chunks.keys()].sort()).toEqual([`n-1/${generation}`, `n-2/${generation}`]);
    expect(s.finished).toHaveLength(1);
  });

  it('1 つのノートだけ失敗するなら、ほかのノートを作り続け、失敗したノートと次に試す時刻を返す', async () => {
    const s = setup([noteWith('n-bad'), noteWith('n-1'), noteWith('n-2')]);
    s.failOn('n-bad');
    expect(await embedPendingNotes(s.deps)).toEqual({
      embedded: 2,
      failed: [{ noteId: 'n-bad', attempts: 1, reason: 'Error', nextAttemptAt: minutesLater(1) }],
      state: 'building',
    });
    expect([...s.chunks.keys()].sort()).toEqual([`n-1/${generation}`, `n-2/${generation}`]);

    // 待ち時間が過ぎるまでは試さない
    const calls = s.embedded.length;
    await embedPendingNotes(s.deps);
    expect(s.embedded).toHaveLength(calls);
    s.time.now = minutesLater(1);
    expect((await embedPendingNotes(s.deps)).failed).toMatchObject([
      { attempts: 2, nextAttemptAt: minutesLater(3) },
    ]);
    expect(s.finished).toEqual([]);
  });

  it('プロセスごと止まるノートは、次の回に 1 回の失敗と数えて返し、続けば隔離する。ほかのノートは作る', async () => {
    const s = setup([noteWith('n-crash'), noteWith('n-1')]);
    /** 作っている途中でプロセスが止まる。止まると、あとの処理は何も動かない */
    let crash = () => {};
    s.hooks.onEmbed = async (inputs) => {
      if (!inputs.join('').includes('n-crash')) return;
      crash();
      await new Promise<never>(() => {});
    };
    const runUntilCrash = () =>
      new Promise<string>((resolve) => {
        crash = () => resolve('止まった');
        void embedPendingNotes(s.deps).then(({ failed }) => {
          reported.push(...failed.map((f) => f.attempts));
          resolve('終わった');
        });
      });
    const outcomes: string[] = [];
    const reported: number[] = [];
    for (let minute = 0; minute < 40; minute++) {
      s.time.now = minutesLater(minute);
      outcomes.push(await runUntilCrash());
    }
    expect(outcomes.filter((o) => o === '止まった')).toHaveLength(5);
    expect(reported).toEqual([1, 2, 3, 4, 5]);
    expect(s.reservations.get('n-crash')?.failed).toMatchObject({
      attempts: 5,
      reason: 'INTERRUPTED',
      nextAttemptAt: null,
    });
    expect([...s.chunks.keys()]).toEqual([`n-1/${generation}`]);
  });

  it('長いノートを作っている途中で止めるよう頼まれたら、書かずにやめ、失敗に数えない', async () => {
    const body = '# 節\n本文\n'.repeat(EMBEDDING_REQUEST_CHUNKS + 1);
    const headings = Array.from({ length: EMBEDDING_REQUEST_CHUNKS + 1 }, (_, i) => ({
      depth: 1,
      text: '節',
      anchor: `節-${i}`,
      offset: i * '# 節\n本文\n'.length,
    }));
    const s = setup([note('n-1', { body, headings })]);
    const stopping = { aborted: false };
    s.hooks.onEmbed = async () => {
      stopping.aborted = true;
    };
    expect(await embedPendingNotes({ ...s.deps, stopping })).toMatchObject({
      embedded: 0,
      failed: [],
    });
    expect(s.chunks.size).toBe(0);
    expect(await s.deps.semantic.pending(10, at)).toMatchObject([
      { noteId: 'n-1', attempts: 0, interrupted: false },
    ]);

    expect(await embedPendingNotes(s.deps)).toMatchObject({ embedded: 1 });
    expect(s.chunks.get(`n-1/${generation}`)?.chunks).toHaveLength(EMBEDDING_REQUEST_CHUNKS + 1);
  });

  it('失敗した埋め込みのあいだに予約し直していれば、失敗に記録せず、失敗したノートとしても返さない', async () => {
    const s = setup([noteWith('n-bad')]);
    s.failOn('n-bad');
    const fail = s.hooks.onEmbed;
    s.hooks.onEmbed = async (inputs) => {
      s.hooks.onEmbed = fail;
      // 公開のイベントを配ると予約し直す
      await s.deps.semantic.reserve('n-bad', at);
      await fail(inputs);
    };
    expect((await embedPendingNotes(s.deps)).failed).toEqual([]);
    expect(await s.deps.semantic.pending(10, at)).toMatchObject([{ noteId: 'n-bad', attempts: 0 }]);
  });

  it('失敗が続いて隔離した対象が許す数までなら、残りを作り終えたところで世代を作り終える', async () => {
    const s = setup([noteWith('n-bad'), noteWith('n-1')]);
    s.failOn('n-bad');
    const attempts: number[] = [];
    for (let minute = 0; s.finished.length === 0 && minute < 60; minute++) {
      s.time.now = minutesLater(minute);
      attempts.push(...(await embedPendingNotes(s.deps)).failed.map((f) => f.attempts));
    }
    expect(attempts).toEqual([1, 2, 3, 4, 5]);
    // 1 + 2 + 4 + 8 分後の 5 回目で隔離する
    expect(s.finished).toEqual([{ generation, at: minutesLater(15) }]);
    expect([...s.chunks.keys()]).toEqual([`n-1/${generation}`]);
  });

  it('隔離した対象が許す数を超えたら世代を作り終えない。直して 1 件ずつ再実行すれば、正常なノートを作り直さずに作り終える', async () => {
    const s = setup([noteWith('n-bad1'), noteWith('n-bad2'), noteWith('n-1')]);
    s.failOn('n-bad');
    let state = '';
    for (let minute = 0; minute <= 15; minute++) {
      s.time.now = minutesLater(minute);
      ({ state } = await embedPendingNotes(s.deps));
    }
    expect(state).toBe('tooManyQuarantined');
    expect(s.finished).toEqual([]);

    s.hooks.onEmbed = async () => {};
    s.embedded.length = 0;
    await s.deps.semantic.retry('n-bad1');
    expect(await embedPendingNotes(s.deps)).toEqual({ embedded: 1, failed: [], state: 'ready' });
    expect(s.embedded).toEqual([['検索文書: 先頭ゼロの対処\n本文 n-bad1']]);
    expect(s.finished).toHaveLength(1);
  });

  it('作っているあいだに新しいノートの予約が増え続けても、初期構築の対象を作り終えたら世代を作り終える', async () => {
    const initial = Array.from({ length: EMBEDDING_BATCH * 2 }, (_, i) => noteWith(`n-${i}`));
    const s = setup(initial);
    for (let round = 1; round <= 2; round++) {
      // どの回にも、1 回で作れる数だけの新しいノートが公開される
      for (let i = 0; i < EMBEDDING_BATCH; i++) {
        const added = noteWith(`new-${round}-${i}`);
        s.current.set(added.id, added);
        await s.deps.semantic.reserve(added.id, at);
      }
      const { state } = await embedPendingNotes(s.deps);
      expect(state).toBe(round === 1 ? 'building' : 'ready');
    }
    expect(s.finished).toHaveLength(1);
    expect(s.reservations.size).toBe(EMBEDDING_BATCH * 2);
  });

  it('時間のかかるノートが続いても、始めてから 10 分を過ぎたら残りを次の回に回す', async () => {
    const s = setup([noteWith('n-1'), noteWith('n-2'), noteWith('n-3')]);
    s.hooks.onEmbed = async () => {
      s.time.now = new Date(s.time.now.getTime() + 6 * 60_000);
    };
    expect(await embedPendingNotes(s.deps)).toMatchObject({ embedded: 2, state: 'building' });
    expect([...s.reservations.keys()]).toEqual(['n-3']);
  });

  it('止めるよう頼まれたら、作っているノートを終えて、残りを次の回に回す', async () => {
    const s = setup([noteWith('n-1'), noteWith('n-2')]);
    const stopping = { aborted: false };
    s.hooks.onEmbed = async () => {
      stopping.aborted = true;
    };
    expect(await embedPendingNotes({ ...s.deps, stopping })).toMatchObject({
      embedded: 1,
      state: 'building',
    });
    expect([...s.reservations.keys()]).toEqual(['n-2']);
  });

  it('推論サーバーのモデルが設定と違えば、何も送らずにエラーを投げ、新しい世代も作り始めない（前のモデルの索引をそのまま使えるように）', async () => {
    const s = setup([noteWith('n-1')]);
    const source = {
      checkModel: async () => {
        throw new Error('モデルが違う');
      },
      isCurrent: async () => true,
    };
    await expect(embedPendingNotes({ ...s.deps, source })).rejects.toThrow('モデルが違う');
    expect(s.embedded).toEqual([]);
    expect(s.finished).toEqual([]);
    expect(s.begun).toEqual([]);
    expect([...s.reservations.keys()]).toEqual(['n-1']);
    // 予約がなくても、世代を作り始める前に確かめる
    s.reservations.clear();
    await expect(embedPendingNotes({ ...s.deps, source })).rejects.toThrow('モデルが違う');
    expect(s.begun).toEqual([]);
  });

  it('作っている間に推論サーバーの設定が変わったら、残りのノートを前のサーバーに送らず、前の世代も作り終えない', async () => {
    for (const ids of [['n-1', 'n-2'], ['n-1']]) {
      const s = setup(ids.map(noteWith));
      let current = true;
      s.hooks.onEmbed = async () => {
        current = false;
      };
      const source = { checkModel: async () => {}, isCurrent: async () => current };
      await embedPendingNotes({ ...s.deps, source });
      expect(s.embedded).toHaveLength(1);
      expect(s.finished).toEqual([]);
    }
  });

  it('いまのモデルの世代で作り始め、まだ作り終えていない世代は初期構築の対象が尽きたら作り終えたと記録する', async () => {
    const s = setup([note('n-1')]);
    await embedPendingNotes(s.deps);
    expect(s.begun).toEqual([embeddingGeneration(model)]);
    expect(s.finished).toEqual([{ generation, at }]);
  });

  it('作り終えた世代は記録し直さない', async () => {
    const s = setup([note('n-1')], { builtAt: at });
    expect((await embedPendingNotes(s.deps)).state).toBe('ready');
    expect(s.finished).toEqual([]);
  });

  it('1 回で取り出す数より予約が多ければ、この回は取り出した分だけ作り、作り終えたとはしない', async () => {
    const notes = Array.from({ length: EMBEDDING_BATCH + 1 }, (_, i) => note(`n-${i}`));
    const s = setup(notes);
    expect(await embedPendingNotes(s.deps)).toMatchObject({
      embedded: EMBEDDING_BATCH,
      failed: [],
    });
    expect(s.reservations.size).toBe(1);
    expect(s.finished).toEqual([]);

    expect(await embedPendingNotes(s.deps)).toMatchObject({ embedded: 1, failed: [] });
    expect(s.finished).toEqual([{ generation, at }]);
  });
});

describe('embedPendingAttachments', () => {
  type Failure = Parameters<SemanticIndex['failAttachment']>[2];

  /** 添付ファイル（ID → 文字）を、ID の大きい順に取り出す索引。onEmbed で推論の失敗や時間のかかり方を差し込む */
  function setupAttachments(texts: Record<string, string>, builtAt: Date | null = at) {
    const saved = new Map<string, Parameters<SemanticIndex['replaceAttachment']>[2]>();
    const failures = new Map<string, Failure>();
    const begun = new Set<string>();
    const embedded: string[][] = [];
    const time = { now: at };
    const hooks = { builtAt, onEmbed: (_input: string): void => {} };
    const semantic = {
      generationBuiltAt: async () => hooks.builtAt,
      pendingAttachment: async (_generation: string, now: Date) => {
        const id = Object.keys(texts)
          .filter((key) => !saved.has(key) && (failures.get(key)?.nextAttemptAt ?? now) <= now)
          .sort()
          .at(-1);
        return id === undefined
          ? null
          : {
              attachmentId: id,
              filename: `${id}.docx`,
              text: texts[id] ?? '',
              attempts: failures.get(id)?.attempts ?? 0,
              interrupted: begun.has(id),
            };
      },
      replaceAttachment: async (
        id: string,
        _generation: string,
        chunks: Parameters<SemanticIndex['replaceAttachment']>[2],
      ) => {
        saved.set(id, chunks);
        begun.delete(id);
      },
      failAttachment: async (id: string, _generation: string, failure: Failure) => {
        failures.set(id, failure);
        begun.delete(id);
      },
      beginAttachment: async (id) => {
        begun.add(id);
      },
      postponeAttachment: async (id) => {
        begun.delete(id);
      },
    } satisfies Partial<SemanticIndex> as unknown as SemanticIndex;
    const embedder: Embedder = {
      model,
      embed: async (inputs) => {
        embedded.push(inputs);
        for (const input of inputs) hooks.onEmbed(input);
        return inputs.map(() => [1, 0, 0]);
      },
    };
    return {
      deps: { semantic, embedder, clock: { now: () => time.now } },
      saved,
      failures,
      embedded,
      time,
      hooks,
    };
  }

  it('途中で世代の行が消えたら（ほかのジョブ処理が新しい世代に替えた）、書けないファイルを作り直し続けずにやめる', async () => {
    const s = setupAttachments({ 'f-1': '一', 'f-0': '二' });
    s.hooks.onEmbed = () => {
      s.hooks.builtAt = null;
    };
    await embedPendingAttachments(s.deps);
    expect(s.embedded).toEqual([['検索文書: f-1.docx\n一']]);
  });

  it('まだ作っていない添付ファイルを、節に分けて 1 つずつ埋め込んで入れる。文字のない節だけなら空で作り終える', async () => {
    const s = setupAttachments({ 'f-1': '# 手順\n印を確かめる\n# 戻し方\n消す', 'f-0': ' \n' });
    expect(await embedPendingAttachments(s.deps)).toEqual({ embedded: 2, failed: [] });
    expect(s.embedded).toEqual([
      ['検索文書: f-1.docx\n# 手順\n印を確かめる'],
      ['検索文書: f-1.docx\n# 戻し方\n消す'],
    ]);
    expect(s.saved.get('f-1')).toEqual([
      { index: 0, excerpt: '# 手順\n印を確かめる', embedding: [1, 0, 0] },
      { index: 1, excerpt: '# 戻し方\n消す', embedding: [1, 0, 0] },
    ]);
    expect(s.saved.get('f-0')).toEqual([]);
  });

  it('いまの世代のノートを作り終えるまでは始めない', async () => {
    const s = setupAttachments({ 'f-1': '手順' }, null);
    expect(await embedPendingAttachments(s.deps)).toEqual({ embedded: 0, failed: [] });
    expect(s.embedded).toEqual([]);
  });

  it('そのファイルだけの失敗は、間をあけて（使い切ったら 1 日おきに）試し直し、ほかのファイルは作る', async () => {
    const s = setupAttachments({ 'f-1': '作れる', 'f-2': '壊れる' });
    s.hooks.onEmbed = (input) => {
      if (input.includes('壊れる')) throw new Error('このファイルだけ失敗');
    };
    const failure = (attempts: number, minutes: number) => ({
      attempts,
      reason: 'Error',
      nextAttemptAt: new Date(s.time.now.getTime() + minutes * 60_000),
    });
    expect(await embedPendingAttachments(s.deps)).toEqual({
      embedded: 1,
      failed: [{ attachmentId: 'f-2', ...failure(1, 1) }],
    });
    for (const [attempts, minutes] of [
      [2, 2],
      [3, 4],
      [4, 8],
      [5, 24 * 60],
      [6, 24 * 60],
    ] as const) {
      s.time.now = s.failures.get('f-2')?.nextAttemptAt ?? s.time.now;
      expect((await embedPendingAttachments(s.deps)).failed).toEqual([
        { attachmentId: 'f-2', ...failure(attempts, minutes) },
      ]);
    }
  });

  it('作っている途中でプロセスごと止まったファイルも、失敗した 1 回と数えて間をあけ、ほかのファイルを先に作る', async () => {
    const s = setupAttachments({ 'f-1': '作れる', 'f-2': '止まる' });
    const embed = s.deps.embedder.embed;
    // プロセスごと止まると、エラーも結果も返らない
    await new Promise<void>((stop) => {
      const embedder: Embedder = {
        model,
        embed: () => {
          stop();
          return new Promise(() => {});
        },
      };
      void embedPendingAttachments({ ...s.deps, embedder });
    });
    // 作っている途中のファイルを、失敗したことにはしない
    expect(s.failures.size).toBe(0);
    const embedder: Embedder = { model, embed };
    expect(await embedPendingAttachments({ ...s.deps, embedder })).toEqual({
      embedded: 1,
      failed: [
        {
          attachmentId: 'f-2',
          attempts: 1,
          reason: 'INTERRUPTED',
          nextAttemptAt: minutesLater(1),
        },
      ],
    });
    expect([...s.saved.keys()]).toEqual(['f-1']);
  });

  it('推論サーバーが止まっていれば、回数に数えずにその回をやめる。前の失敗の記録は残す', async () => {
    const failed = setupAttachments({ 'f-1': '手順' });
    failed.failures.set('f-1', { attempts: 2, reason: 'Error', nextAttemptAt: at });
    failed.hooks.onEmbed = () => {
      throw new Error('止まっている');
    };
    await expect(embedPendingAttachments(failed.deps)).rejects.toThrow('止まっている');
    expect(failed.failures.get('f-1')).toEqual({ attempts: 2, reason: 'Error', nextAttemptAt: at });

    const s = setupAttachments({ 'f-1': '手順' });
    s.hooks.onEmbed = () => {
      throw new Error('止まっている');
    };
    await expect(embedPendingAttachments(s.deps)).rejects.toThrow('止まっている');
    expect(s.failures.size).toBe(0);
  });

  it('推論サーバーのモデルが設定と違えば何も送らず、作っている間に設定が変わったら、残りの節を前のサーバーに送らない', async () => {
    const s = setupAttachments({ 'f-1': '# 手順\n印を確かめる\n# 戻し方\n消す' });
    let current = true;
    s.hooks.onEmbed = () => {
      current = false;
    };
    const source = {
      checkModel: async () => {
        throw new Error('モデルが違う');
      },
      isCurrent: async () => current,
    };
    await expect(embedPendingAttachments({ ...s.deps, source })).rejects.toThrow('モデルが違う');
    expect(s.embedded).toEqual([]);
    expect(s.failures.size).toBe(0);

    const matching = { ...source, checkModel: async () => {} };
    expect(await embedPendingAttachments({ ...s.deps, source: matching })).toEqual({
      embedded: 0,
      failed: [],
    });
    expect(s.embedded).toHaveLength(1);
    expect(s.saved.size).toBe(0);
  });

  it('始めてから 10 分を過ぎたら、次のファイルに取りかからない', async () => {
    const s = setupAttachments({ 'f-1': '一', 'f-2': '二' });
    s.hooks.onEmbed = () => {
      s.time.now = minutesLater(10);
    };
    expect(await embedPendingAttachments(s.deps)).toEqual({ embedded: 1, failed: [] });
    expect([...s.saved.keys()]).toEqual(['f-2']);
  });

  it('止めるよう頼まれたら、節の途中のファイルは書かずにやめ、失敗に数えない', async () => {
    const s = setupAttachments({ 'f-1': '# 手順\n印を確かめる\n# 戻し方\n消す' });
    const stopping = { aborted: false };
    s.hooks.onEmbed = () => {
      stopping.aborted = true;
    };
    expect(await embedPendingAttachments({ ...s.deps, stopping })).toEqual({
      embedded: 0,
      failed: [],
    });
    expect(s.saved.size).toBe(0);
    expect(await s.deps.semantic.pendingAttachment('', at)).toMatchObject({
      attempts: 0,
      interrupted: false,
    });
  });

  it('止めるよう頼まれたら、最後の節まで作ったファイルは書き、次のファイルに取りかからない', async () => {
    const s = setupAttachments({ 'f-1': '一', 'f-2': '二' });
    const stopping = { aborted: false };
    s.hooks.onEmbed = () => {
      stopping.aborted = true;
    };
    expect(await embedPendingAttachments({ ...s.deps, stopping })).toEqual({
      embedded: 1,
      failed: [],
    });
    expect([...s.saved.keys()]).toEqual(['f-2']);
  });
});
