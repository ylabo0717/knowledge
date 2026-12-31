import {
  askedFactOf,
  type EmbeddingGeneration,
  type EmbeddingReservation,
  embeddingChunks,
  type NoteHeading,
  type NoteOwner,
  type SearchDocument,
  type SearchIndex,
  type SemanticChunk,
  type SemanticHit,
  type SemanticIndex,
  type SemanticQuery,
  tagKey,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 取り出した予約。なければ落とす */
function existing(reservation: EmbeddingReservation | undefined): EmbeddingReservation {
  if (reservation === undefined) throw new Error('予約がない');
  return reservation;
}

/** 添付ファイルの ID に使う通し番号 */
let files = 0;

/** 共通テストに渡すもの。意味検索は全文検索の索引の版と絞り込みの列を使うので、全文検索の索引も渡す */
export interface SemanticIndexFixture {
  index: SemanticIndex;
  /** 同じ検索のモジュールの全文検索の索引 */
  documents: SearchIndex;
  /** ノートの持ち主にするユーザー */
  owner: NoteOwner;
  /** owner とは別のユーザー */
  other: NoteOwner;
  /** 節の埋め込みの次元 */
  dimensions: number;
}

/**
 * 意味検索の索引の接続口に共通のテスト。どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 * 索引にはほかのテストのノートも残るので、テストごとに新しい世代を作り、その世代の中で確かめる
 */
export function describeSemanticIndex(name: string, create: () => Promise<SemanticIndexFixture>) {
  describe(`SemanticIndex: ${name}`, () => {
    const at = new Date('2026-12-19T10:00:00.000+09:00');

    /** 次元ごとの重みから、L2 正規化したベクトルを作る */
    const vec = (f: SemanticIndexFixture, weights: Record<number, number>) => {
      const v = new Array<number>(f.dimensions).fill(0);
      for (const [i, w] of Object.entries(weights)) v[Number(i)] = w;
      const norm = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
      return v.map((x) => x / norm);
    };

    const chunk = (index: number, embedding: number[]): SemanticChunk => ({
      index,
      anchor: index === 0 ? null : `a-${index}`,
      start: index * 10,
      end: index * 10 + 5,
      embedding,
    });

    /** 全文検索の索引にノートを入れ、その ID を返す */
    const indexed = async (f: SemanticIndexFixture, over: Partial<SearchDocument> = {}) => {
      const document: SearchDocument = {
        readerIds: [],
        noteId: crypto.randomUUID(),
        ownerId: f.owner.id,
        visibility: 'public',
        title: '題',
        body: '本文',
        headings: [],
        tagKeys: [],
        revision: 1,
        updatedAt: at,
        outdated: false,
        aiGenerated: false,
        attachmentIds: [],
        errorCodes: [],
        ...over,
      };
      await f.documents.upsert(document);
      return document.noteId;
    };

    /** このテストだけの世代 */
    const generationOf = (f: SemanticIndexFixture): EmbeddingGeneration => ({
      id: `test-${crypto.randomUUID()}`,
      model: { name: 'test-model', revision: crypto.randomUUID(), dimensions: f.dimensions },
      inputFormat: 1,
      chunking: 1,
    });

    /** このテストだけの世代を作り始め、それを返す */
    const newGeneration = async (f: SemanticIndexFixture) => {
      const generation = generationOf(f);
      await f.index.beginGeneration(generation, at);
      return generation;
    };

    /**
     * 2 つの世代が並ぶ状態（作り終えた前の世代と、作りかけのいまの世代）にして、その ID を返す。
     * 作りかけの世代は、ほかの世代を作り始めると消えるので、前の世代は作り終えておく
     */
    const twoGenerations = async (f: SemanticIndexFixture) => {
      const previous = await newGeneration(f);
      await f.index.finishGeneration(previous.id, at);
      const current = await newGeneration(f);
      return [previous.id, current.id] as const;
    };

    const minutesLater = (minutes: number) => new Date(at.getTime() + minutes * 60_000);

    /** 予約をすべて消す（ほかのテストの予約、再試行を待っている予約、隔離した予約も） */
    const releaseAll = async (f: SemanticIndexFixture) => {
      const generation = generationOf(f).id;
      for (const { noteId } of (await f.index.status(generation, 1_000_000)).failed) {
        await f.index.retry(noteId);
      }
      for (const r of await f.index.pending(1_000_000, minutesLater(60 * 24 * 365))) {
        await f.index.release(r);
      }
    };

    /** 予約を 1 つだけにして、それを返す */
    const reserveOnly = async (f: SemanticIndexFixture) => {
      await releaseAll(f);
      const noteId = crypto.randomUUID();
      await f.index.reserve(noteId, at);
      const [reservation] = await f.index.pending(10, at);
      if (reservation === undefined) throw new Error('予約がない');
      return reservation;
    };

    /** ノートが予約されているか */
    const isReserved = async (f: SemanticIndexFixture, noteId: string) =>
      (await f.index.pending(1_000_000, at)).some((r) => r.noteId === noteId);

    const query = (
      f: SemanticIndexFixture,
      generation: string,
      over: Partial<SemanticQuery> & Pick<SemanticQuery, 'vector'>,
    ): SemanticQuery => ({
      generation,
      readableBy: f.owner.id,
      minSimilarity: 0.1,
      limit: 100,
      ...over,
    });

    /** 本文の節の見出しのアンカー */
    const anchorOf = (hit: SemanticHit) => ('chunk' in hit ? hit.chunk.anchor : undefined);

    /** 見つけたノートと、本文の節の番号か添付ファイルの ID */
    const found = (hits: SemanticHit[]) =>
      hits.map((hit) => [
        hit.noteId,
        'chunk' in hit ? hit.chunk.index : hit.attachment.attachmentId,
      ]);

    it('近い順に、ノートごとに一番近い節 1 つと、その版・範囲・類似度を返す', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      const a = await indexed(f, { revision: 3 });
      const b = await indexed(f);
      await f.index.replace({
        noteId: a,
        revision: 3,
        generation: g,
        chunks: [
          chunk(0, vec(f, { 1: 1 })),
          chunk(1, vec(f, { 0: 1 })),
          chunk(2, vec(f, { 0: 1, 1: 1 })),
        ],
      });
      await f.index.replace({
        noteId: b,
        revision: 1,
        generation: g,
        chunks: [chunk(0, vec(f, { 0: 1, 2: 3 }))],
      });
      const hits = await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }) }));
      expect(found(hits)).toEqual([
        [a, 1],
        [b, 0],
      ]);
      expect(hits[0]).toMatchObject({
        noteId: a,
        revision: 3,
        chunk: { index: 1, anchor: 'a-1', start: 10, end: 15 },
      });
      expect(hits[0]?.similarity).toBeCloseTo(1, 5);
      expect(hits[1]?.similarity).toBeCloseTo(1 / Math.sqrt(10), 5);
    });

    it('見つけたノートに、節を作った版の原文と見出し（全文検索の索引に入れたもの）を添える', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      const headings: NoteHeading[] = [{ depth: 2, text: '手順', anchor: 'a-1', offset: 5 }];
      const a = await indexed(f, { body: '書き出し\n## 手順\n本文', headings });
      await f.index.replace({
        noteId: a,
        revision: 1,
        generation: g,
        chunks: [chunk(1, vec(f, { 0: 1 }))],
      });
      const [hit] = await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }) }));
      expect(hit).toMatchObject({ noteId: a, body: '書き出し\n## 手順\n本文', headings });
    });

    /** 公開中の版を中核の embeddingChunks と同じく節に分け、節ごとの埋め込みを weights で決めて索引に入れる */
    const indexedSections = async (
      f: SemanticIndexFixture,
      g: string,
      document: Pick<SearchDocument, 'title' | 'body'>,
      weights: (text: string) => Record<number, number>,
    ) => {
      const headings: NoteHeading[] = [...document.body.matchAll(/^(#{1,6}) (.+)$/gm)].map((m) => ({
        depth: m[1]?.length ?? 0,
        text: m[2] ?? '',
        anchor: `a-${m[2]}`,
        offset: m.index,
      }));
      const noteId = await indexed(f, { ...document, headings });
      await f.index.replace({
        noteId,
        revision: 1,
        generation: g,
        chunks: embeddingChunks({ ...document, headings }).map(({ text, ...c }) => ({
          ...c,
          embedding: vec(f, weights(text)),
        })),
      });
      return noteId;
    };

    it('identifiers を渡すと、埋め込んだ文字（題・見出しの階層・節の本文）にどの識別子も識別子全体で含む節だけを使う', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      // 二重処理の節ほど検索語に近い。ERR_43 の節が一番近いが、ERR_42 を探すなら ERR_42 の見出しの下の節を返す
      const nearest = (text: string): Record<number, number> =>
        text.includes('ERR_43') ? { 0: 1 } : text.includes('二重') ? { 0: 2, 1: 1 } : { 1: 1 };
      const mixed = await indexedSections(
        f,
        g,
        {
          title: 'エラーの対処',
          body: '# ERR_42\n\n## 二重実行を防ぐ\n\n二重に処理しない\n\n# ERR_43\n\n二重に処理しない',
        },
        nearest,
      );
      const similar = await indexedSections(
        f,
        g,
        { title: 'ERR_420 と ERR_42A の対処', body: '二重に処理しない' },
        () => ({ 0: 1 }),
      );
      const titled = await indexedSections(
        f,
        g,
        { title: 'ERR_42 の手順', body: '再実行する' },
        () => ({ 0: 1, 1: 3 }),
      );
      const hits = await f.index.search(
        query(f, g, { vector: vec(f, { 0: 1 }), identifiers: ['err_42'] }),
      );
      expect(hits.map((hit) => [hit.noteId, anchorOf(hit)])).toEqual([
        [mixed, 'a-二重実行を防ぐ'],
        [titled, null],
      ]);
      // 識別子で外れた近いノート（similar）は上限を使わない
      expect(
        found(
          await f.index.search(
            query(f, g, { vector: vec(f, { 0: 1 }), identifiers: ['ERR_42'], limit: 1 }),
          ),
        ),
      ).toEqual([[mixed, found(hits)[0]?.[1]]]);
      expect(
        (await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }) }))).map((hit) => hit.noteId),
      ).toContain(similar);
    });

    it('identifiers を含む節が、含まない多くの節より遠くても見つける（上限は識別子を含む節で数える）', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      // ERR_43〜ERR_52 の節が近く、ERR_42 の節だけが遠い。どのノートも ERR_42 を本文に含む
      const sections = Array.from({ length: 10 }, (_, i) => `## ERR_${43 + i}\n\n手順 ${i}`);
      const far = await indexedSections(
        f,
        g,
        { title: '一覧', body: [...sections, '## ERR_42\n\n手順'].join('\n\n') },
        (text): Record<number, number> => (text.includes('ERR_42') ? { 0: 1, 1: 3 } : { 0: 1 }),
      );
      const others: string[] = [];
      for (let i = 0; i < 3; i++) {
        others.push(
          await indexedSections(
            f,
            g,
            { title: `別の一覧 ${i}`, body: [...sections, 'ERR_42 は別のページ'].join('\n\n') },
            (text): Record<number, number> => (text.includes('ERR_42 は') ? { 1: 1 } : { 0: 1 }),
          ),
        );
      }
      const hits = await f.index.search(
        query(f, g, { vector: vec(f, { 0: 1 }), identifiers: ['ERR_42'], limit: 1 }),
      );
      expect(hits.map((hit) => [hit.noteId, anchorOf(hit)])).toEqual([[far, 'a-ERR_42']]);
      expect(others).not.toContain(hits[0]?.noteId);
    });

    it('長い節を上限で切った境目が識別子の途中にあっても、本文の続きを見て識別子全体で照合する（ERR_420 は ERR_42 ではない）', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      // 空行のない長い本文は上限（800 文字）ごとに切るので、1 つ目の節は ERR_420 の途中の ERR_42 で終わる
      await indexedSections(
        f,
        g,
        { title: '長い記録', body: `${'x'.repeat(793)} ERR_420 の原因` },
        () => ({ 0: 1 }),
      );
      expect(
        await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }), identifiers: ['ERR_42'] })),
      ).toEqual([]);
    });

    /** 題と本文が 1 つずつの節になるノートを、どれも検索語に同じ近さで入れ、条件に合うものの題を返す */
    const titlesMeeting = async (
      notes: Pick<SearchDocument, 'title' | 'body'>[],
      q: Pick<SemanticQuery, 'identifiers' | 'times' | 'asked'>,
    ) => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      const titles = new Map<string, string>();
      for (const note of notes) {
        titles.set(await indexedSections(f, g, note, () => ({ 0: 1 })), note.title);
      }
      const hits = await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }), ...q }));
      return hits.map((hit) => titles.get(hit.noteId)).toSorted();
    };

    it('times を渡すと、同じ値の節と、題にも節にも同じ単位の値がない節だけを使う（全角と半角、桁区切りは区別しない）', async () => {
      const notes = [
        { title: 'a 全角', body: '１８０日を引き継ぎます' },
        { title: 'b 半角', body: '180 日まで' },
        { title: 'c 書いていない', body: '日数は引き継ぎます' },
        { title: 'd 一桁多い', body: '1800日まで' },
        { title: 'e 桁区切り', body: '1,180日まで' },
        { title: 'f 別の日数', body: '180人で90日まで' },
        { title: 'g 題に別の日数 ９０日', body: '日数は引き継ぎます' },
        { title: 'h ほかの節に別の日数', body: '日数は引き継ぎます\n\n## 上限\n\n９０日' },
      ];
      expect(await titlesMeeting(notes, { times: [{ unit: 'days', values: [180] }] })).toEqual([
        'a 全角',
        'b 半角',
        'c 書いていない',
        'h ほかの節に別の日数',
      ]);
    });

    it('年は書き方によらず値で比べ、違う年のノートは使わない。識別子と一緒なら、どちらの条件も満たす節だけを使う', async () => {
      const notes = [
        { title: '棚卸し 2023', body: 'ERR_42 の復旧' },
        { title: '令和5年度の棚卸し', body: 'ERR_42 の復旧' },
        { title: '棚卸し', body: 'ERR_42 の復旧' },
        { title: '一覧（2024-04-01）', body: 'ERR_42 の復旧' },
        { title: '似た番号', body: '2024年の ERR_420 の復旧' },
      ];
      const times = [{ unit: 'year' as const, values: [2024] }];
      expect(await titlesMeeting(notes, { times, identifiers: ['ERR_42'] })).toEqual([
        '一覧（2024-04-01）',
        '棚卸し',
      ]);
      expect(
        await titlesMeeting([...notes, { title: '棚卸し 2024', body: 'ERR_42 の復旧' }], {
          times,
          identifiers: ['ERR_42'],
        }),
      ).toEqual(['一覧（2024-04-01）', '棚卸し', '棚卸し 2024']);
    });

    it('asked を渡すと、求めている事実を題・見出し・節に書いた節だけを使う。日付の条件と一緒なら、どちらも満たす節だけを使う', async () => {
      const notes = [
        { title: 'a 答え', body: '山田花子は1950年に生まれた' },
        { title: 'b 出生地だけ', body: '山田花子は京都で生まれた' },
        { title: 'c 別の人', body: '佐藤次郎は1950年に生まれた' },
        { title: 'd 山田花子（1950年 - 2020年）', body: '日本の作家' },
        { title: 'e ほかの節に答え', body: '京都の作家\n\n## 略歴\n\n山田花子は1950年に生まれた' },
        { title: 'f 別の年', body: '山田花子は1951年に生まれた' },
      ];
      const asked = askedFactOf('山田花子はいつ生まれた？');
      expect(await titlesMeeting(notes, { asked })).toEqual([
        'a 答え',
        'd 山田花子（1950年 - 2020年）',
        'e ほかの節に答え',
        'f 別の年',
      ]);
      expect(
        await titlesMeeting(notes, { asked, times: [{ unit: 'year', values: [1950] }] }),
      ).toEqual(['a 答え', 'd 山田花子（1950年 - 2020年）', 'e ほかの節に答え']);
      expect(await titlesMeeting(notes, { asked: undefined })).toHaveLength(notes.length);
    });

    it('generationBuiltAt は、作り終えた世代の日時を返し、作っている途中か記録のない世代なら null', async () => {
      const f = await create();
      const generation = await newGeneration(f);
      expect(await f.index.generationBuiltAt(generation.id)).toBeNull();
      expect(await f.index.generationBuiltAt(`test-${crypto.randomUUID()}`)).toBeNull();
      await f.index.finishGeneration(generation.id, at);
      expect(await f.index.generationBuiltAt(generation.id)).toEqual(at);
      await releaseAll(f);
    });

    it('同じ近さならノートの ID の順に並べ、limit のノートの数まで返す', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const id = await indexed(f);
        ids.push(id);
        await f.index.replace({
          noteId: id,
          revision: 1,
          generation: g,
          chunks: [chunk(0, vec(f, { 0: 1 }))],
        });
      }
      const hits = await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }), limit: 2 }));
      expect(hits.map((hit) => hit.noteId)).toEqual(ids.sort().slice(0, 2));
    });

    it('類似度が下限より小さい節は使わない。同じノートのほかの節が下限以上なら、その節を返す', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      const a = await indexed(f);
      const b = await indexed(f);
      await f.index.replace({
        noteId: a,
        revision: 1,
        generation: g,
        chunks: [chunk(0, vec(f, { 1: 1 })), chunk(1, vec(f, { 0: 1, 1: 1 }))],
      });
      await f.index.replace({
        noteId: b,
        revision: 1,
        generation: g,
        chunks: [chunk(0, vec(f, { 2: 1 }))],
      });
      const hits = await f.index.search(
        query(f, g, { vector: vec(f, { 0: 1 }), minSimilarity: 0.7 }),
      );
      expect(found(hits)).toEqual([[a, 1]]);
      // 下限ちょうど（1/√2）より大きい下限なら、どの節も使わない
      expect(
        await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }), minSimilarity: 0.71 })),
      ).toEqual([]);
    });

    it('ほかの世代の節は使わない', async () => {
      const f = await create();
      const [g1, g2] = await twoGenerations(f);
      const a = await indexed(f);
      const b = await indexed(f);
      await f.index.replace({
        noteId: a,
        revision: 1,
        generation: g1,
        chunks: [chunk(0, vec(f, { 0: 1 }))],
      });
      await f.index.replace({
        noteId: b,
        revision: 1,
        generation: g2,
        chunks: [chunk(0, vec(f, { 0: 1 }))],
      });
      expect(found(await f.index.search(query(f, g2, { vector: vec(f, { 0: 1 }) })))).toEqual([
        [b, 0],
      ]);
    });

    it('全文検索の索引に入れた版と違う版の節と、索引にないノートの節は返さない', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      // 公開し直して、全文検索の索引は版 2 になったが、節はまだ版 1
      const republished = await indexed(f, { revision: 2 });
      // ゴミ箱に移して、全文検索の索引から外れた
      const trashed = crypto.randomUUID();
      for (const noteId of [republished, trashed]) {
        await f.index.replace({
          noteId,
          revision: 1,
          generation: g,
          chunks: [chunk(0, vec(f, { 0: 1 }))],
        });
      }
      const search = () => f.index.search(query(f, g, { vector: vec(f, { 0: 1 }) }));
      expect(await search()).toEqual([]);
      await f.index.replace({
        noteId: republished,
        revision: 2,
        generation: g,
        chunks: [chunk(0, vec(f, { 0: 1 }))],
      });
      expect(found(await search())).toEqual([[republished, 0]]);
    });

    it('他人の非公開ノートと、指定されていない指定した人だけのノートは返さず、自分の非公開ノートと指定されたノートは返す。持ち主・タグ・更新日時・ID の集合で絞る', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      const tag = tagKey(`意味-${crypto.randomUUID()}`);
      const notes = {
        mine: await indexed(f, { tagKeys: [tag] }),
        minePrivate: await indexed(f, { visibility: 'private' }),
        others: await indexed(f, { ownerId: f.other.id, tagKeys: [tag] }),
        othersPrivate: await indexed(f, { ownerId: f.other.id, visibility: 'private' }),
        chosen: await indexed(f, {
          ownerId: f.other.id,
          visibility: 'restricted',
          readerIds: [f.owner.id],
        }),
        notChosen: await indexed(f, { ownerId: f.other.id, visibility: 'restricted' }),
        old: await indexed(f, { updatedAt: new Date(at.getTime() - 60_000) }),
      };
      for (const noteId of Object.values(notes)) {
        await f.index.replace({
          noteId,
          revision: 1,
          generation: g,
          chunks: [chunk(0, vec(f, { 0: 1 }))],
        });
      }
      const ids = async (over: Partial<SemanticQuery>) =>
        (await f.index.search(query(f, g, { vector: vec(f, { 0: 1 }), ...over })))
          .map((hit) => hit.noteId)
          .sort();
      const sorted = (...xs: string[]) => xs.sort();
      expect(await ids({})).toEqual(
        sorted(notes.mine, notes.minePrivate, notes.others, notes.chosen, notes.old),
      );
      expect(await ids({ readableBy: f.other.id })).toEqual(
        sorted(
          notes.mine,
          notes.others,
          notes.othersPrivate,
          notes.chosen,
          notes.notChosen,
          notes.old,
        ),
      );
      expect(await ids({ ownerHandle: f.other.handle })).toEqual(
        sorted(notes.others, notes.chosen),
      );
      expect(await ids({ tag })).toEqual(sorted(notes.mine, notes.others));
      expect(await ids({ updatedSince: at })).toEqual(
        sorted(notes.mine, notes.minePrivate, notes.others, notes.chosen),
      );
      expect(await ids({ noteIds: [notes.others, notes.othersPrivate] })).toEqual([notes.others]);
      expect(await ids({ noteIds: [] })).toEqual([]);
    });

    it('上限を切る前に絞る（近いノートが絞り込みで外れても、遠いノートを返す）', async () => {
      const f = await create();
      const g = (await newGeneration(f)).id;
      const near = await indexed(f);
      const far = await indexed(f, { ownerId: f.other.id });
      await f.index.replace({
        noteId: near,
        revision: 1,
        generation: g,
        chunks: [chunk(0, vec(f, { 0: 1 }))],
      });
      await f.index.replace({
        noteId: far,
        revision: 1,
        generation: g,
        chunks: [chunk(0, vec(f, { 0: 1, 1: 1 }))],
      });
      const hits = await f.index.search(
        query(f, g, { vector: vec(f, { 0: 1 }), ownerHandle: f.other.handle, limit: 1 }),
      );
      expect(found(hits)).toEqual([[far, 0]]);

      await indexed(f, { noteId: near, aiGenerated: true });
      const byPeople = await f.index.search(
        query(f, g, { vector: vec(f, { 0: 1 }), excludeAiGenerated: true, limit: 1 }),
      );
      expect(found(byPeople)).toEqual([[far, 0]]);
    });

    it('replace はノート×世代の節を丸ごと入れ替え、何度呼んでも同じ。ほかの世代の節は変えない', async () => {
      const f = await create();
      const [g1, g2] = await twoGenerations(f);
      const a = await indexed(f);
      const search = (g: string, weights: Record<number, number>) =>
        f.index.search(query(f, g, { vector: vec(f, weights), minSimilarity: 0.9 }));
      await f.index.replace({
        noteId: a,
        revision: 1,
        generation: g1,
        chunks: [chunk(0, vec(f, { 0: 1 })), chunk(1, vec(f, { 1: 1 }))],
      });
      await f.index.replace({
        noteId: a,
        revision: 1,
        generation: g2,
        chunks: [chunk(0, vec(f, { 1: 1 }))],
      });
      expect(found(await search(g1, { 1: 1 }))).toEqual([[a, 1]]);

      const shorter = {
        noteId: a,
        revision: 1,
        generation: g1,
        chunks: [chunk(0, vec(f, { 0: 1 }))],
      };
      await f.index.replace(shorter);
      await f.index.replace(shorter);
      expect(await search(g1, { 1: 1 })).toEqual([]);
      expect(found(await search(g1, { 0: 1 }))).toEqual([[a, 0]]);
      expect(found(await search(g2, { 1: 1 }))).toEqual([[a, 0]]);

      await f.index.replace({ noteId: a, revision: 1, generation: g1, chunks: [] });
      expect(await search(g1, { 0: 1 })).toEqual([]);
      expect(found(await search(g2, { 1: 1 }))).toEqual([[a, 0]]);
    });

    it('remove はノートのどの世代の節も消し、ほかのノートの節は残す。なければ何もしない', async () => {
      const f = await create();
      const [g1, g2] = await twoGenerations(f);
      const a = await indexed(f);
      const b = await indexed(f);
      for (const generation of [g1, g2]) {
        for (const noteId of [a, b]) {
          await f.index.replace({
            noteId,
            revision: 1,
            generation,
            chunks: [chunk(0, vec(f, { 0: 1 }))],
          });
        }
      }
      await f.index.remove(a);
      await f.index.remove(crypto.randomUUID());
      for (const generation of [g1, g2]) {
        expect(
          found(await f.index.search(query(f, generation, { vector: vec(f, { 0: 1 }) }))),
        ).toEqual([[b, 0]]);
      }
    });

    it('予約を ticket の順に返し、取り出したあとに予約し直したノートは、取り出した予約では消さない', async () => {
      const f = await create();
      const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
      const mine = async () =>
        (await f.index.pending(1_000_000, at)).filter((r) => r.noteId === a || r.noteId === b);
      await f.index.reserve(a, at);
      await f.index.reserve(b, at);
      const [takenA, takenB] = await mine();
      expect([takenA?.noteId, takenB?.noteId]).toEqual([a, b]);

      // 取り出したあとに b を予約し直すと、b は a より後ろのまま、ticket が新しくなる
      await f.index.reserve(b, at);
      await f.index.release(existing(takenA));
      await f.index.release(existing(takenB));
      const [left] = await mine();
      expect((await mine()).map((r) => r.noteId)).toEqual([b]);
      expect(left?.ticket).toBeGreaterThan(takenB?.ticket ?? 0);

      await f.index.release(existing(left));
      expect(await mine()).toEqual([]);
    });

    it('予約し直したノートは、ほかのノートより後ろに回る', async () => {
      const f = await create();
      const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
      await f.index.reserve(a, at);
      await f.index.reserve(b, at);
      await f.index.reserve(a, at);
      const mine = (await f.index.pending(1_000_000, at)).filter(
        (r) => r.noteId === a || r.noteId === b,
      );
      expect(mine.map((r) => r.noteId)).toEqual([b, a]);
      for (const r of mine) await f.index.release(r);
    });

    it('beginGeneration は新しい世代なら記録して全文検索の索引のノートをすべて予約し、記録済みなら何もしない', async () => {
      const f = await create();
      const a = await indexed(f);
      const isPending = async () =>
        (await f.index.pending(1_000_000, at)).find((r) => r.noteId === a);
      const generation: EmbeddingGeneration = {
        id: `test-${crypto.randomUUID()}`,
        model: { name: 'test-model', revision: 'r', dimensions: f.dimensions },
        inputFormat: 1,
        chunking: 1,
      };
      expect(await isPending()).toBeUndefined();
      expect(await f.index.beginGeneration(generation, at)).toEqual({ builtAt: null });
      const reservation = await isPending();
      expect(reservation).toBeDefined();
      await f.index.release(existing(reservation));

      expect(await f.index.beginGeneration(generation, at)).toEqual({ builtAt: null });
      expect(await isPending()).toBeUndefined();
    });

    it('finishGeneration は作り終えた日時を一度だけ記録し、ほかの世代の記録と節を消す', async () => {
      const f = await create();
      const old = await newGeneration(f);
      await f.index.finishGeneration(old.id, at);
      const current = await newGeneration(f);
      const a = await indexed(f);
      for (const generation of [old.id, current.id]) {
        await f.index.replace({
          noteId: a,
          revision: 1,
          generation,
          chunks: [chunk(0, vec(f, { 0: 1 }))],
        });
      }
      await f.index.finishGeneration(current.id, at);
      await f.index.finishGeneration(current.id, new Date(at.getTime() + 60_000));
      expect(await f.index.beginGeneration(current, at)).toEqual({ builtAt: at });
      expect(
        found(await f.index.search(query(f, current.id, { vector: vec(f, { 0: 1 }) }))),
      ).toEqual([[a, 0]]);
      expect(await f.index.search(query(f, old.id, { vector: vec(f, { 0: 1 }) }))).toEqual([]);
      // 古い世代の記録も消えたので、作り始め直すと作り終えていない世代になる
      expect(await f.index.beginGeneration(old, at)).toEqual({ builtAt: null });
      await releaseAll(f);
    });

    it('beginGeneration は、ほかの世代を作っている間に戻った作り終えた世代を作り直し、作りかけの世代を消す', async () => {
      const f = await create();
      const a = await indexed(f);
      const previous = await newGeneration(f);
      await f.index.finishGeneration(previous.id, at);
      // 別のモデルに変えて作り始め、作り終える前に前のモデルに戻した。その間に書いた節は、作りかけの世代にしかない
      const abandoned = await newGeneration(f);
      await f.index.replace({
        noteId: a,
        revision: 1,
        generation: abandoned.id,
        chunks: [chunk(0, vec(f, { 0: 1 }))],
      });
      await releaseAll(f);
      expect(await f.index.beginGeneration(previous, at)).toEqual({ builtAt: null });
      expect(await isReserved(f, a)).toBe(true);
      expect(await f.index.search(query(f, abandoned.id, { vector: vec(f, { 0: 1 }) }))).toEqual(
        [],
      );
      // 作り直しを始めたあとは、ほかの世代がないので、もう一度呼んでも予約し直さない
      await releaseAll(f);
      expect(await f.index.beginGeneration(previous, at)).toEqual({ builtAt: null });
      expect(await isReserved(f, a)).toBe(false);
    });

    it('beginGeneration は、作るのをやめて消えた世代にまた変えると、その世代を初めから作る', async () => {
      const f = await create();
      const a = await indexed(f);
      const previous = await newGeneration(f);
      await f.index.finishGeneration(previous.id, at);
      const abandoned = await newGeneration(f);
      await f.index.beginGeneration(previous, at);
      await releaseAll(f);
      expect(await f.index.beginGeneration(abandoned, at)).toEqual({ builtAt: null });
      expect(await isReserved(f, a)).toBe(true);
      await releaseAll(f);
    });

    it('失敗した予約は、次に試す時刻まで取り出さない。ほかの予約は取り出せる', async () => {
      const f = await create();
      const failed = await reserveOnly(f);
      const other = crypto.randomUUID();
      await f.index.reserve(other, at);
      const failure = { attempts: 1, reason: 'EmbeddingError HTTP_413' };
      expect(await f.index.fail(failed, { ...failure, nextAttemptAt: minutesLater(1) }, at)).toBe(
        true,
      );

      const taken = async (now: Date) => (await f.index.pending(10, now)).map((r) => r.noteId);
      expect(await taken(new Date(minutesLater(1).getTime() - 1))).toEqual([other]);
      expect(await taken(minutesLater(1))).toEqual([failed.noteId, other]);
      expect((await f.index.pending(1, minutesLater(1)))[0]?.attempts).toBe(1);
      await releaseAll(f);
    });

    it('次に試す時刻のない失敗は隔離し、取り出さない。retry で失敗していない予約に戻り、何度呼んでも同じ', async () => {
      const f = await create();
      const failed = await reserveOnly(f);
      await f.index.fail(failed, { attempts: 5, reason: 'Error', nextAttemptAt: null }, at);
      const later = minutesLater(60 * 24);
      expect(await f.index.pending(10, later)).toEqual([]);

      await f.index.retry(failed.noteId);
      await f.index.retry(failed.noteId);
      expect(await f.index.pending(10, at)).toEqual([failed]);
      // 隔離していない予約の待ち時間は変えない。予約のないノートと形の違う ID には何もしない
      const waiting = { attempts: 1, reason: 'Error', nextAttemptAt: minutesLater(1) };
      await f.index.fail(failed, waiting, at);
      await f.index.retry(failed.noteId);
      await f.index.retry(crypto.randomUUID());
      await f.index.retry('not-a-uuid');
      expect(await f.index.pending(10, at)).toEqual([]);
      await releaseAll(f);
    });

    it('失敗した予約や隔離した予約も、予約し直せば（公開し直したなど）失敗していないものとして取り出せる', async () => {
      const f = await create();
      const failed = await reserveOnly(f);
      await f.index.fail(failed, { attempts: 5, reason: 'Error', nextAttemptAt: null }, at);
      await f.index.reserve(failed.noteId, minutesLater(1));
      const [again] = await f.index.pending(10, at);
      expect(again).toMatchObject({ noteId: failed.noteId, attempts: 0 });
      expect(again?.ticket).toBeGreaterThan(failed.ticket);
      await releaseAll(f);
    });

    it('取り出したあとに予約し直したノートには、取り出した分の失敗を書かない', async () => {
      const f = await create();
      const taken = await reserveOnly(f);
      await f.index.reserve(taken.noteId, at);
      expect(
        await f.index.fail(taken, { attempts: 5, reason: 'Error', nextAttemptAt: null }, at),
      ).toBe(false);
      expect(await f.index.pending(10, at)).toMatchObject([{ noteId: taken.noteId, attempts: 0 }]);
      await releaseAll(f);
    });

    it('postpone は予約を後ろに回し、失敗した回数は変えない', async () => {
      const f = await create();
      const first = await reserveOnly(f);
      const second = crypto.randomUUID();
      await f.index.reserve(second, at);
      const failure = { attempts: 2, reason: 'Error', nextAttemptAt: at };
      await f.index.fail(first, failure, at);
      await f.index.postpone(first);
      expect(await f.index.pending(10, at)).toMatchObject([
        { noteId: second, attempts: 0 },
        { noteId: first.noteId, attempts: 2 },
      ]);
      await releaseAll(f);
    });

    it('begin の印は、失敗の記録と状態を変えず、postpone・fail・reserve・世代の作り始めで消える。予約し直したあとの begin は何もしない', async () => {
      const f = await create();
      const reserved = await reserveOnly(f);
      const taken = async () => existing((await f.index.pending(10, at))[0]);
      expect(reserved.interrupted).toBe(false);
      const begin = async () => {
        await f.index.begin(await taken());
        expect(await taken()).toMatchObject({ attempts: 0, interrupted: true });
      };
      await begin();
      expect((await f.index.status('', 10)).failed).toEqual([]);
      await f.index.postpone(await taken());
      expect((await taken()).interrupted).toBe(false);

      await begin();
      await f.index.fail(await taken(), { attempts: 1, reason: 'Error', nextAttemptAt: at }, at);
      expect(await taken()).toMatchObject({ attempts: 1, interrupted: false });

      const old = await taken();
      await f.index.begin(old);
      expect(await taken()).toMatchObject({ attempts: 1, interrupted: true });
      await f.index.reserve(old.noteId, at);
      expect((await taken()).interrupted).toBe(false);
      await f.index.begin(old);
      expect((await taken()).interrupted).toBe(false);
      await releaseAll(f);

      const noteId = await indexed(f);
      await f.index.reserve(noteId, at);
      await begin();
      await newGeneration(f);
      const mine = (await f.index.pending(1_000_000, at)).find((r) => r.noteId === noteId);
      expect(mine?.interrupted).toBe(false);
      await releaseAll(f);
    });

    it('initialBuild は、世代を作り始めたときに索引にあったノートの残りと隔離を数え、あとからの予約は数えない', async () => {
      const f = await create();
      await releaseAll(f);
      const [a, b] = [await indexed(f), await indexed(f)];
      await newGeneration(f);
      const begun = await f.index.initialBuild();
      expect(begun.quarantined).toBe(0);
      expect(begun.remaining).toBe(begun.indexed);

      // 作り始めたあとの新しいノートの予約は、初期構築の残りではない
      await f.index.reserve(crypto.randomUUID(), at);
      expect(await f.index.initialBuild()).toEqual(begun);
      // 初期構築の対象を予約し直しても（公開し直したなど）、対象のまま
      await f.index.reserve(a, at);
      expect(await f.index.initialBuild()).toEqual(begun);

      for (const r of await f.index.pending(1_000_000, at)) {
        if (r.noteId === a || r.noteId === b) {
          const nextAttemptAt = r.noteId === a ? null : minutesLater(1);
          await f.index.fail(r, { attempts: 1, reason: 'Error', nextAttemptAt }, at);
        } else await f.index.release(r);
      }
      // 再試行を待っているノートは残り、隔離したノートは残りに数えない
      expect(await f.index.initialBuild()).toEqual({ ...begun, remaining: 1, quarantined: 1 });
      await releaseAll(f);
    });

    it('beginGeneration は、前のモデルで失敗・隔離した予約も、失敗していない初期構築の対象にする', async () => {
      const f = await create();
      await releaseAll(f);
      const a = await indexed(f);
      await f.index.reserve(a, at);
      const [taken] = await f.index.pending(10, at);
      if (taken === undefined) throw new Error('予約がない');
      await f.index.fail(taken, { attempts: 5, reason: 'Error', nextAttemptAt: null }, at);
      await newGeneration(f);
      expect(await f.index.initialBuild()).toMatchObject({ quarantined: 0 });
      expect((await f.index.pending(1_000_000, at)).find((r) => r.noteId === a)?.attempts).toBe(0);
      await releaseAll(f);
    });

    it('status は、世代の記録、まだ作っていない予約と隔離の数、最も古い予約の時刻、失敗したノート（隔離したものが先）を返す', async () => {
      const f = await create();
      await releaseAll(f);
      const generation = generationOf(f);
      const { index } = f;
      expect(await index.status(generation.id, 10)).toEqual({
        generation: null,
        pending: 0,
        quarantined: 0,
        oldestPendingAt: null,
        failed: [],
      });
      await index.beginGeneration(generation, at);
      await releaseAll(f);

      const [isolated, waiting, fresh] = [0, 1, 2].map(() => crypto.randomUUID()) as [
        string,
        string,
        string,
      ];
      await index.reserve(isolated, minutesLater(-30));
      await index.reserve(waiting, minutesLater(-20));
      await index.reserve(fresh, minutesLater(-10));
      const failure = { attempts: 1, reason: 'Error', nextAttemptAt: minutesLater(1) };
      const quarantine = { attempts: 5, reason: 'EmbeddingError TIMEOUT', nextAttemptAt: null };
      for (const r of await index.pending(10, at)) {
        if (r.noteId === isolated) await index.fail(r, quarantine, at);
        if (r.noteId === waiting) await index.fail(r, failure, at);
      }
      const status = await index.status(generation.id, 10);
      expect(status).toEqual({
        generation: { builtAt: null },
        pending: 2,
        quarantined: 1,
        // 隔離した予約は数えない
        oldestPendingAt: minutesLater(-20),
        failed: [
          { noteId: isolated, ...quarantine },
          { noteId: waiting, ...failure },
        ],
      });
      expect((await index.status(generation.id, 1)).failed).toEqual(status.failed.slice(0, 1));

      // 予約し直しても、埋め込みが遅れ始めた時刻は変えない
      await index.reserve(waiting, at);
      expect((await index.status(generation.id, 10)).oldestPendingAt).toEqual(minutesLater(-20));
      await index.finishGeneration(generation.id, at);
      expect((await index.status(generation.id, 10)).generation).toEqual({ builtAt: at });
      await releaseAll(f);
    });

    describe('添付ファイルの節', () => {
      /** あとに作ったものほど大きい添付ファイルの ID。ほかのテストのファイルより先に取り出される */
      const newFileId = () => `ffffffff-ffff-7fff-bfff-${(++files).toString(16).padStart(12, '0')}`;

      /** 添付ファイルの文字を全文検索の索引に入れ、その ID を返す */
      const indexedFile = async (f: SemanticIndexFixture, filename = '手順書.docx') => {
        const attachmentId = newFileId();
        await f.documents.upsertAttachment({ attachmentId, filename, text: `${filename} の文字` });
        return attachmentId;
      };

      const part = (index: number, embedding: number[], excerpt = `節 ${index}`) => ({
        index,
        excerpt,
        embedding,
      });

      it('withAttachments なら、本文と添付ファイルの中で一番近い節を、ノートごとに 1 つ返す', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const far = await indexedFile(f, '遠い.pdf');
        const near = await indexedFile(f, '近い.docx');
        const inFile = await indexed(f, { revision: 3, attachmentIds: [far, near] });
        const inBody = await indexed(f, { attachmentIds: [far] });
        await f.index.replaceAttachment(far, g, [part(0, vec(f, { 0: 1, 1: 3 }))], at);
        await f.index.replaceAttachment(
          near,
          g,
          [part(0, vec(f, { 1: 1 })), part(1, vec(f, { 0: 1 }), '印を確かめる')],
          at,
        );
        for (const [noteId, revision] of [
          [inFile, 3],
          [inBody, 1],
        ] as const) {
          await f.index.replace({
            noteId,
            revision,
            generation: g,
            chunks: [chunk(0, vec(f, { 0: 1, 1: 1 }))],
          });
        }
        const q = query(f, g, { vector: vec(f, { 0: 1 }) });
        const hits = await f.index.search({ ...q, withAttachments: true });
        expect(found(hits)).toEqual([
          [inFile, near],
          [inBody, 0],
        ]);
        expect(hits[0]).toMatchObject({
          revision: 3,
          attachment: { attachmentId: near, filename: '近い.docx', text: '印を確かめる' },
        });
        expect(hits[0]?.similarity).toBeCloseTo(1, 5);
        expect(found(await f.index.search({ ...q, withAttachments: true, limit: 1 }))).toEqual([
          [inFile, near],
        ]);
        // 渡さなければ本文の節だけを使う
        expect(new Set(found(await f.index.search(q)).map(([, at0]) => at0))).toEqual(new Set([0]));
      });

      it('本文の節がないノートも、添付ファイルの節で見つける。絞り込み・類似度の下限・世代は本文の節と同じ', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const file = await indexedFile(f);
        const mine = await indexed(f, {
          visibility: 'private',
          attachmentIds: [file],
          tagKeys: [tagKey('csv')],
        });
        const others = await indexed(f, {
          ownerId: f.other.id,
          visibility: 'private',
          attachmentIds: [file],
        });
        await f.index.replaceAttachment(file, g, [part(0, vec(f, { 0: 1, 1: 1 }))], at);
        const search = async (over: Partial<SemanticQuery> = {}) =>
          (
            await f.index.search(
              query(f, g, { vector: vec(f, { 0: 1 }), withAttachments: true, ...over }),
            )
          ).map((hit) => hit.noteId);
        expect(await search()).toEqual([mine]);
        expect(await search({ readableBy: f.other.id })).toEqual([others]);
        expect(await search({ tag: tagKey('csv') })).toEqual([mine]);
        expect(await search({ tag: tagKey('設計') })).toEqual([]);
        expect(await search({ minSimilarity: 0.8 })).toEqual([]);
        expect(await search({ generation: `${g}-other` })).toEqual([]);
      });

      it('identifiers は、ファイル名か節の文字に識別子全体で含む節だけを使う', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const file = await indexedFile(f, 'ERR_42 の手順.docx');
        const other = await indexedFile(f, '一覧.docx');
        const named = await indexed(f, { attachmentIds: [file] });
        const inText = await indexed(f, { attachmentIds: [other] });
        await f.index.replaceAttachment(file, g, [part(0, vec(f, { 0: 1 }))], at);
        await f.index.replaceAttachment(
          other,
          g,
          [
            part(0, vec(f, { 0: 1 }), 'ERR_420 の説明'),
            part(1, vec(f, { 0: 1, 1: 1 }), 'err_42 の説明'),
          ],
          at,
        );
        const hits = await f.index.search(
          query(f, g, {
            vector: vec(f, { 0: 1 }),
            identifiers: ['ERR_42'],
            withAttachments: true,
          }),
        );
        expect(found(hits)).toEqual([
          [named, file],
          [inText, other],
        ]);
        expect(hits[1]).toMatchObject({ attachment: { text: 'err_42 の説明' } });
      });

      it('times は、ノートの題・ファイル名・節の文字に、同じ値があるか、同じ単位の値がない節だけを使う', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const add = async (
          filename: string,
          parts: string[],
          note: Partial<Pick<SearchDocument, 'title' | 'body'>> = {},
        ) => {
          const file = newFileId();
          await f.documents.upsertAttachment({
            attachmentId: file,
            filename,
            text: parts.join('\n'),
          });
          await f.index.replaceAttachment(
            file,
            g,
            parts.map((text, i) => part(i, vec(f, i === 0 ? { 0: 1 } : { 1: 1 }), text)),
            at,
          );
          return indexed(f, { title: '資料', body: '資料です', ...note, attachmentIds: [file] });
        };
        const wanted = [
          await add('手順 ２０２４年.docx', ['手順']),
          await add('a.docx', ['2024年の手順']),
          await add('b.docx', ['手順']),
          await add('令和6年.docx', ['手順']),
          await add('c.docx', ['手順', '2023年度版']),
          await add('d.docx', ['手順'], { body: '令和5年の資料' }),
        ];
        await add('手順 2023.docx', ['手順']);
        await add('e.docx', ['2023年度版の手順']);
        await add('f.docx', ['手順'], { title: '2023年の資料' });
        const hits = await f.index.search(
          query(f, g, {
            vector: vec(f, { 0: 1 }),
            minSimilarity: 0.9,
            times: [{ unit: 'year', values: [2024] }],
            withAttachments: true,
          }),
        );
        expect(hits.map((hit) => hit.noteId).toSorted()).toEqual(wanted.toSorted());
      });

      it('asked は、ノートの題・ファイル名・節の文字に、求めている事実を書いた節だけを使う。書いていない近い節がいくつあっても見つける', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const near = vec(f, { 0: 1 });
        const far = vec(f, { 0: 1, 1: 1 });
        const add = async (
          filename: string,
          parts: [text: string, embedding: number[]][],
          title = '資料',
        ) => {
          const file = await indexedFile(f, filename);
          const chunks = parts.map(([text, embedding], i) => part(i, embedding, text));
          await f.index.replaceAttachment(file, g, chunks, at);
          return [await indexed(f, { title, attachmentIds: [file] }), file];
        };
        const search = (limit: number) =>
          f.index.search(
            query(f, g, {
              vector: near,
              limit,
              asked: askedFactOf('山田花子はいつ生まれた？'),
              withAttachments: true,
            }),
          );
        await add('a.docx', [['山田花子は京都で生まれた', near]]);
        await add('b.docx', [['佐藤次郎は1950年に生まれた', near]]);
        const inText = await add('c.docx', [
          ['山田花子は京都で生まれた', near],
          ['山田花子は1950年に生まれた', far],
        ]);
        expect(found(await search(1))).toEqual([inText]);
        const inTitle = await add('d.docx', [['1950年に生まれた', near]], '山田花子');
        const inFilename = await add('山田花子（1950年生まれ）.docx', [['略歴', near]]);
        expect(found(await search(10)).toSorted()).toEqual(
          [inText, inTitle, inFilename].toSorted(),
        );
      });

      it('times に合わない近い節がいくつあっても、上限まで、合う遠い節で見つける', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const add = async (parts: ReturnType<typeof part>[]) => {
          const file = await indexedFile(f, '手順.docx');
          await f.index.replaceAttachment(file, g, parts, at);
          return [await indexed(f, { attachmentIds: [file] }), file];
        };
        const near = vec(f, { 0: 1 });
        await add([part(0, near, '2023年度版の手順')]);
        await add([part(0, near, '2022年度版の手順')]);
        const wanted = await add([
          part(0, near, '2023年度版の手順'),
          part(1, vec(f, { 0: 1, 1: 1 }), '手順'),
        ]);
        const hits = await f.index.search(
          query(f, g, {
            vector: near,
            limit: 1,
            times: [{ unit: 'year', values: [2024] }],
            withAttachments: true,
          }),
        );
        expect(found(hits)).toEqual([wanted]);
        expect(hits[0]).toMatchObject({ attachment: { text: '手順' } });
      });

      it('pendingAttachment は、ノートに付いた作り終えていないファイルを新しいものから返す。失敗したものは次に試す時刻まで返さない', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const older = await indexedFile(f);
        const newer = await indexedFile(f, '新しい.pdf');
        await indexed(f, { attachmentIds: [older, newer] });
        // どのノートにも付いていないファイルは作らない
        await indexedFile(f, '下書きだけ.pdf');
        expect(await f.index.pendingAttachment(g, at)).toEqual({
          attachmentId: newer,
          filename: '新しい.pdf',
          text: '新しい.pdf の文字',
          attempts: 0,
          interrupted: false,
        });
        // 取りかかった印は、失敗を数えずに消せる
        const pendingNow = () => f.index.pendingAttachment(g, at);
        await f.index.beginAttachment(newer, g);
        expect(await pendingNow()).toMatchObject({
          attachmentId: newer,
          attempts: 0,
          interrupted: true,
        });
        await f.index.postponeAttachment(newer, g);
        expect(await pendingNow()).toMatchObject({ attachmentId: newer, interrupted: false });
        await f.index.beginAttachment(newer, g);
        await f.index.failAttachment(newer, g, {
          attempts: 1,
          reason: 'Error',
          nextAttemptAt: minutesLater(1),
        });
        expect(await f.index.pendingAttachment(g, at)).toMatchObject({ attachmentId: older });
        expect(await f.index.pendingAttachment(g, minutesLater(1))).toMatchObject({
          attachmentId: newer,
          attempts: 1,
          interrupted: false,
        });
        // 失敗したあとの印も、失敗した回数を変えない
        const later = () => f.index.pendingAttachment(g, minutesLater(1));
        await f.index.beginAttachment(newer, g);
        expect(await later()).toMatchObject({ attempts: 1, interrupted: true });
        await f.index.postponeAttachment(newer, g);
        expect(await later()).toMatchObject({ attempts: 1, interrupted: false });
        // 節がなくても作り終えた記録は残り、もう返さない
        await f.index.replaceAttachment(newer, g, [], at);
        await f.index.replaceAttachment(older, g, [part(0, vec(f, { 0: 1 }))], at);
        const next = await f.index.pendingAttachment(g, minutesLater(1));
        expect([older, newer]).not.toContain(next?.attachmentId);
        // 世代ごとに作る
        await f.index.finishGeneration(g, at);
        const another = (await newGeneration(f)).id;
        expect(await f.index.pendingAttachment(another, at)).toMatchObject({ attachmentId: newer });
      });

      it('ファイルを索引から外すと節も使わない。外したファイルと、記録のない世代には書かない', async () => {
        const f = await create();
        const g = (await newGeneration(f)).id;
        const file = await indexedFile(f);
        await indexed(f, { attachmentIds: [file] });
        await f.index.replaceAttachment(file, g, [part(0, vec(f, { 0: 1 }))], at);
        await f.index.replaceAttachment(file, `${g}-other`, [part(0, vec(f, { 0: 1 }))], at);
        await f.documents.removeAttachment(file);
        await f.index.replaceAttachment(file, g, [part(0, vec(f, { 0: 1 }))], at);
        await f.index.failAttachment(file, g, { attempts: 1, reason: 'Error', nextAttemptAt: at });
        const q = query(f, g, { vector: vec(f, { 0: 1 }), withAttachments: true });
        expect(await f.index.search(q)).toEqual([]);
        expect(await f.index.search({ ...q, generation: `${g}-other` })).toEqual([]);
      });
    });
  });
}
