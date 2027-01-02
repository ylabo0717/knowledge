import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wordsIn } from '../i18n/testing';
import type { NoteConnections } from './api';
import { noteWords } from './note-display';
import { addSectionConnections, connectionsInTime } from './section-connections';

const t = wordsIn('ConnectionButtons');
const words = noteWords(wordsIn('NoteWords'), 'ja', 'Asia/Tokyo');

const source = '0190c3a2-1111-7000-8000-00000000000a';

type Evidence = NonNullable<NoteConnections['relations'][number]['evidence']>;
type Reason = NoteConnections['suggestions'][number]['reasons'][number];

const note = (last: string): NoteConnections['relations'][number]['note'] => ({
  id: `0190c3a2-1111-7000-8000-00000000000${last}`,
  number: 2,
  title: '設計',
  author: { id: 'u1', handle: 'hanako', displayName: '山田 花子', disabled: false },
  visibility: 'public',
  status: 'normal',
  aiGenerated: false,
  createdByType: 'human' as const,
  lastEditedByType: 'human' as const,
  updatedAt: '2026-12-14T01:00:00.000Z',
  url: `https://kb.example/notes/0190c3a2-1111-7000-8000-00000000000${last}`,
  revision: 4,
});

/** 起点のノートの、見出し anchor の節（null なら最初の見出しより前）にある根拠 */
const evidenceIn = (anchor: string | null): Evidence => ({
  noteId: source,
  revision: 3,
  heading: anchor === null ? null : { text: anchor, anchor },
  text: '先に設計を読む。',
});

const outgoing = (
  last: string,
  evidence: Evidence | null,
): NoteConnections['relations'][number] => ({
  kind: 'references',
  direction: 'outgoing',
  scope: 'note',
  note: note(last),
  evidence,
});

const mention = (anchor: string | null): Reason => ({
  kind: 'title_mention',
  sameTitle: false,
  evidence: evidenceIn(anchor),
});

const sameCode = (anchor: string | null): Reason => ({
  kind: 'same_identifier',
  identifier: 'ERR_42',
  evidence: evidenceIn(anchor),
  targetEvidence: null,
});

/** ノート全体（見出しなし）で取ったつながり */
const whole = (
  found: Partial<Pick<NoteConnections, 'typedRelations' | 'relations' | 'suggestions'>>,
) => ({
  source: {
    id: source,
    title: '手順書',
    url: `https://kb.example/notes/${source}`,
    revision: 3,
    heading: null,
  },
  relations: [],
  typedRelations: [],
  suggestions: [],
  truncated: false,
  ...found,
});

/** packages/markdown が公開時に書く、最上位の見出し */
const heading = (anchor: string, inner = anchor, level = 2) =>
  `<h${level} id="${anchor}">${inner}<a href="#${anchor}" class="heading-anchor" aria-label="「${anchor}」へのリンク"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M10 13"></path></svg></a></h${level}>`;

const sectionButton = (anchor: string) =>
  `<div class="section-connections"><button type="button" class="connections-button" lang="ja" data-anchor="${anchor}" aria-haspopup="dialog" aria-expanded="false">この節の関連</button></div>`;

const noteButton =
  '<div class="note-connections"><button type="button" class="connections-button" lang="ja" aria-haspopup="dialog" aria-expanded="false">このノートの関連</button></div>';

describe('addSectionConnections', () => {
  it('種類のある関係は、付けた向きでも付けられた向きでも、このノートの側の節にボタンを足す', () => {
    const typed = (direction: 'outgoing' | 'incoming', anchor: string) => {
      const own = evidenceIn(anchor);
      const other = { ...evidenceIn('相手の節'), noteId: note('b').id };
      return {
        id: anchor,
        kind: 'supplements' as const,
        direction,
        condition: null,
        note: note('b'),
        sourceEvidence: direction === 'outgoing' ? own : other,
        targetEvidence: direction === 'outgoing' ? other : own,
      };
    };
    const html = `${heading('準備')}${heading('手順')}${heading('相手の節')}`;
    const connections = whole({
      typedRelations: [typed('outgoing', '準備'), typed('incoming', '手順')],
    });
    expect(addSectionConnections(html, connections, t, words)).toBe(
      `${heading('準備')}${sectionButton('準備')}${heading('手順')}${sectionButton('手順')}${heading('相手の節')}`,
    );
  });

  it('リンクか候補の根拠がある節の、見出しのすぐ後ろにだけボタンを足す', () => {
    const html = `${heading('準備')}<p>a</p>${heading('手順')}<p>b</p>${heading('対処', '対処', 3)}<p>c</p>`;
    const connections = whole({
      relations: [outgoing('b', evidenceIn('手順'))],
      suggestions: [{ note: note('c'), sharedTags: [], reasons: [sameCode('対処')] }],
    });
    expect(addSectionConnections(html, connections, t, words)).toBe(
      `${heading('準備')}<p>a</p>${heading('手順')}${sectionButton('手順')}<p>b</p>` +
        `${heading('対処', '対処', 3)}${sectionButton('対処')}<p>c</p>`,
    );
  });

  it('同じ節に根拠がいくつあってもボタンは 1 つで、候補の理由ごとに、それぞれの節に付ける', () => {
    const html = `${heading('手順')}<p>a</p>${heading('対処')}<p>b</p>`;
    const connections = whole({
      relations: [outgoing('b', evidenceIn('手順')), outgoing('c', evidenceIn('手順'))],
      suggestions: [
        { note: note('d'), sharedTags: [], reasons: [mention('手順'), sameCode('対処')] },
      ],
    });
    expect(addSectionConnections(html, connections, t, words)).toBe(
      `${heading('手順')}${sectionButton('手順')}<p>a</p>${heading('対処')}${sectionButton('対処')}<p>b</p>`,
    );
  });

  it('最初の見出しより前の根拠と、節の分からないリンクは、本文の終わりの 1 つのボタンにまとめる', () => {
    const html = `<p>a</p>${heading('手順')}<p>b</p>`;
    const connections = whole({
      relations: [outgoing('b', null), outgoing('c', evidenceIn(null))],
      suggestions: [{ note: note('d'), sharedTags: [], reasons: [mention(null)] }],
    });
    expect(addSectionConnections(html, connections, t, words)).toBe(`${html}${noteButton}`);
  });

  it('このノートへのリンクだけなら何も足さない（本文の下の欄に出ている）', () => {
    const html = `${heading('手順')}<p>a</p>`;
    const incoming: NoteConnections['relations'][number] = {
      ...outgoing('b', { ...evidenceIn('手順'), noteId: note('b').id }),
      direction: 'incoming',
    };
    expect(addSectionConnections(html, whole({ relations: [incoming] }), t, words)).toBe(html);
  });

  it('つながりを取れなかったときは、本文をそのまま返す', () => {
    const html = `${heading('手順')}<p>a</p>`;
    expect(addSectionConnections(html, null, t, words)).toBe(html);
  });

  it('リンクのアイコンのない、前に公開した見出しにも付ける', () => {
    expect(
      addSectionConnections(
        '<h2 id="手順">手順</h2><p>a</p>',
        whole({ relations: [outgoing('b', evidenceIn('手順'))] }),
        t,
        words,
      ),
    ).toBe(`<h2 id="手順">手順</h2>${sectionButton('手順')}<p>a</p>`);
  });

  // 属性の値の中の < > は逃がされないので、文字列で閉じタグを探すと、属性の中へ差し込んで本文から任意の HTML を出させてしまう
  it('見出しの中の属性の値に閉じタグを書いても、本物の閉じタグの後ろに足す', () => {
    const inner = '図 <img src="i.png" alt="a > b" title="</h2><img src=x onerror=alert(1)>">';
    const html = `${heading('図-a--b', inner)}<p>a</p>`;
    expect(
      addSectionConnections(
        html,
        whole({ relations: [outgoing('b', evidenceIn('図-a--b'))] }),
        t,
        words,
      ),
    ).toBe(`${heading('図-a--b', inner)}${sectionButton('図-a--b')}<p>a</p>`);
  });

  it('属性の値の中の見出しの形には足さない', () => {
    const forged =
      '<p><a href="https://e.com" title="<h2 id=&#x22;手順&#x22;>">t</a>' +
      '<a href="https://e.com" title="<h2 id=">手順</a><a href="https://e.com" title="</h2>">u</a></p>';
    const html = `${forged}${heading('手順')}<p>a</p>`;
    expect(
      addSectionConnections(
        html,
        whole({ relations: [outgoing('b', evidenceIn('手順'))] }),
        t,
        words,
      ),
    ).toBe(`${forged}${heading('手順')}${sectionButton('手順')}<p>a</p>`);
  });
});

describe('connectionsInTime', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const ready = Promise.resolve();

  it('間に合えば、取れたつながりを返す', async () => {
    const connections = whole({});
    expect(await connectionsInTime(Promise.resolve(connections), ready)).toBe(connections);
  });

  it('取れなければ null を返す（本文を落とさない）', async () => {
    expect(await connectionsInTime(Promise.reject(new Error('API の不調')), ready)).toBeNull();
  });

  it('届かなければ、待つのをやめて null を返す（本文を待たせない）', async () => {
    const result = connectionsInTime(new Promise(() => {}), ready);
    await vi.advanceTimersToNextTimerAsync();
    expect(await result).toBeNull();
  });

  it('待つ時間は本文がそろってから数え、本文より先に届いたつながりは必ず使う', async () => {
    const connections = whole({});
    const after = <T>(ms: number, value: T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
    // つながりは上限の 300ms を過ぎてから、本文はさらに後に届く
    const result = connectionsInTime(after(1000, connections), after(2000, null));
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toBe(connections);
  });
});
