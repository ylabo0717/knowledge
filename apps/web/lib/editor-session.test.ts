// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

/** ログアウトの前に、ログインしている人を読み直した結果を覚えさせる */
const refresh = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./refresh-signed-in', () => ({ refreshSignedIn: refresh }));

import type { NoteDraft } from './api';
import {
  type AutosaveEvent,
  confirmationOf,
  type Draft,
  initialAutosave,
  newAutosave,
  type SaveRequest,
  statusLabel,
} from './autosave';
import {
  type EditorSession,
  editorSession,
  sessionToContinue,
  unsettledSession,
} from './editor-session';
import { leftEditors, watchLeftEditors } from './left-editors';
import { takeWrites, watchLateWrites } from './own-writes';
import { settleOpenEditors, settlePendingSaves } from './pending-saves';
import { watchReconnect } from './reconnect';
import { tellSignedIn, writerSignedIn } from './signed-in';
import { asksBeforeUnload } from './testing/asks-before-unload';
import { relation } from './testing/autosave-scenario';
import { until } from './testing/until';

const note = (id: string, version: number, markdown: string): NoteDraft => ({
  trashScope: 'a'.repeat(64),
  createdByType: 'human',
  id,
  title: '手順書',
  tags: [],
  emoji: null,
  aiGenerated: false,
  markdown,
  visibility: 'public',
  version,
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-12-24T10:00:00+09:00',
});
const LOST: AutosaveEvent = { type: 'failed', message: '通信できませんでした', unknown: true };

/** 送った要求を、テストが応えるまで返さない API */
function heldApi() {
  const sent: {
    request: SaveRequest;
    keepalive: boolean;
    answer: (event: AutosaveEvent) => Promise<void>;
  }[] = [];
  return {
    sent,
    send: (request: SaveRequest, keepalive: boolean) =>
      new Promise<AutosaveEvent>((resolve) => {
        sent.push({
          request,
          keepalive,
          answer: async (event) => {
            resolve(event);
            // 応答を当て、続きを送るまでを進める
            for (let i = 0; i < 5; i++) await Promise.resolve();
          },
        });
      }),
    /** 最後に送った要求に、送った内容をそのまま保存したと応える */
    async accept(version: number, id = 'n-1') {
      const last = sent.at(-1);
      if (last === undefined || !('draft' in last.request)) throw new Error('保存を送っていない');
      const current = { ...note(id, version, ''), ...last.request.draft };
      await last.answer({ type: last.request.kind === 'create' ? 'created' : 'saved', current });
    },
    async lose() {
      await sent.at(-1)?.answer(LOST);
    },
  };
}
type Api = ReturnType<typeof heldApi>;

const opened: { session: EditorSession; hide: () => void; api: Api }[] = [];
/** 書く画面を開く */
function open(session: EditorSession, api: Api) {
  const entry = { session, hide: session.show(), api };
  opened.push(entry);
  return entry;
}
let nextId = 0;
/** ノートごとの記録が混ざらないよう、テストごとに別のノートを開く */
function openNote(markdown = '一') {
  const api = heldApi();
  const id = `n-${++nextId}`;
  return { id, ...open(editorSession(initialAutosave(note(id, 1, markdown)), api.send, 'u'), api) };
}
const write = (session: EditorSession, change: Partial<Draft>) =>
  session.fire({ type: 'edited', draft: { ...session.state.draft, ...change } });

afterEach(async () => {
  // 残した原稿を保存し終えて、次のテストに見張りを残さない
  for (const { session, hide, api } of opened.splice(0)) {
    hide();
    session.setAttachments({ uploading: 0, failed: 0 });
    while (statusLabel(session.state) !== 'saved' && statusLabel(session.state) !== null) {
      const { status } = session.state;
      if (status.kind === 'error') session.fire({ type: 'save' });
      else if (status.kind === 'conflict') {
        session.fire({
          type: 'loadLatest',
          since: session.state.draft,
          current: status.current,
        });
      } else await api.accept(session.state.note.id === null ? 1 : session.state.note.version + 1);
    }
  }
  expect(asksBeforeUnload()).toBe(false);
});

describe('ほかのページへ移ったあとに残った、保存できていない入力', () => {
  it('離れるときの保存に失敗したら、ほかのページでタブを閉じようとしても確かめ、保存できたら確かめない', async () => {
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    hide();
    expect(api.sent).toHaveLength(1);
    expect(asksBeforeUnload()).toBe(true);
    await api.lose();
    expect(asksBeforeUnload()).toBe(true);

    window.dispatchEvent(new Event('online'));
    expect(api.sent).toHaveLength(2);
    await api.accept(2, id);
    expect(asksBeforeUnload()).toBe(false);
    window.dispatchEvent(new Event('online'));
    expect(api.sent).toHaveLength(2);
  });

  it('届かなかったと分かる前に通信が戻っていても、分かったときに一度だけ保存し直す', async () => {
    const { session, api, id } = openNote();
    write(session, { markdown: '一二' });
    session.fire({ type: 'save' });
    window.dispatchEvent(new Event('online'));
    expect(api.sent).toHaveLength(1);
    await api.lose();
    expect(api.sent).toHaveLength(2);
    await api.lose();
    expect(api.sent).toHaveLength(2);
    window.dispatchEvent(new Event('online'));
    await api.accept(2, id);
    expect(session.state.status.kind).toBe('idle');
  });

  it('捨てた原稿の、届かなかった写真は、通信が戻っても送らず、ファイルも持ち続けない', () => {
    const { session } = openNote();
    const again = vi.fn();
    const reconnect = watchReconnect(again);
    const file = new File([''], '現場.jpg');
    session.body.waiting.set('a', { file, name: file.name, separator: '', reconnect });
    session.discard();
    window.dispatchEvent(new Event('online'));
    expect(again).not.toHaveBeenCalled();
    expect(session.body.waiting.size).toBe(0);
  });

  const bob = { id: 'u-bob', handle: 'bob', displayName: 'Bob', disabled: false };

  it.each(['招待', '競合'])(
    '%sが先でも、競合した原稿を上書きするときに招待を取り消さない',
    async (first) => {
      const { session, api, id } = openNote();
      write(session, { markdown: '変更' });
      session.fire({ type: 'save' });
      const invite = () =>
        session.fire({
          type: 'coEditorsChanged',
          trashScope: 'a'.repeat(64),
          visibility: 'public',
          readers: [],
          coEditors: [bob],
        });
      if (first === '招待') invite();
      await api.sent.at(-1)?.answer({ type: 'conflicted', current: note(id, 2, '別の文') });
      if (first === '競合') invite();
      session.fire({ type: 'overwrite' });
      expect(session.state.note).toMatchObject({ version: 2, coEditors: [bob] });
      await api.accept(3, id);
    },
  );

  it('招待より前の自動保存が後で返っても、招待した人を残し、戻った画面にも変更を知らせる', async () => {
    const { session, api, id } = openNote();
    write(session, { markdown: '変更' });
    session.fire({ type: 'save' });
    takeWrites();
    session.fire({
      type: 'coEditorsChanged',
      trashScope: 'a'.repeat(64),
      visibility: 'public',
      readers: [],
      coEditors: [bob],
    });
    const changed = takeWrites();
    await api.accept(2, id);
    expect(session.state.note).toMatchObject({ version: 2, coEditors: [bob] });
    expect(changed).toBe(true);
  });

  it.each(['招待', '保存'])(
    '別の画面で非公開になったら、%sの応答が先でも共同編集者を戻さない',
    async (first) => {
      const { session, api, id } = openNote();
      write(session, { markdown: '変更' });
      session.fire({ type: 'save' });
      const invited = () =>
        session.fire({
          type: 'coEditorsChanged',
          trashScope: 'a'.repeat(64),
          visibility: 'public',
          readers: [],
          coEditors: [bob],
        });
      if (first === '招待') invited();
      await api.sent
        .at(-1)
        ?.answer({ type: 'saved', current: { ...note(id, 2, '変更'), visibility: 'private' } });
      if (first === '保存') invited();
      expect(session.state.note).toMatchObject({ visibility: 'private', coEditors: [] });
    },
  );

  it('共同編集者を外した後に公開の応答が届いても、外した人を戻さない', async () => {
    const shared = { ...note('n-shared', 1, '一'), coEditors: [bob] };
    const api = heldApi();
    const { session } = open(editorSession(initialAutosave(shared), api.send, 'u'), api);
    session.fire({ type: 'publish', confirmed: confirmationOf(session.state) });
    session.fire({
      type: 'coEditorsChanged',
      trashScope: 'a'.repeat(64),
      visibility: 'public',
      readers: [],
      coEditors: [],
    });
    await api.sent.at(-1)?.answer({ type: 'published', note: { ...shared, publishedRevision: 1 } });
    expect(session.state.note).toMatchObject({ publishedRevision: 1, coEditors: [] });
    expect(session.state.target.coEditors).toEqual([]);
  });

  it('読める人だけを変えたことも、「戻る」で開く読む画面のために覚える', async () => {
    const shared = { ...note('n-shared', 1, '一'), visibility: 'restricted' as const };
    const api = heldApi();
    const { session } = open(editorSession(initialAutosave(shared), api.send, 'u'), api);
    takeWrites();
    const audience = { visibility: 'restricted' as const, readers: [bob] };
    session.fire({ type: 'publish', confirmed: { ...confirmationOf(session.state), audience } });
    await api.sent.at(-1)?.answer({ type: 'published', note: { ...shared, readers: [bob] } });
    expect(takeWrites()).toBe(true);
  });

  it('保存が確定したことを、「戻る」で開く一覧などのために覚え、離れたあとに確定したらすぐ知らせる', async () => {
    const { session, hide, api, id } = openNote();
    const late = vi.fn();
    const unwatch = watchLateWrites(late);
    takeWrites();
    write(session, { markdown: '一二' });
    session.fire({ type: 'save' });
    expect(takeWrites()).toBe(false);
    await api.accept(2, id);
    expect(takeWrites()).toBe(true);
    expect(late).not.toHaveBeenCalled();

    write(session, { markdown: '一二三' });
    hide();
    await api.accept(3, id);
    expect(late).toHaveBeenCalledOnce();
    unwatch();
  });

  it('保存できていないノートを開き直したら、サーバーの下書きではなく、残した入力から続ける', async () => {
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    hide();
    await api.lose();
    expect(sessionToContinue({ id, version: 1 }, 'u')).toBe(session);
    expect(sessionToContinue({ id: 'other', version: 1 }, 'u')).toBeNull();
    expect(sessionToContinue(null, 'u')).toBeNull();
  });

  it('保存が済む前に読んだ古い下書きで開き直したら、この画面で保存した内容から続ける。新しければサーバーの下書きで開く', async () => {
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    hide();
    await api.accept(2, id);
    expect(sessionToContinue({ id, version: 1 }, 'u')).toBe(session);
    expect(sessionToContinue({ id, version: 2 }, 'u')).toBeNull();
    expect(sessionToContinue({ id, version: 3 }, 'u')).toBeNull();
  });

  it('離れたあとで関係を外せなかったと分かったら、同じ版を開き直したときに続けて知らせる', async () => {
    const api = heldApi();
    const id = 'n-related';
    const attached = { ...note(id, 1, '一'), relationIds: ['r1'] };
    const { session, hide } = open(editorSession(initialAutosave(attached), api.send, 'u'), api);
    session.fire({ type: 'removeRelation', id: 'r1' });
    hide();
    await api.sent.at(-1)?.answer({ type: 'conflicted', current: { ...attached, version: 2 } });
    expect(leftEditors()).toEqual([]);
    expect(sessionToContinue({ id, version: 2 }, 'u')).toBe(session);
    expect(sessionToContinue({ id, version: 3 }, 'u')).toBeNull();
  });

  it('離れたあとで関係を付けられなかったと分かったら、同じ版を開き直したときに続けて知らせる', async () => {
    const api = heldApi();
    const id = 'n-relating';
    const { session, hide } = open(
      editorSession(initialAutosave(note(id, 1, '一')), api.send, 'u'),
      api,
    );
    session.fire({ type: 'addRelation', relation });
    hide();
    await api.sent.at(-1)?.answer({ type: 'relationRefused', message: '文がない' });
    expect(sessionToContinue({ id, version: 1 }, 'u')).toBe(session);
    expect(sessionToContinue({ id, version: 2 }, 'u')).toBeNull();
  });

  it('離れたあとで修正提案の反映を断られたと分かったら、見終えるまで、同じ版を開き直したときに続けて知らせる', async () => {
    const { session, hide, api, id } = openNote();
    const suggestion = { id: 's1', fix: { at: 0, original: '一', replacement: '二' } };
    session.fire({ type: 'applySuggestion', suggestion, version: 1 });
    hide();
    await api.sent
      .at(-1)
      ?.answer({ type: 'suggestionRefused', message: '変わった', current: null });
    expect(sessionToContinue({ id, version: 1 }, 'u')).toBe(session);
    expect(sessionToContinue({ id, version: 2 }, 'u')).toBeNull();
    session.fire({ type: 'suggestionNoted' });
    expect(sessionToContinue({ id, version: 1 }, 'u')).toBeNull();
  });

  it('作れていない新しいノートも、新しいノートの画面を開き直したら続きから書ける', async () => {
    const api = heldApi();
    const { session, hide } = open(editorSession(newAutosave('k-1'), api.send, 'u'), api);
    expect(sessionToContinue(null, 'u')).toBeNull();
    write(session, { markdown: '書きかけ' });
    hide();
    await api.lose();
    expect(sessionToContinue(null, 'u')).toBe(session);
    expect(leftEditors()).toEqual([{ id: null, title: '' }]);
    window.dispatchEvent(new Event('online'));
    await api.accept(1, 'n-made');
    expect(sessionToContinue(null, 'u')).toBeNull();
    expect(leftEditors()).toEqual([]);
  });

  it('続きを開いた画面が閉じても、また離れたときと同じに見張る', async () => {
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    // 新しい画面が出てから、前の画面が隠れることもある
    const hideNext = session.show();
    hide();
    expect(api.sent).toHaveLength(0);
    hideNext();
    expect(api.sent).toHaveLength(1);
    await api.lose();
    expect(asksBeforeUnload()).toBe(true);
    window.dispatchEvent(new Event('online'));
    await api.accept(2, id);
  });

  it('保存に失敗したか食い違ったら、ほかのページで知らせる。送っている間と、書く画面を出している間は知らせない', async () => {
    let told = 0;
    const stop = watchLeftEditors(() => {
      told += 1;
    });
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    hide();
    expect(leftEditors()).toEqual([]);
    await api.lose();
    expect(leftEditors()).toEqual([{ id, title: '手順書' }]);
    // 変わらなければ同じ配列を返す（描き直しを繰り返さない）
    expect(leftEditors()).toBe(leftEditors());
    expect(told).toBeGreaterThan(0);

    const hideAgain = session.show();
    expect(leftEditors()).toEqual([]);
    hideAgain();
    await api.sent.at(-1)?.answer({ type: 'conflicted', current: note(id, 5, '別の内容') });
    expect(leftEditors()).toEqual([{ id, title: '手順書' }]);
    stop();
  });
});

describe('ログアウト・ゴミ箱・版の復元の前に済ませる保存', () => {
  it('離れたあとに残った入力も保存し、保存できなければ断る', async () => {
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    hide();
    await api.lose();

    const refused = settlePendingSaves(id);
    expect(api.sent).toHaveLength(2);
    await api.lose();
    expect(await refused).toBe(false);

    const settled = settlePendingSaves();
    expect(api.sent).toHaveLength(3);
    await api.accept(2, id);
    expect(await settled).toBe(true);
  });

  it('待っている間に書く画面を離れても、保存できたかまで待つ', async () => {
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    const settled = settlePendingSaves(id);
    hide();
    await api.accept(2, id);
    expect(await settled).toBe(true);
  });

  it('「書く」で新しい原稿を開くときは、離れた書く画面に残った入力を待たない', async () => {
    const { session, hide, api } = openNote();
    write(session, { markdown: '一二' });
    hide();
    await api.lose();
    expect(await settleOpenEditors()).toBe(true);
    expect(api.sent).toHaveLength(1);
  });
});

describe('本文に入るのを待っている添付', () => {
  it('送っている間と、送れずに残っている間は、タブを閉じる前に確かめる', () => {
    const { session, hide } = openNote();
    session.setAttachments({ uploading: 1, failed: 0 });
    expect(asksBeforeUnload()).toBe(true);
    hide();
    expect(asksBeforeUnload()).toBe(true);
    session.setAttachments({ uploading: 0, failed: 1 });
    expect(asksBeforeUnload()).toBe(true);
    expect(leftEditors()).toHaveLength(1);
    session.setAttachments({ uploading: 0, failed: 0 });
    expect(asksBeforeUnload()).toBe(false);
  });

  it('保存し終えて離れたあとに添付を待ち始めても（描いた図の書き出しが離れたあとに済んだ）、確かめる', () => {
    const { session, hide } = openNote();
    hide();
    expect(asksBeforeUnload()).toBe(false);
    session.setAttachments({ uploading: 1, failed: 0 });
    expect(asksBeforeUnload()).toBe(true);
    session.setAttachments({ uploading: 0, failed: 0 });
    expect(asksBeforeUnload()).toBe(false);
  });

  it('離れたあとに届いて本文に入ったら、入力が止まるのを待たずに保存する', async () => {
    const { session, hide, api, id } = openNote();
    session.setAttachments({ uploading: 1, failed: 0 });
    hide();
    expect(sessionToContinue({ id, version: 1 }, 'u')).toBe(session);
    write(session, { markdown: '一![図](/a)' });
    session.setAttachments({ uploading: 0, failed: 0 });
    expect(api.sent.map(({ request }) => request)).toMatchObject([
      { kind: 'update', draft: { markdown: '一![図](/a)' } },
    ]);
    await api.accept(2, id);
    expect(asksBeforeUnload()).toBe(false);
  });

  it('ログアウトは、送っている添付が本文に入って保存されるまで待つ', async () => {
    const { session, api, id } = openNote();
    session.setAttachments({ uploading: 1, failed: 0 });
    let done = false;
    const settled = settlePendingSaves(id).then((ok) => {
      done = true;
      return ok;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    write(session, { markdown: '一![図](/a)' });
    session.setAttachments({ uploading: 0, failed: 0 });
    await api.accept(2, id);
    expect(await settled).toBe(true);
  });

  it('送れなかった添付が残っていれば、書いた分は保存したうえで断る（移ると添付がどこからも送れなくなる）', async () => {
    const { session, api, id } = openNote();
    write(session, { markdown: '一二' });
    session.setAttachments({ uploading: 0, failed: 1 });
    const refused = settlePendingSaves(id);
    await api.accept(2, id);
    expect(await refused).toBe(false);
    session.setAttachments({ uploading: 0, failed: 0 });
    expect(await settlePendingSaves(id)).toBe(true);
  });
});

it('保存できない原稿を破棄すると、残した入力も待っている添付も捨て、もう知らせず、待たせず、送らない', async () => {
  const { session, hide, api, id } = openNote();
  write(session, { markdown: '一二' });
  session.setAttachments({ uploading: 0, failed: 1 });
  hide();
  await api.lose();
  expect(unsettledSession(id, 'u')).toBe(session);
  const sent = api.sent.length;
  session.discard();
  expect(unsettledSession(id, 'u')).toBeNull();
  expect(leftEditors()).toEqual([]);
  expect(asksBeforeUnload()).toBe(false);
  expect(await settlePendingSaves()).toBe(true);
  expect(api.sent).toHaveLength(sent);
});

it('ページがなくなるときは、送り終えられる keepalive で保存する', async () => {
  const { session, api, id } = openNote();
  write(session, { markdown: '一二' });
  window.dispatchEvent(new Event('pagehide'));
  expect(api.sent.map(({ keepalive }) => keepalive)).toEqual([true]);
  await api.accept(2, id);
});

describe('ログインが切れて作れなかった新しいノート', () => {
  const EXPIRED = {
    type: 'failed',
    message: 'ログインの有効期限が切れました',
    unknown: false,
  } satisfies AutosaveEvent;
  const failToCreate = async (failure: AutosaveEvent = EXPIRED) => {
    const api = heldApi();
    const entry = open(editorSession(newAutosave('k-1'), api.send, 'u'), api);
    write(entry.session, { title: '異動の相談' });
    entry.hide();
    await api.sent.at(-1)?.answer(failure);
    return entry;
  };

  it('同じタブで別の人がログインしたら捨て、その人のノートとして作らない', async () => {
    const { api } = await failToCreate();
    tellSignedIn('other');
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('online'));
    expect(api.sent).toHaveLength(1);
    expect(leftEditors()).toEqual([]);
    expect(sessionToContinue(null, 'u')).toBeNull();
  });

  it('同じ人がログインし直したら、ページを離れるときに作る', async () => {
    const { api } = await failToCreate();
    tellSignedIn('u');
    window.dispatchEvent(new Event('pagehide'));
    expect(api.sent.map(({ keepalive }) => keepalive)).toEqual([false, true]);
    await api.accept(1, 'n-relogin');
  });

  it('届いたか分からない作成が残っていても、別の人がログインしたら送り直さない', async () => {
    const { api } = await failToCreate({ ...EXPIRED, unknown: true });
    tellSignedIn('other');
    window.dispatchEvent(new Event('pagehide'));
    expect(api.sent).toHaveLength(1);
    expect(await settlePendingSaves()).toBe(true);
  });

  it('ほかのタブで別の人がログインしたと分かれば、題を知らせず、ログアウトを断らない。元の人がログインし直せば続きを送る', async () => {
    const { api } = await failToCreate();
    writerSignedIn('u', false);
    window.dispatchEvent(new Event('online'));
    await api.sent.at(-1)?.answer(EXPIRED);
    expect(leftEditors()).toEqual([]);
    expect(sessionToContinue(null, 'other')).toBeNull();
    const logout = settlePendingSaves();
    await until(() => expect(api.sent).toHaveLength(3));
    await api.sent.at(-1)?.answer(EXPIRED);
    expect(await logout).toBe(true);
    expect(asksBeforeUnload()).toBe(true);

    writerSignedIn('u', true);
    window.dispatchEvent(new Event('online'));
    await api.accept(1, 'n-back');
  });

  it('この原稿を送らなくても、ほかの書き込みから別の人のログインが分かれば題を消し、元の人だと分かればまた出す', async () => {
    const { api } = await failToCreate();
    expect(leftEditors()).toHaveLength(1);
    writerSignedIn('u', false);
    writerSignedIn('v', false);
    expect(leftEditors()).toEqual([]);
    writerSignedIn('other', true);
    expect(leftEditors()).toEqual([]);
    writerSignedIn('u', true);
    expect(leftEditors()).toHaveLength(1);
    expect(api.sent).toHaveLength(1);
  });

  it('次の人の保存も断られたとき、最初の人の原稿の題を再び知らせない', async () => {
    writerSignedIn('u', true);
    await failToCreate();
    expect(leftEditors()).toHaveLength(1);
    writerSignedIn('v', true);
    expect(leftEditors()).toEqual([]);
    writerSignedIn('v', false);
    expect(leftEditors()).toEqual([]);
    writerSignedIn('w', true);
    expect(leftEditors()).toEqual([]);
    writerSignedIn('u', true);
    expect(leftEditors()).toHaveLength(1);
  });

  it('ログアウトの前に読み直し、別の人がログインしていれば断らず、元の人なら食い違った原稿を捨てずに断る', async () => {
    const { session, hide, api, id } = openNote();
    write(session, { markdown: '一二' });
    hide();
    await api.sent.at(-1)?.answer({ type: 'conflicted', current: note(id, 3, 'ほか') });
    expect(await settlePendingSaves()).toBe(false);
    // 書き込みの結果からはまだ分からない別の人のログインも、読み直して分かる
    refresh.mockImplementationOnce(async () => writerSignedIn('other', true));
    expect(await settlePendingSaves()).toBe(true);
    refresh.mockImplementationOnce(async () => writerSignedIn('u', true));
    expect(await settlePendingSaves()).toBe(false);
  });

  it('書く画面を開いている間は、別の人がログインしたと分かっても、ログアウトを断って入力を残す', async () => {
    const api = heldApi();
    const { session, hide } = open(editorSession(newAutosave('k-2'), api.send, 'u'), api);
    write(session, { title: '異動の相談' });
    writerSignedIn('u', false);
    session.fire({ type: 'save' });
    await api.sent.at(-1)?.answer(EXPIRED);
    const logout = settlePendingSaves();
    await api.sent.at(-1)?.answer(EXPIRED);
    expect(await logout).toBe(false);
    writerSignedIn('u', true);
    hide();
    session.discard();
  });
});

it('保存後も開いている画面に描きかけの図があれば、移動を断る', async () => {
  const { session, api, id } = openNote();
  write(session, { markdown: '変更' });
  const moving = settleOpenEditors();
  await api.accept(2, id);
  expect(await moving).toBe(true);
  session.body.dialog = { kind: 'diagram', url: null, range: null, unsaved: '描きかけ' };
  try {
    expect(asksBeforeUnload()).toBe(true);
    expect(await settleOpenEditors()).toBe(false);
    expect(api.sent).toHaveLength(1);
  } finally {
    session.body.dialog = null;
  }
  expect(await settleOpenEditors()).toBe(true);
});

it('画面を離れて保存が済んだ原稿には、タブを閉じるときに通知が届かない', async () => {
  const { session, api, id, hide } = openNote();
  write(session, { markdown: '変更' });
  hide();
  await api.accept(2, id);
  const notified = vi.fn();
  const stop = session.subscribe(notified);
  try {
    window.dispatchEvent(new Event('pagehide'));
    expect(notified).not.toHaveBeenCalled();
    expect(api.sent).toHaveLength(1);
  } finally {
    stop();
  }
});
