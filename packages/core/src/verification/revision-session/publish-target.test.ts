import { describe, expect, it } from 'vitest';
import { explore } from '../explore.js';
import {
  correctPublishTargetRules,
  type PublishTargetRules,
  publishTargetSpec,
} from './publish-target.js';

const show = (r: ReturnType<typeof explore>) =>
  r.ok ? `成り立つ（${r.states} 状態）` : `${r.property} が破れる:\n  ${r.trace.join('\n  ')}`;

describe('版の設計: 「公開する」の公開先', () => {
  it('どの順番で動いても、公開した内容は押した人の確かめた公開先にだけ届く', () => {
    const result = explore(publishTargetSpec());
    expect(result.ok, show(result)).toBe(true);
  });

  // 検査が実際に失敗できることを、決まりを 1 つずつ壊して確かめる
  const broken: [keyof PublishTargetRules, string][] = [
    ['publishChecksVersion', 'NoUnseenPublish'],
    ['publishChecksTarget', 'NoUnconfirmedTarget'],
    ['visibilityChangeChecksTarget', 'NoUnconfirmedTarget'],
  ];
  it.each(broken)('%s を守らないと %s が破れる', (rule, property) => {
    const result = explore(publishTargetSpec({ ...correctPublishTargetRules, [rule]: false }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.property).toContain(property);
  });
});
