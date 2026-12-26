import type { BackupMonitor } from '@knowledge/core';
import { getMeter } from '@knowledge/metrics';

/**
 * 最後にバックアップが取れた日時を、計測を送るたびに読む。1 度も取れていなければ 0 を出す。
 * 何も出さないと、監視が「取れていない」と「計測が届いていない」を区別できず、設定を忘れたことを知らせられない
 */
export function observeBackup(backups: BackupMonitor): void {
  getMeter()
    .createObservableGauge('knowledge.backup.last_completed', {
      description: '最後にバックアップが取れた日時（UNIX 時間。1 度もなければ 0）',
      unit: 's',
    })
    .addCallback(async (result) => {
      const last = await backups.lastCompletedAt();
      result.observe(last === null ? 0 : last.getTime() / 1000);
    });
}
