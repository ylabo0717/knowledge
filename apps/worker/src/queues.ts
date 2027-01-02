import type { PgBoss } from 'pg-boss';
import { ONE_AT_A_TIME, registerJob } from './register-job.js';

export const QUEUES = {
  closeIdleSessions: 'revisions.close-idle-sessions',
  embedNotes: 'search.embed-notes',
  embedAttachments: 'search.embed-attachments',
  purgeLogins: 'auth.purge-expired',
  readContents: 'attachments.read-contents',
  convertOffice: 'attachments.convert-office',
  shrinkImages: 'attachments.shrink-images',
  purgeTrash: 'notes.purge-trash',
  deleteUnusedAttachments: 'attachments.delete-unused',
  rollupViews: 'insights.rollup',
  rollupUsage: 'usage.rollup',
  purgeUsage: 'usage.purge',
  cleanUpStorage: 'storage.cleanup',
  purgeEvents: 'outbox.purge',
  sendNotifications: 'notifications.send',
  sendWeeklyMails: 'notifications.send-weekly',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

interface QueueRule {
  /** 定期実行の時刻（cron）。tz がなければ UTC */
  cron: string;
  tz?: string;
  /**
   * 重ねて動かさないか。埋め込みの作成と Office ファイルの変換は、待つあいだに次の定期実行が来ても推論や変換のサーバーを混ませないため、
   * 通知のメールと週次のお知らせは、同じメールを 2 通送らないため。中身の読み取りと変換は、ファイルごとの失敗を 1 回の定期実行に 1 回だけ数えるため
   */
  oneAtATime?: true;
}

const RULES: Record<QueueName, QueueRule> = {
  // 10分止まった編集セッションを版として区切る
  [QUEUES.closeIdleSessions]: { cron: '* * * * *' },
  // 予約したノートの意味検索の埋め込みを作る。予約はイベントの配信がするので、
  // 公開から埋め込みができるまでは最長で 1 分ほど（推論の速さと予約の数による）。いままでのノートとモデルを変えたあとの作り直しも、ここで進める
  [QUEUES.embedNotes]: { cron: '* * * * *', oneAtATime: true },
  [QUEUES.embedAttachments]: { cron: '* * * * *', oneAtATime: true },
  // 期限切れのログインのセッションと、窓の終わった試行の回数を消す。存在しないユーザー名の試行でも行が増えるので、毎時消す。
  // 結果の届かないまま期限が切れて 1 時間たったレビューの依頼も、本文の写しを持つので、一緒に消す
  [QUEUES.purgeLogins]: { cron: '0 * * * *' },
  // アップロードされた添付の中身の文字と、PDF のページ数・表紙を読む。
  // アップロードから、読む画面のカードに表紙が出て、文字が読めるようになるまでは、最長で 1 分ほど
  [QUEUES.readContents]: { cron: '* * * * *', oneAtATime: true },
  // アップロードされた Word と PowerPoint を、画面に表示するための PDF に変換する
  [QUEUES.convertOffice]: { cron: '* * * * *', oneAtATime: true },
  // アップロードされた写真を、読む画面に送る大きさに小さくする
  [QUEUES.shrinkImages]: { cron: '* * * * *', oneAtATime: true },
  // 完全に消す予定の日時（ゴミ箱に移してから 30 日）を過ぎたノートを消す。
  // 予定を過ぎてから消えるまでは、最長で 1 時間
  [QUEUES.purgeTrash]: { cron: '0 * * * *' },
  // ノートにもコメントにも「このサイトについて」にも、残っている画像の編集のもとにも使われないまま 24 時間たった添付を消す。
  // 使われなくなったことにも毎時気づくので、消えるまでは 24〜25 時間ほど。実体は次の storage.cleanup が消す
  [QUEUES.deleteUnusedAttachments]: { cron: '0 * * * *' },
  // 日本時間の昨日と今日の閲覧を集計し直す。
  // ノートごとの読者数と AI 参照回数は、この集計が成功すると更新される
  [QUEUES.rollupViews]: { cron: '*/10 * * * *' },
  // 使った人の日ごとの記録を作り直す。管理者の画面の数は、使ってから最長で 10 分遅れる
  [QUEUES.rollupUsage]: { cron: '*/10 * * * *' },
  // 残さないと決めた利用の記録（保存期間を過ぎたものと、残さない検索した言葉）を消す。
  // 設定を変えてから消えるまでは、最長で 1 時間
  [QUEUES.purgeUsage]: { cron: '0 * * * *' },
  // 登録できなかった添付・アイコンの実体と、替えた・外したアイコンの画像を消す
  [QUEUES.cleanUpStorage]: { cron: '*/10 * * * *' },
  // 配り終えて 30 日たったイベントと、送り終えて 30 日たった新しいノートの知らせを消す
  [QUEUES.purgeEvents]: { cron: '0 * * * *' },
  // コメント・返信・いいねの通知をメールで送る。通知はイベントの配信で作るので、
  // 反応からメールまでは最長で 1 分ほど。いいねだけは、まとめるために待つ（core の LIKE_MAIL_WAIT_MS）ので、30 分ほどかかる
  [QUEUES.sendNotifications]: { cron: '* * * * *', oneAtATime: true },
  // 先週、自分のノートが何人に読まれたかをメールで送る。月曜の 9 時から、残りと送れなかった人へ 1 分ごとに送る。
  // 送る時間かどうかは中核（weeklyMailPeriod）が確かめる
  [QUEUES.sendWeeklyMails]: { cron: '* 9-23 * * 1', tz: 'Asia/Tokyo', oneAtATime: true },
};

/** すべてのキューを作り、ジョブの中身を登録して、定期実行を始める。動いているジョブの名前を running に入れる */
export async function registerQueues(
  boss: PgBoss,
  handlers: Record<QueueName, () => Promise<void>>,
  running = new Set<string>(),
): Promise<void> {
  for (const name of Object.values(QUEUES)) {
    const { cron, tz, oneAtATime } = RULES[name];
    const run = async () => {
      running.add(name);
      try {
        await handlers[name]();
      } finally {
        running.delete(name);
      }
    };
    await registerJob(boss, name, run, oneAtATime ? ONE_AT_A_TIME : {});
    await boss.schedule(name, cron, null, { tz });
  }
}
