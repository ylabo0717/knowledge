import { MailDeliveryError } from '@knowledge/core';
import { getMeter } from '@knowledge/metrics';

/**
 * 送れなかったメールを、わけごとに数える関数を作る。メールの失敗は次の回に送り直すのでジョブの失敗にならず、
 * 数えなければ、SMTP サーバーにつながらないままでも監視から見えない。
 * わけを分けるのは、宛先 1 つが断られ続けているだけ（refused）のときに、サーバーの不調として知らせないため
 */
export function mailFailureCounter(): (failed: readonly { error: unknown }[]) => void {
  const counter = getMeter().createCounter('knowledge.mail.failures', {
    description: 'ジョブ処理が送れなかったメールの数（送り直しも 1 回ずつ数える。reason: わけ）',
  });
  return (failed) => {
    for (const { error } of failed) {
      counter.add(1, { reason: error instanceof MailDeliveryError ? error.reason : 'other' });
    }
  };
}
