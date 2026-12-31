import { describe, expect, it } from 'vitest';
import { sessionCloseReason } from '../../domain/revision.js';
import { explore } from '../explore.js';
import { correctRules, type Rules, revisionSessionSpec, samePerson, twoPeople } from './model.js';

const show = (r: ReturnType<typeof explore>) =>
  r.ok ? `成り立つ（${r.states} 状態）` : `${r.property} が破れる:\n  ${r.trace.join('\n  ')}`;

describe('版の設計: 編集セッションと版', () => {
  // 上限は、同じ探索をする notes.test.ts の「編集セッションの全操作を照合する」とそろえる
  it('同じ人の 2 つのタブと AI がどの順番で動いても、版の約束が守られる', {
    timeout: 120_000,
  }, () => {
    const result = explore(revisionSessionSpec());
    expect(result.ok, show(result)).toBe(true);
  });

  it('持ち主と共同編集者が、引き継ぎながらどの順番で動いても、版の約束が守られる', {
    timeout: 120_000,
  }, () => {
    const result = explore(revisionSessionSpec(correctRules, twoPeople));
    expect(result.ok, show(result)).toBe(true);
  });

  // 検査が実際に失敗できることを、決まりを 1 つずつ壊して確かめる
  const broken: [keyof Rules, string][] = [
    ['workerClosesInOneTransaction', 'NoLostHistory'],
    ['publishOnlyClosesOpenSession', 'NoEmptyRevision'],
    ['agentClosesHumanSessionFirst', 'NoMixedRevision'],
    ['restoreClosesSessionFirst', 'NoLostHistory'],
    ['restoreBumpsVersion', 'NoLostUpdate'],
    ['restoreChecksVersion', 'NoLostUpdate'],
    ['publishChecksVersion', 'NoUnseenPublish'],
  ];
  it.each(broken)('%s を守らないと %s が破れる', (rule, property) => {
    const result = explore(revisionSessionSpec({ ...correctRules, [rule]: false }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.property).toContain(property);
  });

  // 2 人で書くときの決まり
  const brokenForTwo: [keyof Rules, string][] = [
    ['onlyEditorWrites', 'NoMixedRevision'],
    ['takeoverClosesSession', 'PublishedIsRevision'],
    ['unwrittenSessionLeavesNoRevision', 'NoEmptyRevision'],
  ];
  it.each(brokenForTwo)('2 人で書くとき、%s を守らないと %s が破れる', (rule, property) => {
    const result = explore(revisionSessionSpec({ ...correctRules, [rule]: false }, twoPeople));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.property).toContain(property);
  });

  it('区切りの判定が「編集が止まった」を見落とすと SessionsCloseOnTime が破れる', () => {
    const noIdle: typeof sessionCloseReason = (session, now, settings) => {
      const reason = sessionCloseReason(session, now, settings);
      return reason === 'idle' ? null : reason;
    };
    const result = explore(revisionSessionSpec(correctRules, samePerson, noIdle));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.property).toBe('SessionsCloseOnTime');
  });
});
