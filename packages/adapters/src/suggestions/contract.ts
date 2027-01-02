import {
  addCoEditor,
  changeVisibility,
  createNote,
  type EventOutbox,
  type ExistingSuggestions,
  type NewSuggestion,
  type NoteForSuggestion,
  type NoteRepository,
  publishNote,
  type SessionViewer,
  type Suggestion,
  type SuggestionClosing,
  type SuggestionContent,
  type SuggestionRepository,
  writeDraft,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';

/** 共通テストに渡すもの */
export interface SuggestionRepositoryFixture {
  repository: SuggestionRepository;
  notes: NoteRepository;
  /** repository と notes が記録したイベントを配る */
  outbox: Pick<EventOutbox, 'deliver'>;
  /** 名前が name のトークンと、その持ち主を書く */
  insertToken(name: string): Promise<{ userId: string; tokenId: string }>;
  /** 人のアカウントを無効にする */
  disable(userId: string): Promise<void>;
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 31, 1, minute, 0, 123));

const from = (tokenId: string) => ({ kind: 'token', tokenId, baseVersion: 0 }) as const;

const content = (replacement: string): SuggestionContent => ({
  kind: 'text',
  target: { heading: '手順', paragraph: 'これをを使う🍣', start: 2 },
  original: 'をを',
  replacement,
});

/** 下書きへの修正提案の保存の接続口に共通のテスト。create はテストごとに呼ぶ */
export function describeSuggestionRepository(
  name: string,
  create: () => Promise<SuggestionRepositoryFixture>,
) {
  describe(`SuggestionRepository: ${name}`, () => {
    const setup = async () => {
      const { repository, notes, outbox, insertToken, disable } = await create();
      const token = await insertToken('レビュー');
      const viewer: SessionViewer = { kind: 'session', userId: token.userId, role: 'member' };
      const deps = { notes, ids: uuidV7Ids, clock: { now: () => at(0) } };
      const newNote = async () => {
        const created = await createNote(
          deps,
          viewer,
          { title: '題', tags: [], emoji: null, body: 'これをを使う🍣', visibility: 'public' },
          null,
        );
        if (created.kind !== 'created') throw new Error('ノートを作れない');
        return created.draft.id;
      };
      const noteId = await newNote();
      const suggestion = (over: Partial<NewSuggestion> = {}): NewSuggestion => ({
        id: uuidV7Ids.newId(),
        sender: from(token.tokenId),
        reason: '重なっている',
        category: 'typo',
        priority: 'high',
        evidence: null,
        createdAt: at(1),
        ...over,
      });
      /** 決まりを確かめずに足す */
      const add = async (
        replacement: string,
        over: Partial<NewSuggestion> & { noteId?: string } = {},
      ): Promise<Suggestion> => {
        const { noteId: to = noteId, ...rest } = over;
        const saved = await repository.create<{ kind: string }>(to, content(replacement), () =>
          suggestion(rest),
        );
        if ('kind' in saved) throw new Error('修正提案を足せない');
        return saved;
      };
      const close = async (
        id: string,
        outcome: SuggestionClosing['outcome'] = 'declined',
        minute = 5,
      ) =>
        repository.close<{ kind: string }>(noteId, id, () => ({
          outcome,
          reply: null,
          by: token.userId,
          at: at(minute),
        }));
      /** 案を入れる下書きの更新 */
      const apply = (suggestionId: string, to = noteId) =>
        writeDraft({ ...deps, clock: { now: () => at(9) } }, viewer, to, 0, () => ({
          body: 'これを使う🍣',
          applies: suggestionId,
        }));
      /** このノートの修正提案のイベントのうち、まだ配っていないもの */
      const changed = async (): Promise<string[]> => {
        const ids: string[] = [];
        await outbox.deliver(1000, new Date(), async (event) => {
          if (event.type === 'suggestion.changed' && event.noteId === noteId) {
            ids.push(event.suggestionId);
          }
        });
        return ids;
      };
      return {
        changed,
        repository,
        notes,
        insertToken,
        disable,
        token,
        viewer,
        noteId,
        newNote,
        suggestion,
        add,
        close,
        apply,
      };
    };

    it('足したときと、閉じたとき（反映・見送り・取り下げ）に 1 回ずつイベントを記録する', async () => {
      const { add, close, apply, changed, insertToken } = await setup();
      const { userId } = await insertToken('読者');
      const sender = { kind: 'reader', userId, revision: 1 } as const;
      const [declined, withdrawn, applied] = await Promise.all([
        add('見送る'),
        add('取り下げる', { sender }),
        add('を', { sender }),
      ]);
      if (!declined || !withdrawn || !applied) throw new Error('案を足せない');
      expect((await changed()).sort()).toEqual([declined.id, withdrawn.id, applied.id].sort());

      await close(declined.id, 'declined');
      await close(withdrawn.id, 'withdrawn');
      expect(await apply(applied.id)).toMatchObject({ kind: 'updated' });
      // もう閉じた案は、もう一度閉じても記録しない
      await close(declined.id, 'handled');
      expect(await changed()).toEqual([declined.id, withdrawn.id, applied.id]);
    });

    it('ID を並べて案の状態をまとめて読む。ないものと、ID の形でないものは除く', async () => {
      const { repository, add, close } = await setup();
      const first = await add('一');
      const second = await add('二');
      await close(second.id, 'declined');
      const found = await repository.findStatuses([second.id, uuidV7Ids.newId(), 'ない', first.id]);
      expect(new Set(found)).toEqual(
        new Set([
          { id: first.id, status: 'open' },
          { id: second.id, status: 'declined' },
        ]),
      );
      expect(await repository.findStatuses([])).toEqual([]);
    });

    it('ID の英字が大文字でも、同じ案として入れる', async () => {
      const { repository, noteId, add, apply } = await setup();
      const { id } = await add('を');
      expect(await apply(id.toUpperCase())).toMatchObject({ kind: 'updated' });
      expect((await repository.find(noteId, id))?.status).toBe('applied');
    });

    it('関係の案も、相手の版を除いて同じ中身なら見つけ、下書きに関係を付けるのと同時に閉じる', async () => {
      const { repository, notes, viewer, noteId, newNote, suggestion } = await setup();
      const relation = {
        kind: 'exception_to' as const,
        condition: '共有しているとき 🍣',
        source: { heading: null, evidence: 'これをを使う🍣' },
        target: { noteId: await newNote(), revision: 1, heading: '手順', evidence: '文' },
      };
      const content: SuggestionContent = { kind: 'relation', relation };
      const saved = await repository.create<{ kind: string }>(noteId, content, () => suggestion());
      if ('kind' in saved) throw new Error('関係の案を足せない');
      expect(saved.content).toEqual(content);
      expect(await repository.countOpenTexts(noteId, null)).toBe(0);
      let seen: ExistingSuggestions | undefined;
      // 相手が公開し直されただけなら、見送った案をまた出させない。根拠の文が違えば別の案
      const republished = { ...relation.target, revision: 2 };
      for (const [target, same] of [
        [republished, [saved]],
        [{ ...republished, evidence: '別の文' }, []],
      ] as const) {
        const again: SuggestionContent = { kind: 'relation', relation: { ...relation, target } };
        await repository.create(noteId, again, (_, existing) => {
          seen = existing;
          return { kind: 'stop' };
        });
        expect(seen?.same).toEqual(same);
      }

      const relations = [{ id: uuidV7Ids.newId(), ...relation }];
      const deps = { notes, ids: uuidV7Ids, clock: { now: () => at(9) } };
      const written = await writeDraft(deps, viewer, noteId, 0, () => ({
        relations,
        applies: saved.id,
      }));
      expect(written).toMatchObject({ kind: 'updated', draft: { relations, version: 1 } });
      expect(await repository.find(noteId, saved.id)).toMatchObject({
        status: 'applied',
        appliedVersion: 1,
      });
    });

    it('足した案を、出したトークンの持ち主と名前と一緒に返す', async () => {
      const { repository, token, noteId, newNote, add } = await setup();
      const added = await add('を');
      expect(added).toEqual({
        id: expect.any(String),
        noteId,
        content: content('を'),
        reason: '重なっている',
        category: 'typo',
        priority: 'high',
        evidence: null,
        origin: { kind: 'token', ...token, tokenName: 'レビュー', baseVersion: 0 },
        createdAt: at(1),
        status: 'open',
        closedBy: null,
        closedAt: null,
        reply: null,
        appliedVersion: null,
      });
      expect(await repository.find(noteId, added.id)).toEqual(added);
      expect(await repository.find(await newNote(), added.id)).toBeNull();
      expect(await repository.find(noteId, 'x')).toBeNull();
      expect(await repository.find('x', added.id)).toBeNull();
      const plain = await add('に', { category: null, priority: null, evidence: '用語集' });
      expect(plain).toMatchObject({ category: null, priority: null, evidence: '用語集' });
    });

    it('足すときは、いまのノートと、中身が同じ案と、開いている案の数を渡して決めさせる', async () => {
      const { repository, token, noteId, newNote, insertToken, add, close } = await setup();
      const other = await insertToken('ほかの人');
      const open = await add('に');
      const same = await add('を', { sender: from(other.tokenId) });
      await close(same.id, 'withdrawn');
      await close((await add('は')).id);
      await add('を', { noteId: await newNote() });
      let seen: { note: NoteForSuggestion | null; existing: ExistingSuggestions } | undefined;
      const refused = await repository.create(noteId, content('を'), (note, existing) => {
        seen = { note, existing };
        return { kind: 'too_many' as const };
      });
      expect(refused).toEqual({ kind: 'too_many' });
      expect(seen?.note).toMatchObject({
        ownerId: token.userId,
        coEditors: [],
        deletedAt: null,
        version: 0,
        visibility: 'public',
        readers: [],
        publishedRevision: null,
        acceptsComments: true,
      });
      expect(seen?.existing).toEqual({
        same: [await repository.find(noteId, same.id)],
        open: [await repository.find(noteId, open.id)],
      });
      // 断れば何も足さない
      expect((await repository.listOpen(noteId, null)).map(({ id }) => id)).toEqual([open.id]);
    });

    it('読者が送った案を、送った人の名前と読んだ版と一緒に返し、トークンの案と分けて絞れる', async () => {
      const { repository, token, noteId, insertToken, add, close } = await setup();
      const { userId } = await insertToken('読者のトークン');
      const reader = { kind: 'reader', userId } as const;
      const sent = await add('を', {
        sender: { ...reader, revision: 2 },
        reason: null,
        category: null,
        priority: null,
      });
      expect(sent).toMatchObject({
        origin: {
          ...{ ...reader, displayName: expect.stringMatching(/./) },
          ...{ disabled: false, revision: 2 },
        },
        reason: null,
      });
      expect(await repository.find(noteId, sent.id)).toEqual(sent);
      const byToken = await add('を');
      // 同じ人でも、手で送った案と、その人のトークンが出した案は別
      expect(await repository.listOpen(noteId, reader)).toEqual([sent]);
      expect(await repository.listOpen(noteId, from(token.tokenId))).toEqual([byToken]);
      const ofNobody = { kind: 'reader', userId: token.userId } as const;
      expect(await repository.listOpen(noteId, ofNobody)).toEqual([]);
      let existing: ExistingSuggestions | undefined;
      await repository.create(noteId, content('を'), (_, found) => {
        existing = found;
        return { kind: 'too_many' as const };
      });
      expect(existing?.same).toHaveLength(2);
      expect(existing?.open).toHaveLength(2);
      expect(existing?.open.map(({ origin }) => origin)).toContainEqual(
        expect.objectContaining(reader),
      );
      await close(sent.id, 'withdrawn');
      const closed = await repository.listClosed(noteId, reader, 10);
      expect(closed.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: sent.id, status: 'withdrawn' },
      ]);
    });

    it('案を送ったあとで無効になった読者は、開いている案でも決めた案でも、無効として返す', async () => {
      const { repository, noteId, insertToken, disable, add, close } = await setup();
      const senders = [await insertToken('残る人'), await insertToken('やめる人')] as const;
      for (const [index, { userId }] of senders.entries()) {
        const sender = { kind: 'reader', userId, revision: 1 } as const;
        await add(`開いている案 ${index}`, { sender });
        await close((await add(`見送る案 ${index}`, { sender })).id);
      }
      const ofDisabled = async () =>
        [
          ...(await repository.listOpen(noteId, null)),
          ...(await repository.listClosed(noteId, null, 10)),
        ]
          .filter(({ origin }) => origin.kind === 'reader' && origin.disabled)
          .map(({ content }) => content.kind === 'text' && content.replacement);
      expect(await ofDisabled()).toEqual([]);
      await disable(senders[1].userId);
      expect(await ofDisabled()).toEqual(['開いている案 1', '見送る案 1']);
    });

    it('編集画面から頼んだレビューの指摘を、頼んだ人と AI の名前と一緒に返し、同じ人のほかの案と分けて絞れ、本文の案として数える', async () => {
      const { repository, token, noteId, suggestion, add } = await setup();
      const claude = { kind: 'review', userId: token.userId, agent: 'claude_code' } as const;
      const codex = { ...claude, agent: 'codex' } as const;
      const remark: SuggestionContent = {
        kind: 'remark',
        original: '1 行目\n2 行目🍣',
        replacement: null,
      };
      const reviewed = async (sender: NewSuggestion['sender'], content = remark) => {
        const saved = await repository.create<{ kind: string }>(noteId, content, () =>
          suggestion({ sender }),
        );
        if ('kind' in saved) throw new Error('指摘を足せない');
        return saved;
      };
      const first = await reviewed({ ...claude, baseVersion: 3 });
      expect(first).toMatchObject({ content: remark, origin: { ...claude, baseVersion: 3 } });
      expect(await repository.find(noteId, first.id)).toEqual(first);
      const whole = { kind: 'remark', original: null, replacement: '' } as const;
      const second = await reviewed({ ...codex, baseVersion: 3 }, whole);
      expect(second.content).toEqual(whole);
      await add('を');
      expect(await repository.listOpen(noteId, claude)).toEqual([first]);
      expect(await repository.listOpen(noteId, codex)).toEqual([second]);
      expect(await repository.listOpen(noteId, { kind: 'reader', userId: token.userId })).toEqual(
        [],
      );
      expect(await repository.countOpenTexts(noteId, null)).toBe(3);
      let same: string[] = [];
      await repository.create(noteId, remark, (_, existing) => {
        same = existing.same.map(({ id }) => id);
        return { kind: 'stop' };
      });
      expect(same).toEqual([first.id]);
    });

    it('ノートの公開範囲・読める人・公開中の版・受け付けるかを渡す', async () => {
      const { repository, notes, viewer, noteId, newNote, insertToken } = await setup();
      const { userId } = await insertToken('読者');
      const see = async (id: string) => {
        let seen: NoteForSuggestion | null = null;
        await repository.close(id, uuidV7Ids.newId(), (note) => {
          seen = note;
          return { kind: 'not_found' as const };
        });
        return seen as NoteForSuggestion | null;
      };
      const secrets = { scan: async () => ({ findings: [], complete: true }) };
      await publishNote(
        {
          ...{ notes, ids: uuidV7Ids, clock: { now: () => at(0) } },
          users: { findActiveByHandles: async () => [] },
          attachments: { findUploaded: async () => [] },
          secrets,
          markdown: {
            render: async (body) => ({
              html: body,
              excerpt: body,
              links: [],
              headings: [],
              linkContexts: new Map(),
              mentions: [],
            }),
          },
        },
        viewer,
        noteId,
        0,
        { visibility: 'public', publishedRevision: null, readers: [] },
      );
      await notes.setAcceptsComments(noteId, viewer.userId, false);
      const user = { userId, handle: 'reader', displayName: '読者' };
      await changeVisibility(
        {
          ...{ notes, secrets, clock: { now: () => at(0) } },
          users: { findActiveByHandles: async () => [user] },
        },
        viewer,
        noteId,
        { visibility: 'restricted', readers: [user.handle] },
        { publishedRevision: 1 },
      );
      expect(await see(noteId)).toMatchObject({
        visibility: 'restricted',
        readers: [expect.objectContaining({ id: userId })],
        publishedRevision: 1,
        acceptsComments: false,
      });
      expect(await see(await newNote())).toMatchObject({ publishedRevision: null });
    });

    it('ノートの共同編集者も渡す', async () => {
      const { repository, notes, viewer, noteId, insertToken } = await setup();
      const { userId } = await insertToken('共同編集者');
      const user = { userId, handle: 'co', displayName: '共同編集者' };
      const users = { findActiveByHandles: async () => [user] };
      await addCoEditor({ notes, clock: { now: () => at(0) }, users }, viewer, noteId, 'co');
      let coEditors: string[] = [];
      await repository.close(noteId, uuidV7Ids.newId(), (note) => {
        coEditors = note?.coEditors.map(({ id }) => id) ?? [];
        return { kind: 'not_found' as const };
      });
      expect(coEditors).toEqual([userId]);
    });

    it('ないノートか、ID の形が正しくないノートなら、null を渡して決めさせる', async () => {
      const { repository, add } = await setup();
      const added = await add('を');
      for (const id of [uuidV7Ids.newId(), 'x']) {
        const seen: unknown[] = [];
        const refuse = (note: NoteForSuggestion | null, found: unknown) => {
          seen.push(note, found);
          return { kind: 'not_found' as const };
        };
        expect(await repository.create(id, content('を'), refuse)).toEqual({ kind: 'not_found' });
        expect(await repository.close(id, added.id, refuse)).toEqual({ kind: 'not_found' });
        expect(seen).toEqual([null, { same: [], open: [] }, null, null]);
        expect(await repository.listOpen(id, null)).toEqual([]);
        expect(await repository.listClosed(id, null, 10)).toEqual([]);
      }
    });

    it('閉じるときは、いまのノートと案を渡して決めさせ、閉じた形・人・時刻・返事を残す', async () => {
      const { repository, token, noteId, newNote, add } = await setup();
      const added = await add('を');
      const closed = await repository.close(noteId, added.id, (note, suggestion) => {
        expect(note).toMatchObject({ ownerId: token.userId, version: 0 });
        expect(suggestion).toEqual(added);
        return { outcome: 'declined', reply: '用語集に\n合わせる🍣', by: token.userId, at: at(5) };
      });
      expect(closed).toEqual({
        ...added,
        status: 'declined',
        closedBy: token.userId,
        closedAt: at(5),
        reply: '用語集に\n合わせる🍣',
      });
      expect(await repository.find(noteId, added.id)).toEqual(closed);

      // 断れば変えない。ほかのノートの案と、ない案は渡さない
      const refuse = (_: unknown, suggestion: Suggestion | null) => ({
        kind: suggestion?.status ?? 'none',
      });
      expect(await repository.close(noteId, added.id, refuse)).toEqual({ kind: 'declined' });
      expect(await repository.close(await newNote(), added.id, refuse)).toEqual({ kind: 'none' });
      expect(await repository.close(noteId, 'x', refuse)).toEqual({ kind: 'none' });
      expect(await repository.find(noteId, added.id)).toEqual(closed);
    });

    it('開いている案は足した順に、閉じた案は閉じた日時の新しい順に返し、トークンで絞れる', async () => {
      const { repository, noteId, insertToken, add, close } = await setup();
      const other = await insertToken('ほか');
      const second = await add('2', { createdAt: at(2), sender: from(other.tokenId) });
      const first = await add('1');
      const third = await add('3', { createdAt: at(3) });
      const ids = (rows: Suggestion[]) => rows.map(({ id }) => id);
      expect(ids(await repository.listOpen(noteId, null))).toEqual([first.id, second.id, third.id]);
      expect(ids(await repository.listOpen(noteId, from(other.tokenId)))).toEqual([second.id]);
      expect(await repository.countOpenTexts(noteId, null)).toBe(3);
      expect(await repository.countOpenTexts(noteId, from(other.tokenId))).toBe(1);
      expect(await repository.countOpenTexts('x', null)).toBe(0);
      expect(await repository.listClosed(noteId, null, 10)).toEqual([]);

      await close(third.id, 'declined', 5);
      await close(first.id, 'withdrawn', 7);
      await close(second.id, 'handled', 6);
      expect(await repository.listOpen(noteId, null)).toEqual([]);
      expect(await repository.countOpenTexts(noteId, null)).toBe(0);
      const closed = await repository.listClosed(noteId, null, 10);
      expect(ids(closed)).toEqual([first.id, second.id, third.id]);
      expect(ids(await repository.listClosed(noteId, null, 2))).toEqual([first.id, second.id]);
      expect(ids(await repository.listClosed(noteId, from(other.tokenId), 10))).toEqual([
        second.id,
      ]);
    });

    it('下書きの更新と一緒に案を閉じ、書いたあとのバージョン番号を残す', async () => {
      const { repository, token, noteId, add, apply } = await setup();
      const added = await add('を');
      expect(await apply(added.id)).toMatchObject({
        kind: 'updated',
        draft: { version: 1, body: 'これを使う🍣' },
      });
      expect(await repository.find(noteId, added.id)).toEqual({
        ...added,
        status: 'applied',
        closedBy: token.userId,
        closedAt: at(9),
        appliedVersion: 1,
      });
    });

    it('もう閉じた案、ほかのノートの案、ない案を入れる更新は、下書きにも何も書かずに conflict', async () => {
      const { repository, notes, noteId, newNote, add, close, apply } = await setup();
      const closed = await add('を');
      await close(closed.id, 'withdrawn');
      const elsewhere = await add('を', { noteId: await newNote() });
      const before = await notes.findDraft(noteId);
      for (const id of [closed.id, elsewhere.id, uuidV7Ids.newId(), 'x']) {
        expect(await apply(id)).toEqual({ kind: 'conflict', current: before });
      }
      expect(await notes.findDraft(noteId)).toEqual(before);
      expect(await repository.find(noteId, closed.id)).toMatchObject({ status: 'withdrawn' });
      expect(await repository.find(elsewhere.noteId, elsewhere.id)).toEqual(elsewhere);
    });

    it('ノートの案をすべて消す。ほかのノートの案は残す', async () => {
      const { repository, noteId, newNote, add, close } = await setup();
      const closed = await add('を');
      await close(closed.id);
      const open = await add('に');
      const elsewhere = await add('を', { noteId: await newNote() });
      await repository.removeAll(noteId);
      await repository.removeAll('x');
      for (const { id } of [closed, open]) expect(await repository.find(noteId, id)).toBeNull();
      expect(await repository.find(elsewhere.noteId, elsewhere.id)).toEqual(elsewhere);
    });
  });
}
