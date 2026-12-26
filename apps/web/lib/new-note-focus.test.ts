import { describe, expect, it } from 'vitest';
import { focusesBodyOnOpen, watchArrival } from './new-note-focus';

/** Navigation API の偽物。go でページの中の移動（navigate のイベント）を起こす */
function fakeNavigation(activation: NavigationType | null) {
  const target = new EventTarget();
  return {
    activation: activation === null ? null : { navigationType: activation },
    addEventListener: (
      type: 'navigate',
      listener: (event: { navigationType: NavigationType }) => void,
    ) =>
      target.addEventListener(type, (event) =>
        listener(event as Event & { navigationType: NavigationType }),
      ),
    go: (navigationType: NavigationType) =>
      target.dispatchEvent(Object.assign(new Event('navigate'), { navigationType })),
  };
}

describe('watchArrival', () => {
  it('画面の中で移るまでは、ページを開いた操作', () => {
    expect(watchArrival(fakeNavigation('push')).current()).toBe('push');
    expect(watchArrival(fakeNavigation('traverse')).current()).toBe('traverse');
    expect(watchArrival(fakeNavigation(null)).current()).toBe(null);
  });

  it('画面の中で移ったら、最後に移った操作。Next.js が移ったあとに URL を整える replace は数えない', () => {
    const navigation = fakeNavigation('push');
    const arrival = watchArrival(navigation);
    navigation.go('replace');
    expect(arrival.current()).toBe('push');
    navigation.go('traverse');
    navigation.go('replace');
    expect(arrival.current()).toBe('traverse');
    navigation.go('push');
    navigation.go('replace');
    expect(arrival.current()).toBe('push');
  });

  it('「書く」で開いたら、Navigation API に移動が届かなくてもリンクで来たことにする。そのあと戻る・進むで来たら戻る・進む', () => {
    const navigation = fakeNavigation('push');
    const arrival = watchArrival(navigation);
    navigation.go('traverse');
    arrival.opened();
    navigation.go('replace');
    expect(arrival.current()).toBe('push');
    navigation.go('traverse');
    expect(arrival.current()).toBe('traverse');
  });
});

describe('focusesBodyOnOpen', () => {
  it('PC（細かく指せるポインター）で、リンク・読み込み直し・置き換えで開いたら本文にカーソルを置く', () => {
    for (const arrival of ['push', 'reload', 'replace'] as const) {
      expect(focusesBodyOnOpen(arrival, true), arrival).toBe(true);
    }
  });

  it('戻る・進むで来たとき、来た操作が分からないとき、スマートフォン（指で触る）では置かない', () => {
    expect(focusesBodyOnOpen('traverse', true)).toBe(false);
    expect(focusesBodyOnOpen(null, true)).toBe(false);
    expect(focusesBodyOnOpen('push', false)).toBe(false);
  });
});
