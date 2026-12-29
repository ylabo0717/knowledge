// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';

const calls = vi.hoisted(() => ({ sent: [] as string[], fail: false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../lib/api', () => {
  const call = (name: string, result: object) => async () => {
    calls.sent.push(name);
    if (calls.fail) throw new Error('届かない');
    return result;
  };
  const target = (kind: string) => ({
    follow: call(`${kind}.follow`, { following: true }),
    unfollow: call(`${kind}.unfollow`, { following: false }),
    mute: call(`${kind}.mute`, { muted: true }),
    unmute: call(`${kind}.unmute`, { muted: false }),
  });
  return { browserApi: { tags: target('tags'), users: target('users') } };
});

import { FollowButtons } from './follow-buttons';

let root: Root;
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const press = (name: string) => act(async () => button(name)?.click());
const pressed = () =>
  ['フォロー', 'ミュート'].map((name) => button(name)?.getAttribute('aria-pressed'));
const status = () => document.querySelector('[role=status]')?.textContent;
/** 読み上げでボタンに添える説明 */
const guide = (name: string) =>
  button(name)
    ?.getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');
const show = (
  target: Parameters<typeof FollowButtons>[0]['target'],
  more: Partial<Parameters<typeof FollowButtons>[0]> = {},
) =>
  act(async () =>
    root.render(
      <WithMessages>
        <FollowButtons target={target} initial="follow" {...more} />
      </WithMessages>,
    ),
  );

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(calls, { sent: [], fail: false });
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('FollowButtons', () => {
  it('フォローしているタグのミュートを押すと入れ替わり、もう一度押すとどちらでもなくなる', async () => {
    await show({ kind: 'tag', tag: '日報' });
    expect(pressed()).toEqual(['true', 'false']);
    expect(guide('ミュート')).toContain('ミュートするとフォローが外れます');
    await press('ミュート');
    expect(pressed()).toEqual(['false', 'true']);
    expect(status()).toBe(
      'フォローを解除してミュートしました。このタグのノートは、トップと新着通知に表示されません。検索とこのページには表示されます。',
    );
    await press('ミュート');
    expect(pressed()).toEqual(['false', 'false']);
    expect(status()).toContain('フォローするには「フォロー」を押してください');
    await press('フォロー');
    expect(pressed()).toEqual(['true', 'false']);
    expect(status()).not.toContain('ミュートを解除');
    expect(calls.sent).toEqual(['tags.mute', 'tags.unmute', 'tags.follow']);
  });

  it('フォローしたことがない人にも、ミュートの解除後は新しくフォローする方法を案内する', async () => {
    await show({ kind: 'author', handle: 'bob' }, { initial: null });
    await press('ミュート');
    expect(guide('フォロー')).toContain('ミュートを解除しただけでは、フォロー中にはなりません');
    await press('ミュート');
    expect(pressed()).toEqual(['false', 'false']);
    expect(status()).toBe('ミュートを解除しました。フォローするには「フォロー」を押してください。');
  });

  it('送れなければ、いまの状態のまま知らせる', async () => {
    calls.fail = true;
    await show({ kind: 'tag', tag: '日報' });
    await press('ミュート');
    expect(pressed()).toEqual(['true', 'false']);
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'ミュートできませんでした。通信状況を確認して、もう一度押してください。',
    );
  });

  it('人もフォローとミュートのどちらか一方で、説明と知らせは、その人のノートのこととして書く', async () => {
    await show({ kind: 'author', handle: 'bob' });
    expect(pressed()).toEqual(['true', 'false']);
    expect(guide('フォロー')).toMatch(/^この人のノートを/);
    expect(guide('ミュート')).toMatch(/^この人のノートを/);
    await press('ミュート');
    expect(pressed()).toEqual(['false', 'true']);
    expect(status()).toBe(
      'フォローを解除してミュートしました。この人のノートは、トップと新着通知に表示されません。検索とこのページには表示されます。',
    );
    expect(guide('フォロー')).toContain('「フォロー」を押すとミュートが解除されます');
    await press('フォロー');
    expect(pressed()).toEqual(['true', 'false']);
    expect(status()).toContain('ミュートを解除してフォローしました');
    expect(calls.sent).toEqual(['users.mute', 'users.follow']);
  });

  it('ノートではフォローだけを出し、ミュートを解除してフォローできることを伝える', async () => {
    await show({ kind: 'author', handle: 'bob' }, { initial: 'mute', mode: 'follow' });
    expect(pressed()).toEqual(['false', undefined]);
    expect(guide('フォロー')).toContain('ミュートが解除されます');
    await press('フォロー');
    expect(pressed()).toEqual(['true', undefined]);
    expect(status()).toContain('ミュートを解除してフォローしました');
    expect(document.body.textContent).not.toContain('ミュートするとフォローが外れます');
    await press('フォロー');
    expect(pressed()).toEqual(['false', undefined]);
    expect(calls.sent).toEqual(['users.follow', 'users.unfollow']);
  });

  it('やめることだけができる相手（無効になった人）には、いましている方のボタンだけを出す', async () => {
    await show({ kind: 'author', handle: 'bob' }, { initial: 'mute', mode: 'release' });
    expect(pressed()).toEqual([undefined, 'true']);
    await press('ミュート');
    expect(pressed()).toEqual([undefined, 'false']);
    expect(status()).toBe('ミュートを解除しました');
    expect(calls.sent).toEqual(['users.unmute']);
  });
});
