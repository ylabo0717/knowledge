import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkeletonWhenSlow } from './skeleton-when-slow';

type Boundary = ReactElement<{ ready: boolean; children: unknown }>;

describe('SkeletonWhenSlow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('150ms のうちに届いた中身は、待ち終えたものをじかに渡す（形を出さない）', async () => {
    const element = (await SkeletonWhenSlow({
      kind: 'page',
      content: Promise.resolve('中身'),
    })) as Boundary;
    expect(element.props).toMatchObject({ ready: true, children: '中身' });
  });

  it('届かなければ、待たずに Promise のまま渡す（形を出して中身を待つ）', async () => {
    const content = new Promise<string>(() => {});
    const result = SkeletonWhenSlow({ kind: 'page', content });
    await vi.advanceTimersByTimeAsync(150);
    const element = (await result) as Boundary;
    expect(element.props.ready).toBe(false);
    expect(element.props.children).toBe(content);
  });

  it('150ms のうちに失敗したら、その失敗を投げる（見つからない・ログインの切れを画面が扱う）', async () => {
    const failure = new Error('見つからない');
    await expect(SkeletonWhenSlow({ kind: 'page', content: Promise.reject(failure) })).rejects.toBe(
      failure,
    );
  });
});
