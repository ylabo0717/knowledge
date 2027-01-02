import {
  MemoryAttachmentRepository,
  MemoryAuditLogRepository,
  MemoryCommentRepository,
  MemoryNoteRepository,
  MemoryObjectStorage,
  MemoryPeerReviewRepository,
  MemorySettingGroupRepository,
  MemorySiteSettingsRepository,
  MemorySuggestionRepository,
  MemoryUserRepository,
  uuidV7Ids,
} from '@knowledge/adapters';
import {
  attachmentPath,
  createNote,
  PIECE_BYTES,
  type SessionViewer,
  uploadAttachment,
} from '@knowledge/core';
import { setupLogger } from '@knowledge/logger';
import { afterEach, expect, it, vi } from 'vitest';
import { ownZip } from './own-zip.js';
import { readZip } from './testing.js';

afterEach(() => vi.restoreAllMocks());

function setup() {
  const users = new MemoryUserRepository();
  const viewer: SessionViewer = {
    kind: 'session',
    role: 'member',
    userId: users.insert({ handle: 'alice', displayName: 'Alice' }),
  };
  const notes = new MemoryNoteRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const deps = {
    notes,
    ids: uuidV7Ids,
    clock: { now: () => new Date('2026-12-20T00:00:00Z') },
    auditLogs: new MemoryAuditLogRepository(users),
    attachments: new MemoryAttachmentRepository([], users.storageCleanups),
    storageCleanups: users.storageCleanups,
    storage: new MemoryObjectStorage(),
    comments: new MemoryCommentRepository(users),
    suggestions,
    peerReviews: new MemoryPeerReviewRepository(users, notes, suggestions),
    settingGroups: new MemorySettingGroupRepository(users),
    siteSettings: new MemorySiteSettingsRepository(users),
    webOrigin: 'https://knowledge.example.com',
  };
  async function upload(filename: string, text: string, who = viewer) {
    const result = await uploadAttachment(
      deps,
      who,
      { filename, bytes: new TextEncoder().encode(text) },
      () => 'a'.repeat(64),
      { image: 100, file: 2 * PIECE_BYTES, total: null },
    );
    if (result.kind !== 'uploaded') throw new Error(result.kind);
    return attachmentPath(result.attachment);
  }
  async function note(body: string, title = '../手順') {
    const created = await createNote(
      deps,
      viewer,
      { title, tags: [], body, emoji: null, visibility: 'private' },
      null,
    );
    if (created.kind !== 'created') throw new Error(created.kind);
    return created.draft.id;
  }
  async function download(selection: 'all' | string[]) {
    const stream = await ownZip(deps, viewer, selection);
    if (!stream || stream === 'changed') throw new Error('no zip');
    return readZip(await new Response(stream).arrayBuffer());
  }
  return { deps, viewer, upload, note, download };
}

it('全体設定を読めなければ、ダウンロードを始めずに失敗にする', async () => {
  const { deps, viewer } = setup();
  vi.spyOn(deps.siteSettings, 'get').mockRejectedValue(new Error('DB'));
  await expect(ownZip(deps, viewer, 'all')).rejects.toThrow('DB');
});

it('同じ題のノートを別々に展開でき、同名の添付もリンク先と内容が一致する', async () => {
  const { note, upload, download, deps } = setup();
  const a = await upload('資料.txt', 'first');
  const b = await upload('資料.txt', 'second');
  const body = `![図](${a}) [同じ](${deps.webOrigin}${a} "表") [別][ref]\n\n[ref]: ${b}\n\n\`[例](${a})\`\n\n[外部](https://example.org${a})`;
  const id = await note(body);
  await note(`[同じ資料](${a})`);
  const files = await download([id]);
  expect(files.size).toBe(3);
  const [md] = [...files.keys()].filter((n) => n.endsWith('/README.md'));
  if (!md) throw new Error('no markdown');
  const folder = md.slice(0, -'README.md'.length);
  expect(folder).toMatch(/^[^/\\]+\/$/);
  expect(files.get(`${folder}files/1-資料.txt`)?.text).toBe('first');
  expect(files.get(`${folder}files/2-資料.txt`)?.text).toBe('second');
  expect(files.get(md)?.text).toContain(
    `![図](./files/1-資料.txt) [同じ](./files/1-資料.txt "表") [別][ref]\n\n[ref]: ./files/2-資料.txt\n\n\`[例](${a})\`\n\n[外部](https://example.org${a})`,
  );
  const all = await download('all');
  expect(all.size).toBe(6);
  expect(all.delete('index.md')).toBe(true);
  expect(new Set([...all.keys()].map((name) => name.split('/')[0])).size).toBe(2);
});

it('他人の非公開資料、外部サイト、コード例を取り込まず、危険なファイル名で展開先を変えない', async () => {
  const { note, upload, download, viewer } = setup();
  const hidden = await upload('secret.txt', 'secret', { ...viewer, userId: uuidV7Ids.newId() });
  const visible = await upload('../../run.cmd', 'sample');
  const example = await upload('example.txt', 'code');
  await note(
    `[読めない](${hidden}) [添付](${visible}) [外部](https://example.org${example})\n\n~~~\n[コード](${example})\n~~~`,
  );
  const files = await download('all');
  expect(files.size).toBe(2);
  const [name] = [...files.keys()].filter((n) => n.includes('/files/'));
  expect(name).toMatch(/^[^/]+\/files\/1-[^/]+\.txt$/);
  expect(files.get(name ?? '')?.text).toBe('sample');
  const text = [...files.values()].find((f) => f.text.includes('[読めない]'))?.text;
  expect(text).toContain('omitted_attachments');
  expect(text).toContain(hidden);
});

it('角かっこの中で日本語が続く添付 URL も同梱し、前後の文字は残す', async () => {
  const { deps, note, upload, download } = setup();
  const path = await upload('a.txt', '本文');
  await note(`[資料 ${deps.webOrigin}${path}を参照]`);
  const files = await download('all');
  expect(files.size).toBe(2);
  expect(
    [...files.values()].some((f) =>
      f.text.includes('[資料 [files/1-a.txt](./files/1-a.txt)を参照]'),
    ),
  ).toBe(true);
});

it('角かっこ内でリンクになった方だけを置換し、文字参照を含む添付も同梱する', async () => {
  const { deps, note, upload, download } = setup();
  const a = deps.webOrigin + (await upload('a.txt', 'A'));
  const b = deps.webOrigin + (await upload('b.txt', 'B'));
  await note(
    `[資料${a}と ${a}を参照]\n\n[資料 &amp; ${b}?a=1&amp;b=2を参照]\n\n[添付](${b}?a=1&amp;b=2)`,
  );
  const files = await download('all');
  const md = [...files.entries()].find(([path]) => path.endsWith('README.md'))?.[1].text;
  expect(md).toContain(`[資料${a}と [files/1-a.txt](./files/1-a.txt)を参照]`);
  expect(md).toContain('[資料 &amp; [files/2-b.txt](./files/2-b.txt)を参照]');
  expect(md).toContain('[添付](./files/2-b.txt)');
  expect(files.size).toBe(3);
});

it.each(['> [資料\n> ', '- [資料\n  ', '[資料 \n', '> - [資料\r\n>   '])(
  '折り返した行の添付を落とさず原文を残す %j',
  async (prefix) => {
    const { deps, note, upload, download } = setup();
    const url = deps.webOrigin + (await upload('a.txt', 'A'));
    await note(`${prefix}${url}を参照]`);
    const files = await download('all');
    const md = [...files.entries()].find(([path]) => path.endsWith('README.md'))?.[1].text;
    expect(md).toContain(`${prefix}[files/1-a.txt](./files/1-a.txt)を参照]`);
    expect(files.size).toBe(2);
  },
);

it('置換範囲を特定できない添付は本文のまま残し、未同梱の URL に記録する', async () => {
  const { deps, note, upload, download } = setup();
  const url = deps.webOrigin + (await upload('a.txt', 'A'));
  // 4 文字字下げした > は引用記号として取り除かれず、原文との照合が合わない。
  const body = `[資料\n    >${url}を参照]`;
  await note(body);
  const files = await download('all');
  expect(files.size).toBe(1);
  const md = [...files.values()][0]?.text;
  expect(md).toContain(`omitted_attachments: ${JSON.stringify([url])}`);
  expect(md).toContain(body);
});

it('同名の原稿が並んでも同梱したIDからだけ該当する README を開ける', async () => {
  const { note, download } = setup();
  const target = await note('東部納期', '【手順】');
  const excluded = await note('同名の未選択原稿');
  const original = `[東部](/notes/${target}) [[手順]] [外](/notes/${excluded})`;
  const source = await note(original, '【手順】');
  const files = await download([source, target]);
  const index = files.get('index.md')?.text;
  expect(index).toBeDefined();
  expect(index).not.toContain(excluded);
  expect(index).not.toContain('[[手順]]');
  const entries = Array.from(
    index?.matchAll(/^- `\/notes\/([\w-]+)` \[`([^\]]+)`\]\(\.\/\2\)$/gm) ?? [],
  );
  expect(entries).toHaveLength(2);
  for (const [id, body] of [
    [target, '東部納期'],
    [source, original],
  ] as const) {
    const path = entries.find(([, key]) => key === id)?.[2] ?? '';
    expect(path).toMatch(/^\d+-_手順_\/README\.md$/);
    expect(files.get(path)?.text).toContain(`id: "${id}"`);
    expect(files.get(path)?.text).toContain(body);
  }
});

it('大きなファイルの続きが読めなければ、書き出しを途中で止めて、理由をログに 1 回残す', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  setupLogger();
  const { note, upload, download, deps } = setup();
  await note(`[資料](${await upload('資料.txt', 'a'.repeat(PIECE_BYTES + 1))})`);
  const get = deps.storage.get.bind(deps.storage);
  vi.spyOn(deps.storage, 'get').mockImplementation((key, span) =>
    span?.start ? Promise.reject(new Error('続きが読めない')) : get(key, span),
  );
  await expect(download('all')).rejects.toThrow('続きが読めない');
  expect(error).toHaveBeenCalledTimes(1);
});
