import {
  type ErrorCodeQuery,
  type NoteOwner,
  type SearchDocument,
  type SearchIndex,
  type SearchPage,
  type SearchQuery,
  type TagKey,
  tagKey,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。ユーザーは認証のモジュールが持つので、用意する側が作る */
export interface SearchIndexFixture {
  index: SearchIndex;
  /** ノートの持ち主にするユーザー */
  owner: NoteOwner;
  /** owner とは別のユーザー */
  other: NoteOwner;
}

/**
 * 全文検索の索引の接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 */
export function describeSearchIndex(name: string, create: () => Promise<SearchIndexFixture>) {
  describe(`SearchIndex: ${name}`, () => {
    const at = new Date('2026-11-26T10:00:00.123+09:00');
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);

    /**
     * このテストだけで使うタグ。索引にはほかのテストのノートも残るので、
     * 検索はこのタグで絞ってから確かめる
     */
    const ownTag = () => tagKey(`検索-${crypto.randomUUID()}`);

    const doc = (
      f: SearchIndexFixture,
      tag: TagKey,
      over: Partial<SearchDocument> = {},
    ): SearchDocument => ({
      readerIds: [],
      noteId: crypto.randomUUID(),
      ownerId: f.owner.id,
      visibility: 'public',
      title: '',
      body: '',
      headings: [],
      tagKeys: [tag],
      revision: 1,
      updatedAt: at,
      outdated: false,
      aiGenerated: false,
      attachmentIds: [],
      errorCodes: [],
      ...over,
    });

    const query = (f: SearchIndexFixture, over: Partial<SearchQuery>): SearchQuery => ({
      terms: [],
      readableBy: f.owner.id,
      target: 'any',
      sort: 'relevance',
      limit: 100,
      ...over,
    });

    const idsOf = (page: SearchPage) => page.hits.map((h) => h.noteId);

    /** limit 件ずつ、next がなくなるまで続きを読んだノートの ID */
    const idsOfAllPages = async (f: SearchIndexFixture, q: SearchQuery) => {
      const ids: string[] = [];
      let after = q.after;
      do {
        const page = await f.index.search({ ...q, after });
        ids.push(...idsOf(page));
        after = page.next ?? undefined;
      } while (after !== undefined);
      return ids;
    };

    const upsertAll = async (f: SearchIndexFixture, docs: SearchDocument[]) => {
      for (const d of docs) await f.index.upsert(d);
    };

    it('タイトルか本文に含むノートを返し、索引に入れたときの版の番号と本文と見出しを添える', async () => {
      const f = await create();
      const tag = ownTag();
      const headings = [
        { depth: 1, text: '方針', anchor: '方針', offset: 0 },
        { depth: 2, text: '索引', anchor: '索引', offset: 6 },
      ];
      const inTitle = doc(f, tag, { title: '全文検索の設計', body: '本文', revision: 3 });
      const inBody = doc(f, tag, {
        title: 'メモ',
        body: '# 方針\n\n## 索引\n\n日本語の全文検索を試す',
        headings,
        revision: 1,
      });
      const neither = doc(f, tag, { title: '設計', body: '検索はまだ' });
      await upsertAll(f, [inTitle, inBody, neither]);

      const page = await f.index.search(query(f, { terms: ['全文検索'], tag }));
      expect(page.next).toBeNull();
      expect(page.hits.toSorted((a, b) => (a.noteId < b.noteId ? -1 : 1))).toEqual(
        [
          { noteId: inTitle.noteId, revision: 3, body: '本文', headings: [], attachments: [] },
          {
            noteId: inBody.noteId,
            revision: 1,
            body: '# 方針\n\n## 索引\n\n日本語の全文検索を試す',
            headings,
            attachments: [],
          },
        ].toSorted((a, b) => (a.noteId < b.noteId ? -1 : 1)),
      );
    });

    it('日本語の 1 文字や 2 文字でも、語の途中に一致する', async () => {
      const f = await create();
      const tag = ownTag();
      const d = doc(f, tag, { title: '案内', body: '社内ナレッジ共有サービス' });
      await upsertAll(f, [d]);

      for (const text of ['共', 'ナレ', 'ッジ共有', '案']) {
        expect(idsOf(await f.index.search(query(f, { terms: [text], tag })))).toEqual([d.noteId]);
      }
      expect(idsOf(await f.index.search(query(f, { terms: ['共有しない'], tag })))).toEqual([]);
    });

    it('英字の大文字と小文字を区別しない', async () => {
      const f = await create();
      const tag = ownTag();
      const d = doc(f, tag, { title: 'Docker の使い方', body: 'PostgreSQL を動かす' });
      await upsertAll(f, [d]);

      for (const text of ['docker', 'DOCKER', 'postgresql', 'PostgreSQL']) {
        expect(idsOf(await f.index.search(query(f, { terms: [text], tag })))).toEqual([d.noteId]);
      }
    });

    it('%・_・\\ は、その文字そのものとして探す', async () => {
      const f = await create();
      const tag = ownTag();
      const percent = doc(f, tag, { body: '達成率 100% のとき' });
      const underscore = doc(f, tag, { body: '名前は snake_case で書く' });
      const backslash = doc(f, tag, { body: 'C:\\Users に置く' });
      const plain = doc(f, tag, { body: '達成率 1000 snakeXcase C:Users' });
      await upsertAll(f, [percent, underscore, backslash, plain]);

      expect(idsOf(await f.index.search(query(f, { terms: ['%'], tag })))).toEqual([
        percent.noteId,
      ]);
      expect(idsOf(await f.index.search(query(f, { terms: ['e_c'], tag })))).toEqual([
        underscore.noteId,
      ]);
      expect(idsOf(await f.index.search(query(f, { terms: [':\\'], tag })))).toEqual([
        backslash.noteId,
      ]);
    });

    it('複数の語は、どの語もタイトルか本文に含むノートを返す。語ごとにタイトルと本文のどちらでもよく、語の順は問わない', async () => {
      const f = await create();
      const tag = ownTag();
      const csv = doc(f, tag, {
        title: '測定CSVの取込エラーを切り分ける',
        body: '## E104 の原因と対処\n\n先頭ゼロが落ちた場合、装置IDの「0012」が「12」に変わります。',
      });
      const anonymize = doc(f, tag, {
        title: 'CSVのサンプルデータを匿名化する',
        body: '個人名を置き換える',
      });
      const partial = doc(f, tag, { title: '先頭の行', body: 'ゼロから書く' });
      await upsertAll(f, [csv, anonymize, partial]);

      const ids = async (terms: string[]) =>
        idsOf(await f.index.search(query(f, { terms, tag }))).toSorted();
      expect(await ids(['csv', '先頭ゼロ'])).toEqual([csv.noteId]);
      expect(await ids(['先頭ゼロ', 'CSV'])).toEqual([csv.noteId]);
      expect(await ids(['匿名化', 'CSV'])).toEqual([anonymize.noteId]);
      expect(await ids(['CSV'])).toEqual([csv.noteId, anonymize.noteId].toSorted());
      expect(await ids(['CSV', '先頭ゼロ', '匿名化'])).toEqual([]);
      // 1 つの語なら、空白も含めて続けて含むものだけ
      expect(await ids(['CSV 先頭ゼロ'])).toEqual([]);
    });

    it('複数の語でも、語の中の記号（%・_・\\・+）はその文字そのものとして探す', async () => {
      const f = await create();
      const tag = ownTag();
      const underscore = doc(f, tag, {
        title: 'ERR_42 の対処',
        body: 'C++ のビルドで達成率 50% のとき',
      });
      const plain = doc(f, tag, {
        title: 'ERRX42 の対処',
        body: 'C++ のビルドで達成率 500 のとき',
      });
      await upsertAll(f, [underscore, plain]);

      const ids = async (terms: string[]) =>
        idsOf(await f.index.search(query(f, { terms, tag }))).toSorted();
      expect(await ids(['err_42', 'c++'])).toEqual([underscore.noteId]);
      expect(await ids(['C++', '50%'])).toEqual([underscore.noteId]);
      expect(await ids(['C++', 'ERR'])).toEqual([underscore.noteId, plain.noteId].toSorted());
    });

    it('複数の語は、すべての語をタイトルに含むノートを先に並べ、続きも同じ並びで返す', async () => {
      const f = await create();
      const tag = ownTag();
      const inTitle = doc(f, tag, { title: '先頭ゼロとCSV', updatedAt: minutes(1) });
      const partly = doc(f, tag, { title: 'CSV', body: '先頭ゼロ', updatedAt: minutes(3) });
      const inBody = doc(f, tag, { body: 'CSV の先頭ゼロ', updatedAt: minutes(2) });
      await upsertAll(f, [partly, inBody, inTitle]);

      const terms = ['csv', '先頭ゼロ'];
      expect(idsOf(await f.index.search(query(f, { terms, tag })))).toEqual([
        inTitle.noteId,
        partly.noteId,
        inBody.noteId,
      ]);
      const first = await f.index.search(query(f, { terms, tag, limit: 1 }));
      const second = await f.index.search(
        query(f, { terms, tag, limit: 1, after: first.next ?? undefined }),
      );
      const last = await f.index.search(
        query(f, { terms, tag, limit: 1, after: second.next ?? undefined }),
      );
      expect([first, second, last].flatMap(idsOf)).toEqual([
        inTitle.noteId,
        partly.noteId,
        inBody.noteId,
      ]);
      expect(last.next).toBeNull();
    });

    it('書き換えたら新しい内容で探す。外したノートは返さず、ないノートを外しても何もしない', async () => {
      const f = await create();
      const tag = ownTag();
      const d = doc(f, tag, { title: '古い題', body: '古い本文' });
      await upsertAll(f, [d]);
      const headings = [{ depth: 2, text: '新しい節', anchor: '新しい節', offset: 0 }];
      await f.index.upsert({
        ...d,
        title: '新しい題',
        body: '## 新しい節\n\n新しい本文',
        headings,
        revision: 2,
      });

      expect(idsOf(await f.index.search(query(f, { terms: ['古い'], tag })))).toEqual([]);
      expect(await f.index.search(query(f, { terms: ['新しい'], tag }))).toEqual({
        hits: [
          {
            noteId: d.noteId,
            revision: 2,
            body: '## 新しい節\n\n新しい本文',
            headings,
            attachments: [],
          },
        ],
        next: null,
      });

      await f.index.remove(d.noteId);
      expect(idsOf(await f.index.search(query(f, { terms: ['新しい'], tag })))).toEqual([]);
      await f.index.remove(d.noteId);
      await f.index.remove(crypto.randomUUID());
    });

    it('公開ノートと読む人が持ち主の非公開ノートを返し、他人の非公開ノートは返さない', async () => {
      const f = await create();
      const tag = ownTag();
      const mine = doc(f, tag, { body: '共有の手順' });
      const minePrivate = doc(f, tag, { body: '共有の手順', visibility: 'private' });
      const others = doc(f, tag, { body: '共有の手順', ownerId: f.other.id });
      const othersPrivate = doc(f, tag, {
        body: '共有の手順',
        ownerId: f.other.id,
        visibility: 'private',
      });
      await upsertAll(f, [mine, minePrivate, others, othersPrivate]);

      const forOwner = await f.index.search(query(f, { terms: ['手順'], tag }));
      expect(idsOf(forOwner).toSorted()).toEqual(
        [mine.noteId, minePrivate.noteId, others.noteId].toSorted(),
      );
      const forOther = await f.index.search(
        query(f, { terms: ['手順'], tag, readableBy: f.other.id }),
      );
      expect(idsOf(forOther).toSorted()).toEqual(
        [mine.noteId, others.noteId, othersPrivate.noteId].toSorted(),
      );
    });

    it('持ち主のユーザー名で絞り込む。いないユーザー名なら空', async () => {
      const f = await create();
      const tag = ownTag();
      const mine = doc(f, tag, { body: '運用の記録' });
      const others = doc(f, tag, { body: '運用の記録', ownerId: f.other.id });
      await upsertAll(f, [mine, others]);

      expect(
        idsOf(
          await f.index.search(query(f, { terms: ['運用'], tag, ownerHandle: f.other.handle })),
        ),
      ).toEqual([others.noteId]);
      expect(
        await f.index.search(
          query(f, { terms: ['運用'], tag, ownerHandle: `no-such-${crypto.randomUUID()}` }),
        ),
      ).toEqual({ hits: [], next: null });
    });

    it('excludeAiGenerated は、AI 生成のノートを上限を切る前に除き、付け直した印に従う', async () => {
      const f = await create();
      const tag = ownTag();
      const ai = doc(f, tag, { body: '運用の記録', aiGenerated: true, updatedAt: minutes(9) });
      const others = doc(f, tag, { body: '運用の記録' });
      await upsertAll(f, [ai, others]);
      const search = async (over: Partial<SearchQuery>) =>
        idsOf(await f.index.search(query(f, { terms: ['運用'], tag, ...over })));
      expect(await search({ excludeAiGenerated: true, limit: 1 })).toEqual([others.noteId]);
      expect(await search({})).toEqual([ai.noteId, others.noteId]);

      await f.index.upsert({ ...ai, aiGenerated: false });
      expect(await search({ excludeAiGenerated: true })).toEqual([ai.noteId, others.noteId]);
    });

    it('タグで絞り込む', async () => {
      const f = await create();
      const tag = ownTag();
      const another = ownTag();
      const tagged = doc(f, tag, { body: '障害の対応' });
      const both = doc(f, tag, { body: '障害の対応', tagKeys: [another, tag] });
      const untagged = doc(f, tag, { body: '障害の対応', tagKeys: [another] });
      await upsertAll(f, [tagged, both, untagged]);

      expect(idsOf(await f.index.search(query(f, { terms: ['障害'], tag }))).toSorted()).toEqual(
        [tagged.noteId, both.noteId].toSorted(),
      );
      expect(
        idsOf(await f.index.search(query(f, { terms: ['障害'], tag: another }))).toSorted(),
      ).toEqual([both.noteId, untagged.noteId].toSorted());
    });

    it('タイトルに含むノートを先に、同じなら更新日時の新しい順、同じなら ID の大きい順に返す', async () => {
      const f = await create();
      const tag = ownTag();
      const titleOld = doc(f, tag, { title: '設計の方針', updatedAt: minutes(1) });
      const titleNew = doc(f, tag, { title: '設計の見直し', updatedAt: minutes(2) });
      const bodyNewest = doc(f, tag, { body: '設計を書いた', updatedAt: minutes(5) });
      const sameA = doc(f, tag, { body: '設計を書いた', updatedAt: minutes(3) });
      const sameB = doc(f, tag, { body: '設計を書いた', updatedAt: minutes(3) });
      await upsertAll(f, [sameA, titleOld, bodyNewest, titleNew, sameB]);

      expect(idsOf(await f.index.search(query(f, { terms: ['設計'], tag })))).toEqual([
        titleNew.noteId,
        titleOld.noteId,
        bodyNewest.noteId,
        ...[sameA.noteId, sameB.noteId].toSorted((a, b) => (a < b ? 1 : -1)),
      ]);
    });

    it('relevance では、書いた人が古いとしたノートを、同じ合い方（タイトルに含むか）のノートの後ろにする。続きも同じ並びで、更新順の並びは変えない', async () => {
      const f = await create();
      const tag = ownTag();
      const current = doc(f, tag, { title: '復旧手順', updatedAt: minutes(1) });
      // あとから登録した旧版
      const old = doc(f, tag, { title: '復旧手順', updatedAt: minutes(9), outdated: true });
      const older = doc(f, tag, { title: '復旧手順', updatedAt: minutes(8), outdated: true });
      const inBody = doc(f, tag, { body: '復旧手順', updatedAt: minutes(2) });
      const oldInBody = doc(f, tag, { body: '復旧手順', updatedAt: minutes(7), outdated: true });
      await upsertAll(f, [current, older, oldInBody, inBody, old]);

      const q = query(f, { terms: ['復旧手順'], tag });
      const expected = [current, old, older, inBody, oldInBody].map((d) => d.noteId);
      expect(idsOf(await f.index.search(q))).toEqual(expected);
      expect(await idsOfAllPages(f, { ...q, limit: 1 })).toEqual(expected);

      const byUpdated = [old, older, oldInBody, inBody, current].map((d) => d.noteId);
      expect(await idsOfAllPages(f, { ...q, sort: 'updated', limit: 1 })).toEqual(byUpdated);

      // 印を外すと、更新日時の順に戻る
      await f.index.upsert({ ...old, outdated: false });
      expect(idsOf(await f.index.search(q))[0]).toBe(old.noteId);
    });

    it('limit 件ずつ返し、続きがあれば next の位置から次のページを返す。最後のページの next は null', async () => {
      const f = await create();
      const tag = ownTag();
      // タイトルに含むものと含まないものの境目と、同じ更新日時のノートを、ページの境目にまたがらせる
      const docs = [
        doc(f, tag, { title: '手順', updatedAt: minutes(1) }),
        doc(f, tag, { title: '手順', updatedAt: minutes(1) }),
        doc(f, tag, { body: '手順', updatedAt: minutes(9) }),
        doc(f, tag, { body: '手順', updatedAt: minutes(2) }),
        doc(f, tag, { body: '手順', updatedAt: minutes(2) }),
      ];
      await upsertAll(f, docs);
      const all = idsOf(await f.index.search(query(f, { terms: ['手順'], tag })));
      expect(all).toHaveLength(5);

      const first = await f.index.search(query(f, { terms: ['手順'], tag, limit: 2 }));
      expect(idsOf(first)).toEqual(all.slice(0, 2));
      expect(first.next).not.toBeNull();
      const second = await f.index.search(
        query(f, { terms: ['手順'], tag, limit: 2, after: first.next ?? undefined }),
      );
      expect(idsOf(second)).toEqual(all.slice(2, 4));
      const last = await f.index.search(
        query(f, { terms: ['手順'], tag, limit: 2, after: second.next ?? undefined }),
      );
      expect(last).toMatchObject({ next: null });
      expect(idsOf(last)).toEqual(all.slice(4));
    });

    it('updated の並びは、タイトルに含むかによらず更新日時の新しい順、同じなら ID の大きい順で、続きも同じ並びで返す', async () => {
      const f = await create();
      const tag = ownTag();
      const titleOld = doc(f, tag, { title: '設計の方針', updatedAt: minutes(1) });
      const bodyNew = doc(f, tag, { body: '設計を書いた', updatedAt: minutes(5) });
      // 同じ更新日時の、タイトルに含むものと含まないものを、ページの境目にまたがらせる
      const sameA = doc(f, tag, { title: '設計', updatedAt: minutes(3) });
      const sameB = doc(f, tag, { body: '設計', updatedAt: minutes(3) });
      await upsertAll(f, [titleOld, sameA, bodyNew, sameB]);

      const expected = [
        bodyNew.noteId,
        ...[sameA.noteId, sameB.noteId].toSorted((a, b) => (a < b ? 1 : -1)),
        titleOld.noteId,
      ];
      const q = query(f, { terms: ['設計'], tag, sort: 'updated' });
      expect(idsOf(await f.index.search(q))).toEqual(expected);
      expect(await idsOfAllPages(f, { ...q, limit: 1 })).toEqual(expected);
      // relevance なら、タイトルに含むものが先
      expect(
        await idsOfAllPages(f, query(f, { terms: ['設計'], tag, sort: 'relevance', limit: 1 })),
      ).toEqual([sameA.noteId, titleOld.noteId, bodyNew.noteId, sameB.noteId]);
    });

    it('target が title なら、どの語もタイトルにあるノートだけを返し、本文だけにある語では返さない', async () => {
      const f = await create();
      const tag = ownTag();
      const both = doc(f, tag, { title: 'CSVの先頭ゼロ', body: '本文' });
      const partly = doc(f, tag, { title: '測定CSVの取込', body: '先頭ゼロが落ちる' });
      const inBody = doc(f, tag, { title: '取込の手順', body: 'CSV の先頭ゼロ' });
      await upsertAll(f, [both, partly, inBody]);

      const ids = async (terms: string[]) =>
        idsOf(await f.index.search(query(f, { terms, tag, target: 'title' }))).toSorted();
      expect(await ids(['csv', '先頭ゼロ'])).toEqual([both.noteId]);
      expect(await ids(['CSV'])).toEqual([both.noteId, partly.noteId].toSorted());
      expect(await ids(['取込'])).toEqual([partly.noteId, inBody.noteId].toSorted());
      expect(await ids(['本文'])).toEqual([]);
    });

    /** 索引に入れる、読み終えて文字のある PDF */
    const pdf = (text: string, filename = `${crypto.randomUUID()}.pdf`) => ({
      attachmentId: crypto.randomUUID(),
      filename,
      text,
    });

    it('target が withAttachments のときだけ、attachmentIds の PDF の文字でも探す。any と title では PDF の文字で返さない', async () => {
      const f = await create();
      const tag = ownTag();
      const table = pdf('測定表 E-1234 温度が上限を超えた');
      await f.index.upsertAttachment(table);
      const withAttachments = doc(f, tag, {
        title: '装置の点検',
        attachmentIds: [table.attachmentId],
      });
      const without = doc(f, tag, { title: '装置の点検' });
      await upsertAll(f, [withAttachments, without]);

      const ids = async (terms: string[], target: SearchQuery['target']) =>
        idsOf(await f.index.search(query(f, { terms, tag, target })));
      expect(await ids(['e-1234'], 'withAttachments')).toEqual([withAttachments.noteId]);
      expect(await ids(['e-1234'], 'any')).toEqual([]);
      expect(await ids(['e-1234'], 'title')).toEqual([]);
      // 語ごとにタイトル・本文・PDF のどれかにあればよい
      expect(await ids(['点検', '上限'], 'withAttachments')).toEqual([withAttachments.noteId]);
      expect(await ids(['点検', '下限'], 'withAttachments')).toEqual([]);
    });

    it('添付込みなら元のファイル名でも探せる。リンク名・記号・空白・濁点の分離に対応する', async () => {
      const f = await create();
      const tag = ownTag();
      const names = [
        '資料A_202612.pdf',
        '資料A[北]_202612.pdf',
        '資料A(北)_202612.pdf',
        '計画 202612.csv',
        '検査データ_第2版.csv',
      ];
      const files = names.map((name) => pdf('Count', name.normalize('NFD')));
      for (const file of files) await f.index.upsertAttachment(file);
      const d = doc(f, tag, {
        body: '[資料A\\[北\\]_202612.pdf](/files/a) [集計表2](/files/b)',
        attachmentIds: files.map((file) => file.attachmentId),
      });
      const other = pdf('Count', '資料A北_202612.pdf');
      await f.index.upsertAttachment(other);
      await upsertAll(f, [d, doc(f, tag, { attachmentIds: [other.attachmentId] })]);
      const search = (words: string, target: SearchQuery['target'] = 'withAttachments') =>
        f.index.search(query(f, { terms: words.split(' '), tag, target, wholeIdentifiers: true }));
      for (const [i, name] of names.entries()) {
        const page = await search(name);
        expect(idsOf(page)).toEqual([d.noteId]);
        expect(page.hits[0]?.attachments).toEqual([files[i]]);
      }
      expect(idsOf(await search('検査データ Count'))).toEqual([d.noteId]);
      expect(idsOf(await search('集計表2'))).toEqual([d.noteId]);
      expect(idsOf(await search('検査データ', 'any'))).toEqual([]);
      expect(idsOf(await search('検査データ', 'title'))).toEqual([]);
    });

    it('PDF の文字でも、%・_・\\ はその文字そのものとして探す', async () => {
      const f = await create();
      const tag = ownTag();
      const rate = pdf('達成率 50% の表');
      await f.index.upsertAttachment(rate);
      const d = doc(f, tag, { attachmentIds: [rate.attachmentId] });
      await upsertAll(f, [d]);

      const ids = async (term: string) =>
        idsOf(await f.index.search(query(f, { terms: [term], tag, target: 'withAttachments' })));
      expect(await ids('50%')).toEqual([d.noteId]);
      expect(await ids('5_%')).toEqual([]);
    });

    it('withAttachments の結果に、attachmentIds の順で、どれかの語を文字に含む PDF を添える。ほかの target では添えない', async () => {
      const f = await create();
      const tag = ownTag();
      const first = pdf('校正の手順と上限');
      const unrelated = pdf('表紙だけ');
      const second = pdf('温度の記録');
      for (const p of [first, unrelated, second]) await f.index.upsertAttachment(p);
      const d = doc(f, tag, {
        title: '温度の点検',
        attachmentIds: [second.attachmentId, unrelated.attachmentId, first.attachmentId],
      });
      await upsertAll(f, [d]);

      const pdfsOf = async (terms: string[], target: SearchQuery['target']) =>
        (await f.index.search(query(f, { terms, tag, target }))).hits.map((h) => h.attachments);
      expect(await pdfsOf(['温度', '上限'], 'withAttachments')).toEqual([[second, first]]);
      expect(await pdfsOf(['温度'], 'any')).toEqual([[]]);
      expect(await pdfsOf(['温度'], 'title')).toEqual([[]]);
    });

    it('PDF はノートより先に入れても後に入れてもよく、書き換えたら新しい文字で探す', async () => {
      const f = await create();
      const tag = ownTag();
      const later = pdf('古い型番 A-100');
      const d = doc(f, tag, { attachmentIds: [later.attachmentId] });
      await upsertAll(f, [d]);
      const ids = async (term: string) =>
        idsOf(await f.index.search(query(f, { terms: [term], tag, target: 'withAttachments' })));
      expect(await ids('A-100')).toEqual([]);

      await f.index.upsertAttachment(later);
      expect(await ids('A-100')).toEqual([d.noteId]);

      await f.index.upsertAttachment({ ...later, text: '新しい型番 B-200' });
      expect(await ids('A-100')).toEqual([]);
      expect(await ids('B-200')).toEqual([d.noteId]);
    });

    it('索引から外した PDF の文字では探せない。ない PDF を外しても失敗しない', async () => {
      const f = await create();
      const tag = ownTag();
      const [gone, kept] = [pdf('古い型番 A-100'), pdf('別の型番 B-200')];
      for (const p of [gone, kept]) await f.index.upsertAttachment(p);
      const d = doc(f, tag, { attachmentIds: [gone.attachmentId, kept.attachmentId] });
      await upsertAll(f, [d]);
      await f.index.removeAttachment(gone.attachmentId);
      await f.index.removeAttachment(gone.attachmentId);

      const ids = async (term: string) =>
        idsOf(await f.index.search(query(f, { terms: [term], tag, target: 'withAttachments' })));
      expect(await ids('A-100')).toEqual([]);
      expect(await ids('B-200')).toEqual([d.noteId]);
    });

    it('PDF の文字で一致したノートも、公開範囲で絞り込む', async () => {
      const f = await create();
      const tag = ownTag();
      const secret = pdf('社外秘の型番 S-9');
      await f.index.upsertAttachment(secret);
      const othersPrivate = doc(f, tag, {
        ownerId: f.other.id,
        visibility: 'private',
        attachmentIds: [secret.attachmentId],
      });
      const ownPrivate = doc(f, tag, {
        visibility: 'private',
        attachmentIds: [secret.attachmentId],
      });
      await upsertAll(f, [othersPrivate, ownPrivate]);

      const page = await f.index.search(
        query(f, { terms: ['S-9'], tag, target: 'withAttachments' }),
      );
      expect(idsOf(page)).toEqual([ownPrivate.noteId]);
    });

    it('指定した人だけのノートは、本文も添付ファイルの中身も、持ち主と指定した人の検索にだけ出す。索引を作り直すと指定した人を置き換える', async () => {
      const f = await create();
      const tag = ownTag();
      const file = pdf('指定した人だけの型番 R-7');
      await f.index.upsertAttachment(file);
      const others = doc(f, tag, {
        ownerId: f.other.id,
        visibility: 'restricted',
        readerIds: [f.owner.id],
        body: '限定の手順',
        attachmentIds: [file.attachmentId],
      });
      await f.index.upsert(others);
      const found = async (readableBy: string) => [
        idsOf(await f.index.search(query(f, { terms: ['手順'], tag, readableBy }))),
        idsOf(
          await f.index.search(
            query(f, { terms: ['R-7'], tag, readableBy, target: 'withAttachments' }),
          ),
        ),
      ];
      expect(await found(f.owner.id)).toEqual([[others.noteId], [others.noteId]]);
      expect(await found(f.other.id)).toEqual([[others.noteId], [others.noteId]]);
      expect(await found(crypto.randomUUID())).toEqual([[], []]);

      await f.index.upsert({ ...others, readerIds: [] });
      expect(await found(f.owner.id)).toEqual([[], []]);
      expect(await found(f.other.id)).toEqual([[others.noteId], [others.noteId]]);
    });

    it('updatedSince を渡すと、更新日時がその時刻以降（その時刻を含む）のノートだけを返す', async () => {
      const f = await create();
      const tag = ownTag();
      const before = doc(f, tag, { body: '手順', updatedAt: minutes(-1) });
      const exactly = doc(f, tag, { body: '手順', updatedAt: minutes(0) });
      const after = doc(f, tag, { title: '手順', updatedAt: minutes(1) });
      await upsertAll(f, [before, exactly, after]);

      const q = query(f, { terms: ['手順'], tag, updatedSince: minutes(0) });
      expect(idsOf(await f.index.search(q))).toEqual([after.noteId, exactly.noteId]);
      expect(await idsOfAllPages(f, { ...q, sort: 'updated', limit: 1 })).toEqual([
        after.noteId,
        exactly.noteId,
      ]);
    });

    it('noteIds を渡すと、その中のノートだけから探し、続きも同じ中から返す。空なら何も返さない', async () => {
      const f = await create();
      const tag = ownTag();
      const inside = [
        doc(f, tag, { body: '手順', updatedAt: minutes(1) }),
        doc(f, tag, { title: '手順', updatedAt: minutes(0) }),
      ];
      const outside = doc(f, tag, { title: '手順', updatedAt: minutes(2) });
      const unmatched = doc(f, tag, { body: '設計' });
      // ほかの人の非公開ノートは、ID を渡しても返さない
      const othersPrivate = doc(f, tag, {
        title: '手順',
        ownerId: f.other.id,
        visibility: 'private',
      });
      await upsertAll(f, [...inside, outside, unmatched, othersPrivate]);
      const noteIds = [...inside, unmatched, othersPrivate].map((d) => d.noteId);

      const q = query(f, { terms: ['手順'], tag, noteIds });
      const expected = [inside[1]?.noteId, inside[0]?.noteId];
      expect(idsOf(await f.index.search(q))).toEqual(expected);
      expect(await idsOfAllPages(f, { ...q, limit: 1 })).toEqual(expected);
      expect(await f.index.search(query(f, { terms: ['手順'], tag, noteIds: [] }))).toEqual({
        hits: [],
        next: null,
      });
    });

    it('wholeIdentifiers なら、語の頭と終わりの識別子を識別子全体で照合する（ERR_42 は ERR_420・ERR_42A・XERR_42 に、v1.2 は v1.20 に一致しない）', async () => {
      const f = await create();
      const tag = ownTag();
      const exact = doc(f, tag, {
        title: '復旧の手順',
        body: 'エラー ERR_42 が出たら再実行する。v1.2 で直した。',
      });
      const longer = doc(f, tag, {
        title: 'ERR_420 の手順',
        body: 'ERR_42A と v1.20 と v1.2.3 の対処',
      });
      const prefixed = doc(f, tag, { title: '手順', body: 'XERR_42 と a.ERR_42 の対処' });
      const titled = doc(f, tag, { title: 'err_42 の一覧', body: '再実行の手順' });
      const attached = doc(f, tag, { title: '手順', body: 'ERR_42が出たら再実行する' });
      await upsertAll(f, [exact, longer, prefixed, titled, attached]);

      const ids = async (terms: string[], wholeIdentifiers = true) =>
        idsOf(await f.index.search(query(f, { terms, tag, wholeIdentifiers }))).toSorted();
      expect(await ids(['ERR_42'])).toEqual(
        [exact.noteId, titled.noteId, attached.noteId].toSorted(),
      );
      expect(await ids(['v1.2'])).toEqual([exact.noteId]);
      // 語の終わりが識別子でなければ、その側には境界を求めない
      expect(await ids(['ERR_42が出たら'])).toEqual([attached.noteId]);
      expect(await ids(['ERR_42', '再実行'])).toEqual(
        [exact.noteId, titled.noteId, attached.noteId].toSorted(),
      );
      // target が title なら、題の識別子だけで照合する
      expect(
        idsOf(
          await f.index.search(
            query(f, { terms: ['ERR_42'], tag, wholeIdentifiers: true, target: 'title' }),
          ),
        ),
      ).toEqual([titled.noteId]);
      // 省けばいままでどおり部分一致
      expect(await ids(['ERR_42'], false)).toEqual(
        [exact.noteId, longer.noteId, prefixed.noteId, titled.noteId, attached.noteId].toSorted(),
      );
    });

    it('wholeIdentifiers でも、すべての語をタイトルに含むかの並びと続きは同じ照合で決める', async () => {
      const f = await create();
      const tag = ownTag();
      const inTitle = doc(f, tag, { title: 'ERR_42 の手順', body: '本文', updatedAt: minutes(-1) });
      const nearTitle = doc(f, tag, { title: 'ERR_420 の手順', body: 'ERR_42 の本文' });
      await upsertAll(f, [inTitle, nearTitle]);
      const q = query(f, { terms: ['ERR_42'], tag, wholeIdentifiers: true });
      // ERR_420 を題に含むだけでは、題に一致したとみなさない（更新日時が新しくても、題に一致した inTitle が先）
      expect(idsOf(await f.index.search(q))).toEqual([inTitle.noteId, nearTitle.noteId]);
      expect(await idsOfAllPages(f, { ...q, limit: 1 })).toEqual([
        inTitle.noteId,
        nearTitle.noteId,
      ]);
    });

    it('ちょうど limit 件で終わるなら、next は null', async () => {
      const f = await create();
      const tag = ownTag();
      await upsertAll(f, [doc(f, tag, { body: '手順' }), doc(f, tag, { body: '手順' })]);
      const page = await f.index.search(query(f, { terms: ['手順'], tag, limit: 2 }));
      expect(page.hits).toHaveLength(2);
      expect(page.next).toBeNull();
    });

    describe('findByErrorCode', () => {
      /** ほかのテストのノートと重ならないエラーコード */
      const ownCode = () => `ERR_${BigInt(`0x${crypto.randomUUID().replaceAll('-', '')}`)}`;

      const idsOfCode = async (
        f: SearchIndexFixture,
        over: Pick<ErrorCodeQuery, 'code'> & Partial<ErrorCodeQuery>,
      ) => {
        const ids: string[] = [];
        let after: ErrorCodeQuery['after'];
        do {
          const page = await f.index.findByErrorCode({
            readableBy: f.owner.id,
            excluding: [],
            limit: 100,
            ...over,
            after,
          });
          expect(page.hits.length).toBeLessThanOrEqual(over.limit ?? 100);
          ids.push(...page.hits.map((hit) => hit.noteId));
          after = page.next ?? undefined;
        } while (after !== undefined);
        return ids;
      };

      it('errorCodes に持つノートを、題に含むもの、古いとしていないもの、新しいもの、ID の大きいものの順に返す。続きも同じ並び', async () => {
        const f = await create();
        const code = ownCode();
        const make = (over: Partial<SearchDocument>) =>
          doc(f, ownTag(), { errorCodes: ['ERR_1', code], ...over });
        const titled = make({
          title: `${code.toLowerCase()} の対処`,
          updatedAt: minutes(-9),
          revision: 4,
        });
        const titledOutdated = make({ title: `${code} の前の対処`, outdated: true });
        const newer = make({ updatedAt: minutes(1) });
        const [small, large] = [make({}), make({})].toSorted((a, b) =>
          a.noteId < b.noteId ? -1 : 1,
        ) as [SearchDocument, SearchDocument];
        // 桁の続く別のコードが題にあっても、題に含むとはみなさない
        const near = make({ title: `${code}0 の対処`, updatedAt: minutes(-1) });
        const outdated = make({ outdated: true, updatedAt: minutes(5) });
        // 本文に文字があっても、errorCodes になければ返さない
        const hidden = doc(f, ownTag(), { body: `[手順](https://example.com/${code})` });
        const other = doc(f, ownTag(), { errorCodes: [`${code}0`] });
        await upsertAll(f, [
          outdated,
          near,
          small,
          hidden,
          newer,
          large,
          other,
          titledOutdated,
          titled,
        ]);

        const ordered = [titled, titledOutdated, newer, large, small, near, outdated].map(
          (d) => d.noteId,
        );
        for (const limit of [1, 2, 7, 100])
          expect(await idsOfCode(f, { code, limit })).toEqual(ordered);
        expect(
          await f.index.findByErrorCode({ code, readableBy: f.owner.id, excluding: [], limit: 1 }),
        ).toEqual({
          hits: [{ noteId: titled.noteId, revision: 4 }],
          next: { titleMatch: true, outdated: false, updatedAt: minutes(-9), id: titled.noteId },
        });
      });

      it('anyTagOf を渡せば、そのどれかが付いたノートだけを同じ並びで返す。続きも同じ', async () => {
        const f = await create();
        const code = ownCode();
        const [first, second, unrelated] = [ownTag(), ownTag(), ownTag()];
        const make = (tagKeys: TagKey[], at: number) =>
          doc(f, ownTag(), { errorCodes: [code], tagKeys, updatedAt: minutes(at) });
        const both = make([second, first], 1);
        const one = make([unrelated, second], 2);
        const oldest = make([first], 0);
        await upsertAll(f, [
          both,
          one,
          oldest,
          make([unrelated], 3),
          make([], 4),
          doc(f, first, { errorCodes: [`${code}0`] }),
        ]);
        for (const limit of [1, 2, 100])
          expect(await idsOfCode(f, { code, anyTagOf: [first, second], limit })).toEqual(
            [one, both, oldest].map((d) => d.noteId),
          );
        expect(await idsOfCode(f, { code, anyTagOf: [ownTag()] })).toEqual([]);
      });

      it('excluding のノートと読めないノートは除き、書き換えと索引から外したことに従う', async () => {
        const f = await create();
        const code = ownCode();
        const make = (over: Partial<SearchDocument>) =>
          doc(f, ownTag(), { errorCodes: [code], ...over });
        const open = make({});
        const skipped = make({ updatedAt: minutes(1) });
        const secret = make({ visibility: 'private' });
        const shared = make({
          visibility: 'restricted',
          readerIds: [f.other.id],
          updatedAt: minutes(-1),
        });
        await upsertAll(f, [open, skipped, secret, shared]);

        const read = (over: Partial<ErrorCodeQuery> = {}) =>
          idsOfCode(f, {
            code,
            readableBy: f.other.id,
            excluding: [skipped.noteId],
            limit: 1,
            ...over,
          });
        expect(await read()).toEqual([open.noteId, shared.noteId]);
        expect(await read({ excluding: [] })).toEqual([skipped.noteId, open.noteId, shared.noteId]);
        expect((await read({ readableBy: f.owner.id })).toSorted()).toEqual(
          [open.noteId, secret.noteId, shared.noteId].toSorted(),
        );
        await f.index.upsert({ ...open, errorCodes: [] });
        await f.index.remove(shared.noteId);
        expect(await read()).toEqual([]);
      });

      it('エラーコードの多いノートと、いちばん長いコードも索引に入る', async () => {
        const f = await create();
        const longest = `ERR_${'9'.repeat(64)}`;
        const many = doc(f, ownTag(), {
          errorCodes: [longest, ...Array.from({ length: 5000 }, (_, i) => `ERR_${i}`)],
        });
        await f.index.upsert(many);
        expect(await idsOfCode(f, { code: longest })).toContain(many.noteId);
      });
    });
  });
}
