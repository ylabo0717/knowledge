import { describe, expect, it } from 'vitest';
import type { NoteAccessInfo, Viewer } from './note.js';
import { countsAsView } from './view.js';

describe('countsAsView', () => {
  const note = (over: Partial<NoteAccessInfo> = {}): NoteAccessInfo => ({
    readerIds: [],
    coEditorIds: [],
    ownerId: 'u-owner',
    visibility: 'public',
    deletedAt: null,
    ...over,
  });
  const owner: Viewer = { kind: 'session', userId: 'u-owner', role: 'member' };
  const reader: Viewer = { kind: 'session', userId: 'u-reader', role: 'member' };
  const agent: Viewer = {
    kind: 'token',
    userId: 'u-reader',
    tokenId: 't-1',
    scopes: ['notes:read'],
  };
  const admin: Viewer = { kind: 'session', userId: 'u-admin', role: 'admin' };

  it('公開ノートを持ち主のほかの人が読めば、画面でもトークンでも数える', () => {
    expect(countsAsView(note(), reader)).toBe(true);
    expect(countsAsView(note(), agent)).toBe(true);
  });

  it('持ち主が自分のノートを読んでも数えない', () => {
    expect(countsAsView(note(), owner)).toBe(false);
    expect(countsAsView(note({ visibility: 'private' }), owner)).toBe(false);
  });

  it('管理者が他人の非公開ノートを読んでも数えない', () => {
    expect(countsAsView(note({ visibility: 'private' }), admin)).toBe(false);
  });

  it('ゴミ箱のノートは数えない', () => {
    expect(countsAsView(note({ deletedAt: new Date('2026-11-28T10:00:00+09:00') }), reader)).toBe(
      false,
    );
  });
});
