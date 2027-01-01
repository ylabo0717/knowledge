import { describe, expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import { SITE_GUIDE_TEMPLATES, type SiteGuide } from '../domain/site-guide.js';
import type {
  AttachmentRepository,
  BookRepository,
  MarkdownRenderer,
  NoteRepository,
} from '../ports/index.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { getSiteGuide, siteGuideFiles, siteGuideReader, updateSiteGuide } from './site-guide.js';

const now = new Date('2026-12-27T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };
const other: Viewer = { kind: 'session', userId: 'u-2', role: 'admin' };
const member: Viewer = { ...admin, role: 'member' };

const FILE = '018f0000-0000-7000-8000-000000000001';
const image = `![図](/files/${FILE}/a.png)`;

/** 本文をそのまま HTML にする変換の偽物。broken に入れた本文は変換できない */
function setup() {
  const { settingGroups, state, audits } = memorySettingGroup<'siteGuide'>('siteGuide', null);
  const rendered: string[] = [];
  const broken = new Set<string>();
  const askedFiles: unknown[] = [];
  const linksReadableBy: unknown[] = [];
  const markdown: Pick<MarkdownRenderer, 'render'> = {
    render: async (body, resolvers) => {
      rendered.push(body);
      if (body.includes(FILE)) await resolvers.files([FILE]);
      if (body.includes('[[')) await resolvers.links([{ kind: 'title', title: 'はじめに' }]);
      if (broken.has(body)) return null;
      return {
        html: `<p>${body}</p>`,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      };
    },
  };
  const deps = {
    settingGroups,
    markdown,
    clock: { now: () => now },
    notes: {
      resolveLinks: async (_refs, readableBy) => {
        linksReadableBy.push(readableBy);
        return [];
      },
    } as Pick<NoteRepository, 'resolveLinks'> as NoteRepository,
    books: {} as BookRepository,
    users: { findActiveByHandles: async () => [] },
    attachments: {
      findUploaded: async (writers) => {
        askedFiles.push(...writers);
        return [];
      },
    } satisfies Pick<AttachmentRepository, 'findUploaded'>,
  };
  /** いまの案内をもとに、一部の言語だけを変えて保存する */
  const save = async (viewer: Viewer, change: { ja?: string; en?: string }) => {
    const current = await getSiteGuide(deps, admin);
    if (current === 'forbidden') throw new Error('管理者なので読める');
    const { defaults: _, ...base } = current;
    return updateSiteGuide(deps, viewer, { ...base, ...change }, base);
  };
  return {
    deps,
    state,
    audits,
    rendered,
    broken,
    askedFiles,
    linksReadableBy,
    save,
    read: siteGuideReader(deps),
  };
}

describe('siteGuideReader', () => {
  it('ひな形のままなら、選んだ言語のひな形を返し、2 回目からは変換し直さない', async () => {
    const { read, rendered } = setup();
    const ja = await read('ja');
    expect(ja).toEqual({
      html: expect.stringContaining('## 書かないこと'),
      markdown: SITE_GUIDE_TEMPLATES.ja,
      updatedAt: null,
    });
    expect((await read('en')).html).toContain('## What not to write');
    expect(await read('ja')).toEqual(ja);
    expect(rendered).toHaveLength(2);
  });

  it('ひな形を変換できなければ投げ、次に読むときに変換し直す', async () => {
    const { deps, read, broken } = setup();
    const view = await getSiteGuide(deps, admin);
    if (view === 'forbidden') throw new Error('管理者なので読める');
    broken.add(view.ja);
    await expect(read('ja')).rejects.toThrow('ひな形を変換できない');
    broken.clear();
    expect((await read('ja')).html).toContain('## 目的');
  });

  it('管理者が書いた言語は、保存したときに変換したものを返す。ほかの言語はひな形のまま', async () => {
    const { read, save, rendered } = setup();
    await save(admin, { ja: '私たちの決まり' });
    expect(await read('ja')).toEqual({
      html: '<p>私たちの決まり</p>',
      markdown: '私たちの決まり',
      updatedAt: now.toISOString(),
    });
    expect((await read('en')).updatedAt).toBeNull();
    expect(rendered.filter((body) => body === '私たちの決まり')).toHaveLength(1);
  });
});

describe('updateSiteGuide', () => {
  it('管理者だけが変えられて、監査ログに残る', async () => {
    const { deps, audits, save } = setup();
    expect(await getSiteGuide(deps, member)).toBe('forbidden');
    expect(await save(member, { ja: 'x' })).toEqual({ kind: 'forbidden' });
    expect(await save(admin, { ja: '日本語', en: 'English' })).toMatchObject({
      kind: 'saved',
      view: { ja: '日本語', en: 'English' },
    });
    expect(audits).toEqual([
      {
        actorId: 'u-1',
        action: 'settings.site_guide_changed',
        targetId: null,
        detail: '{"ja":"日本語","en":"English","startHere":null}',
        at: now,
      },
    ]);
  });

  it('初期の文面に戻した言語は残さない', async () => {
    const { deps, state, save } = setup();
    await save(admin, { ja: '日本語', en: 'English' });
    const view = await getSiteGuide(deps, admin);
    if (view === 'forbidden') throw new Error('管理者なので読める');
    await save(admin, { ja: view.defaults.ja });
    expect(Object.keys(state.stored?.texts ?? {})).toEqual(['en']);
  });

  it('見ていた本文と違えば変えない。もう送った内容になっていれば、変換も記録もせずに保存済みにする', async () => {
    const { deps, audits, rendered, save } = setup();
    await save(admin, { ja: 'A', en: 'E' });
    const base = { ja: '前', en: 'E', startHere: null };
    expect(await updateSiteGuide(deps, admin, { ...base, ja: 'B' }, base)).toMatchObject({
      kind: 'changed',
      current: { ja: 'A', en: 'E' },
    });
    rendered.length = 0;
    expect(await updateSiteGuide(deps, admin, { ...base, ja: 'A' }, base)).toMatchObject({
      kind: 'saved',
    });
    expect(rendered).toEqual([]);
    expect(audits).toHaveLength(1);
  });

  it('見ていたあとに、最初に読むものだけがほかの管理者に変えられていても断り、いまのものを返す', async () => {
    const { deps, state } = setup();
    const startHere = { kind: 'note', id: 'n-1' } as const;
    state.stored = { texts: {}, files: [], startHere };
    const base = { ...SITE_GUIDE_TEMPLATES, startHere: null };
    expect(await updateSiteGuide(deps, admin, { ...base, ja: '直した' }, base)).toMatchObject({
      kind: 'changed',
      current: { startHere },
    });
    expect(state.stored).toMatchObject({ texts: {}, startHere });
  });

  it('読んでから書くまでの間にほかの管理者が変えたら、照合し直して断る', async () => {
    const { deps, state, save } = setup();
    const theirs: SiteGuide = {
      texts: { ja: { markdown: '先の変更', html: '', updatedAt: now.toISOString() } },
      files: [],
    };
    const { render } = deps.markdown;
    deps.markdown.render = async (...args) => {
      state.stored = theirs;
      return render(...args);
    };
    expect(await save(admin, { ja: 'あとの変更' })).toMatchObject({
      kind: 'changed',
      current: { ja: '先の変更' },
    });
    expect(state.stored).toBe(theirs);
  });

  it('どちらかの言語の本文を変換できなければ、何も変えない', async () => {
    const { state, broken, save } = setup();
    broken.add('too long');
    expect(await save(admin, { ja: '日本語', en: 'too long' })).toEqual({ kind: 'too_complex' });
    expect(state.stored).toBeNull();
  });

  it('内部リンクは、保存する管理者に読めるかではなく、だれでも読めるノートから探す', async () => {
    const { linksReadableBy, save } = setup();
    await save(admin, { ja: '[[はじめに]]' });
    expect(linksReadableBy).toEqual([null]);
  });

  it('ファイルを書き入れた人を記録する。本文から外すと使わなくなり、ほかの管理者が貼り直しても、前に書き入れた人の記録は残る', async () => {
    const { deps, askedFiles, save } = setup();
    const written = [{ attachmentId: FILE, writerId: 'u-1' }];
    await save(admin, { ja: image });
    expect(await siteGuideFiles(deps)).toEqual(written);
    await save(other, { ja: '外した', en: `translated ${image}` });
    expect(await siteGuideFiles(deps)).toEqual(written);
    await save(other, { en: 'none' });
    expect(await siteGuideFiles(deps)).toEqual([]);
    await save(other, { ja: image });
    const both = [...written, { attachmentId: FILE, writerId: 'u-2' }];
    expect(await siteGuideFiles(deps)).toEqual(both);
    expect(askedFiles).toEqual([...written, ...written, ...both]);
  });
});
