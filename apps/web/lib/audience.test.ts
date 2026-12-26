import { describe, expect, it } from 'vitest';
import { lostPeople, sameAudience, settledAudience, withPerson } from './audience';

const person = (handle: string) => ({
  id: handle,
  handle,
  displayName: handle,
  disabled: false,
});
const [bob, carol, dave] = [person('bob'), person('carol'), person('dave')];
const restricted = (...readers: (typeof bob)[]) => ({ visibility: 'restricted' as const, readers });

describe('公開範囲を変えると外れる人（lostPeople）', () => {
  const from = { ...restricted(bob, carol), coEditors: [carol, dave] };

  it('非公開にすると、読める人と共同編集者の全員が外れる。両方に入っている人は、共同編集者にだけ数える', () => {
    expect(lostPeople(from, { visibility: 'private', readers: [] })).toEqual({
      readers: [bob],
      coEditors: [carol, dave],
    });
  });

  it('読める人から外しても、共同編集者のまま読める人は数えない', () => {
    expect(lostPeople(from, restricted())).toEqual({ readers: [bob], coEditors: [] });
    expect(lostPeople(from, restricted(bob))).toEqual({ readers: [], coEditors: [] });
  });

  it('全員に公開するときは、だれも外れない', () => {
    expect(lostPeople(from, { visibility: 'public', readers: [] })).toEqual({
      readers: [],
      coEditors: [],
    });
  });
});

it('ほかの公開範囲を選んでいる間は、覚えている読める人を反映しない', () => {
  const chosen = { visibility: 'public' as const, readers: [bob] };
  expect(settledAudience(chosen)).toEqual({ visibility: 'public', readers: [] });
  expect(settledAudience({ ...chosen, visibility: 'restricted' })).toEqual(restricted(bob));
});

it('外して足し直しただけなら、並びが変わっても同じ公開先とみなす', () => {
  const readers = withPerson(withPerson([bob, carol], bob, false), bob, true);
  expect(readers).toEqual([carol, bob]);
  expect(sameAudience(restricted(...readers), restricted(bob, carol))).toBe(true);
  expect(sameAudience(restricted(bob), restricted(bob, carol))).toBe(false);
});
