import {
  contentReaderFromEnv,
  databaseUrlFromEnv,
  GotenbergOfficeConverter,
  HttpLinkPageReader,
  HttpWebhookSender,
  mailServerFromEnv,
  officeConverterUrlFromEnv,
  outboundPolicyFromEnv,
  PostgresApiTokenRepository,
  PostgresAttachmentRepository,
  PostgresBackupMonitor,
  PostgresBookmarkRepository,
  PostgresCommentRepository,
  PostgresEventOutbox,
  PostgresFeedRepository,
  PostgresFollowRepository,
  PostgresLikeRepository,
  PostgresLinkCardRepository,
  PostgresLoginAttemptRepository,
  PostgresLoginCodeRepository,
  PostgresNoteRepository,
  PostgresNoteViewRepository,
  PostgresNotificationRepository,
  PostgresOperationRequestRepository,
  PostgresPeerReviewRepository,
  PostgresReviewRepository,
  PostgresSearchIndex,
  PostgresSemanticIndex,
  PostgresSessionRepository,
  PostgresSettingGroupRepository,
  PostgresSiteSettingsRepository,
  PostgresStorageCleanupRepository,
  PostgresSuggestionRepository,
  PostgresUsageEventRepository,
  PostgresUsageStatsRepository,
  PostgresUserRepository,
  PostgresWebhookRepository,
  PostgresWeeklyMailRepository,
  S3ObjectStorage,
  SmtpMailSender,
  s3ConfigFromEnv,
  secretCipherFromEnv,
  semanticSearchFromEnv,
  systemClock,
  TeiConnector,
  uuidV7Ids,
  WorkerContentReader,
  webOriginFromEnv,
} from '@knowledge/adapters';
import {
  cleanUpStorage,
  closeIdleSessions,
  convertPendingOfficeFiles,
  currentMailer,
  deleteUnusedAttachments,
  deliverEvents,
  deliverWebhooks,
  embeddingForIndex,
  embedPendingAttachments,
  embedPendingNotes,
  eventTarget,
  OPERATION_REQUEST_KEPT_MS,
  purgeDeliveredEvents,
  purgePublishedNotifications,
  purgeTrash,
  purgeUsageRecords,
  readLinkPages,
  readPendingContents,
  rollupUsage,
  rollupViews,
  sendNotifications,
  sendWeeklyMails,
  shrinkPendingImages,
} from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { getLogger, setupLogger } from '@knowledge/logger';
import { logUncaught } from '@knowledge/logger/uncaught';
import { setupMetrics } from '@knowledge/metrics';
import { observeBackup } from './backup-metrics.js';
import { createBoss } from './boss.js';
import { logBossErrors } from './boss-errors.js';
import { mailFailureCounter } from './mail-metrics.js';
import { observeOutbox } from './outbox-metrics.js';
import { QUEUES, type QueueName, registerQueues } from './queues.js';
import { STOP_LIMIT_MS } from './register-job.js';
import { repeat } from './repeat.js';

/**
 * ジョブ処理のプロセス。API とは別に動かす。
 * いまあるのは版の区切り、アウトボックスのイベントの配信（受け取る側は検索の索引、意味検索の埋め込みの予約、フィード、いいね、ブックマーク、
 * ノートのミュート、コメント、閲覧の記録と集計、通知、リンクのカードの予約）、Webhook の配信、リンク先のページの読み取り、意味検索の埋め込みの作成、通知のメールと週次のお知らせの送信、添付ファイルの中身の読み取りと Word・PowerPoint の変換、
 * 期限切れのログインの掃除、ゴミ箱のノートの完全削除、使われない添付の削除、閲覧と利用の集計、ストレージに残った使わない実体の削除、配り終えたイベントの削除。
 */

const logger = getLogger(['worker']);

async function main() {
  setupLogger();
  logUncaught(logger);
  // pg-boss もここで決めた送り先に、ジョブごとの時間と失敗を送る
  setupMetrics('knowledge-worker');
  const url = databaseUrlFromEnv(process.env);

  // SIGTERM はコンテナを止める・入れ替えるときに届く。コンテナの最初のプロセスは、自分で終わらない限り強制終了されるまで動き続けるので、
  // 動いているジョブのいまの 1 件を終えてから（埋め込みは途中でもやめて）自分で終わる。stops は動かし始めたものを止める関数、running は動いているジョブの名前
  const stopping = new AbortController();
  const stops: (() => Promise<unknown>)[] = [];
  const running = new Set<string>();
  process.once('SIGTERM', async () => {
    logger.info('SIGTERM を受けたので、動いているジョブのいまの 1 件を終えてから止まる');
    stopping.abort();
    await Promise.all(stops.map((stop) => stop()));
    if (running.size > 0) {
      logger.warn(
        '{jobs} が終わらないので途中で止めた。残りは、起動し直したあとの定期実行が続ける',
        {
          jobs: [...running],
        },
      );
    }
    logger.info('止まった');
    process.exit(0);
  });

  const { db } = createDb(url);
  const notes = new PostgresNoteRepository(db);
  const outbox = new PostgresEventOutbox(db);
  const search = new PostgresSearchIndex(db);
  const semantic = new PostgresSemanticIndex(db);
  const feed = new PostgresFeedRepository(db);
  const likes = new PostgresLikeRepository(db);
  const bookmarks = new PostgresBookmarkRepository(db);
  const follows = new PostgresFollowRepository(db);
  const comments = new PostgresCommentRepository(db);
  const suggestions = new PostgresSuggestionRepository(db);
  const reviews = new PostgresReviewRepository(db);
  const peerReviews = new PostgresPeerReviewRepository(db);
  const views = new PostgresNoteViewRepository(db);
  const usage = new PostgresUsageEventRepository(db);
  const usageStats = new PostgresUsageStatsRepository(db);
  const sessions = new PostgresSessionRepository(db);
  const loginAttempts = new PostgresLoginAttemptRepository(db);
  const loginCodes = new PostgresLoginCodeRepository(db);
  const tokens = new PostgresApiTokenRepository(db);
  const operationRequests = new PostgresOperationRequestRepository(db);
  const users = new PostgresUserRepository(db);
  const notifications = new PostgresNotificationRepository(db);
  const weeklyMails = new PostgresWeeklyMailRepository(db);
  const attachments = new PostgresAttachmentRepository(db);
  const storage = new S3ObjectStorage(s3ConfigFromEnv(process.env));
  const storageCleanups = new PostgresStorageCleanupRepository(db);
  const contents = contentReaderFromEnv(process.env);
  if (contents instanceof WorkerContentReader) {
    logger.warn(
      'CONTENT_READER_URL がないので、添付ファイルの中身を、DB とストレージの鍵を持つこのプロセスの中で読む。本番では、鍵を渡さない別のコンテナに読ませる（deploy/compose.yaml の reader）',
    );
  }
  const converter = new GotenbergOfficeConverter(officeConverterUrlFromEnv(process.env));
  const cipher = secretCipherFromEnv(process.env);
  const webhooks = new PostgresWebhookRepository(db, cipher);
  const webhookSender = new HttpWebhookSender();
  const outbound = outboundPolicyFromEnv(process.env);
  const linkCards = new PostgresLinkCardRepository(db);
  const siteSettings = new PostgresSiteSettingsRepository(db);
  const linkPages = new HttpLinkPageReader({ outbound });
  const settingGroups = new PostgresSettingGroupRepository(db);
  const mailSettings = {
    settingGroups,
    mailServer: {
      env: mailServerFromEnv(process.env),
      sender: new SmtpMailSender(),
      cipher,
    },
  };
  /** メールに書く画面の URL の起点 */
  const webOrigin = webOriginFromEnv(process.env);
  const embeddingSettings = {
    settingGroups,
    outbound,
    embeddingServer: {
      env: semanticSearchFromEnv(process.env),
      connector: new TeiConnector(schema.EMBEDDING_DIMENSIONS),
    },
  };

  /** アウトボックスのイベントを、受け取る側へ配る */
  const deliver = async () => {
    const { delivered, failed } = await deliverEvents({
      outbox,
      notes,
      attachments,
      search,
      semantic,
      feed,
      likes,
      bookmarks,
      follows,
      comments,
      suggestions,
      reviews,
      peerReviews,
      views,
      notifications,
      linkCards,
      webOrigin,
      users,
      ids: uuidV7Ids,
      clock: systemClock,
      stopping: stopping.signal,
    });
    if (delivered > 0) logger.info('{delivered} 件のイベントを配った', { delivered });
    for (const { id, event, attempts, reason, nextAttemptAt } of failed) {
      const target = eventTarget(event);
      const properties = { id, type: event.type, target, attempts, reason };
      if (nextAttemptAt === null) {
        logger.error(
          'イベント {id}（{type}）を {attempts} 回配れなかったので隔離した。原因を直して /admin/deliveries で再実行する',
          properties,
        );
      } else {
        logger.warn('イベント {id}（{type}）を配れなかった。{nextAttemptAt} に配り直す', {
          ...properties,
          nextAttemptAt,
        });
      }
    }
  };

  /** 登録された別のシステムへ、ノートに変更があったことを知らせる */
  const notifyWebhooks = async () => {
    const sending = await deliverWebhooks({
      notes,
      webhooks,
      sender: webhookSender,
      outbound,
      clock: systemClock,
    });
    return sending.map(async (sent) => {
      const failure = await sent;
      if (failure === null) {
        logger.info('Webhook へ知らせた');
      } else {
        logger.warn(
          'Webhook {id}（{origin}）へ知らせられなかった（{reason}）。{nextAttemptAt} に送り直す',
          { ...failure },
        );
      }
    });
  };

  /** 公開したノートとコメントに書かれた外のサイトのページを読み、リンクのカードを作る */
  const readPages = async () => {
    const { read, failed } = await readLinkPages({
      linkCards,
      siteSettings,
      reader: linkPages,
      storage,
      storageCleanups,
      ids: uuidV7Ids,
      clock: systemClock,
      stopping: stopping.signal,
    });
    if (read > 0) logger.info('リンク先のページを {read} 件読んだ', { read });
    // 相手のサイトの都合で読めないことは普通にあり、リンクのまま見せるだけなので、警告にはしない
    for (const failure of failed) {
      if (failure.reason === 'SAVE_FAILED') {
        logger.error('リンク先のページ（{origin}）から読んだものを保存できなかった', {
          ...failure,
        });
      } else {
        logger.info('リンク先のページ（{origin}）か画像を読めなかった（{reason}）', { ...failure });
      }
    }
  };

  const countMailFailures = mailFailureCounter();

  /** キューごとのジョブの中身 */
  const handlers: Record<QueueName, () => Promise<void>> = {
    [QUEUES.closeIdleSessions]: async () => {
      const closed = await closeIdleSessions({ notes, ids: uuidV7Ids, clock: systemClock });
      if (closed > 0) logger.info('{closed} 件の編集セッションを版にした', { closed });
    },
    [QUEUES.embedNotes]: async () => {
      const embedding = await embeddingForIndex(embeddingSettings);
      if (embedding === null) return;
      const { embedded, failed, state } = await embedPendingNotes({
        notes,
        semantic,
        ...embedding,
        clock: systemClock,
        stopping: stopping.signal,
      });
      if (embedded > 0) logger.info('{embedded} 件のノートの埋め込みを作った', { embedded });
      for (const { noteId, attempts, reason, nextAttemptAt } of failed) {
        const properties = { noteId, attempts, reason };
        if (nextAttemptAt === null) {
          logger.error(
            'ノート {noteId} の埋め込みに {attempts} 回失敗したので隔離した。原因を直して /admin/deliveries で再実行する',
            properties,
          );
        } else {
          logger.warn('ノート {noteId} の埋め込みに失敗した。{nextAttemptAt} に試し直す', {
            ...properties,
            nextAttemptAt,
          });
        }
      }
      // 何もしなかった回には、同じことを毎分書かない
      if (state === 'tooManyQuarantined' && embedded + failed.length > 0) {
        logger.error(
          '隔離したノートが多いので、意味検索の索引を使い始めない。/admin/deliveries で隔離したノートを確かめる',
        );
      }
    },
    [QUEUES.embedAttachments]: async () => {
      const embedding = await embeddingForIndex(embeddingSettings);
      if (embedding === null) return;
      const { embedded, failed } = await embedPendingAttachments({
        semantic,
        ...embedding,
        clock: systemClock,
        stopping: stopping.signal,
      });
      if (embedded > 0) logger.info('{embedded} 件の添付ファイルの埋め込みを作った', { embedded });
      for (const failure of failed) {
        logger.warn(
          '添付ファイル {attachmentId} の埋め込みに {attempts} 回失敗した。{nextAttemptAt} に試し直す',
          { ...failure },
        );
      }
    },
    [QUEUES.purgeLogins]: async () => {
      const now = systemClock.now();
      const sessionCount = await sessions.deleteExpired(now);
      const codeCount = await loginCodes.deleteExpired(now);
      const attemptCount = await loginAttempts.deleteExpired(now);
      const urlCount = await tokens.deleteExpiredUrlSecrets(now);
      const requestCount = await operationRequests.deleteCreatedBefore(
        new Date(now.getTime() - OPERATION_REQUEST_KEPT_MS),
      );
      const reviewCount = await reviews.deleteExpired(now);
      logger.info(
        '期限切れのログインのセッションを {sessionCount} 件、コードを {codeCount} 件、終わった試行の回数を {attemptCount} 件、一時 URL を {urlCount} 件、トークンからの依頼を {requestCount} 件、結果の届かなかったレビューの依頼を {reviewCount} 件消した',
        { sessionCount, codeCount, attemptCount, urlCount, requestCount, reviewCount },
      );
    },
    [QUEUES.readContents]: async () => {
      const read = await readPendingContents({
        attachments,
        storage,
        contents,
        clock: systemClock,
        stopping: stopping.signal,
      });
      if (read > 0) logger.info('添付ファイルの中身を {read} 件読んだ', { read });
    },
    [QUEUES.convertOffice]: async () => {
      const converted = await convertPendingOfficeFiles({
        attachments,
        storage,
        storageCleanups,
        converter,
        contents,
        ids: uuidV7Ids,
        clock: systemClock,
        stopping: stopping.signal,
      });
      if (converted > 0) {
        logger.info('添付の Word・PowerPoint を {converted} 件変換した', { converted });
      }
    },
    [QUEUES.shrinkImages]: async () => {
      const shrunk = await shrinkPendingImages({
        attachments,
        storage,
        storageCleanups,
        images: contents,
        ids: uuidV7Ids,
        clock: systemClock,
        stopping: stopping.signal,
      });
      if (shrunk > 0) logger.info('添付の写真を {shrunk} 枚調べて小さくした', { shrunk });
    },
    [QUEUES.purgeTrash]: async () => {
      const purged = await purgeTrash({ notes, clock: systemClock });
      logger.info('ゴミ箱のノートを {purged} 件、完全に消した', { purged });
    },
    [QUEUES.deleteUnusedAttachments]: async () => {
      const deleted = await deleteUnusedAttachments({
        attachments,
        notes,
        comments,
        peerReviews,
        settingGroups,
        clock: systemClock,
      });
      if (deleted > 0) logger.info('使われない添付を {deleted} 件消した', { deleted });
    },
    [QUEUES.rollupViews]: async () => {
      await rollupViews({ views, siteSettings, clock: systemClock });
    },
    [QUEUES.rollupUsage]: async () => {
      await rollupUsage({ stats: usageStats, siteSettings, clock: systemClock });
    },
    [QUEUES.purgeUsage]: async () => {
      const { deleted, erasedWords } = await purgeUsageRecords({
        settingGroups,
        usage,
        views,
        stats: usageStats,
        siteSettings,
        clock: systemClock,
      });
      if (deleted + erasedWords > 0) {
        logger.info(
          '保存期間を過ぎた利用の記録を {deleted} 件、検索した言葉を {erasedWords} 件消した',
          { deleted, erasedWords },
        );
      }
    },
    [QUEUES.cleanUpStorage]: async () => {
      const { removed, failed } = await cleanUpStorage({
        storageCleanups,
        attachments,
        users,
        linkCards,
        storage,
        clock: systemClock,
        stopping: stopping.signal,
      });
      if (removed > 0) logger.info('ストレージの使わない実体を {removed} 件消した', { removed });
      for (const { storageKey, error } of failed) {
        logger.warn('ストレージの {storageKey} を消せなかった。次の回にまた試す', {
          storageKey,
          error,
        });
      }
    },
    [QUEUES.purgeEvents]: async () => {
      const purged = await purgeDeliveredEvents({ outbox, clock: systemClock });
      if (purged > 0) logger.info('配り終えたイベントを {purged} 件消した', { purged });
      const old = await purgePublishedNotifications({ notifications, clock: systemClock });
      if (old > 0) logger.info('送り終えた新しいノートの知らせを {old} 件消した', { old });
    },
    [QUEUES.sendNotifications]: async () => {
      // メールのサーバーを設定するまでは送らない。通知は残り、設定してから 24 時間のうちのものは送る
      const mailer = await currentMailer(mailSettings);
      if (mailer === null) return;
      const { sent, dropped, expired, failed } = await sendNotifications({
        notifications,
        notes,
        comments,
        users,
        follows,
        mailer,
        settingGroups: mailSettings.settingGroups,
        clock: systemClock,
        webOrigin,
        stopping: stopping.signal,
      });
      if (sent + dropped > 0) {
        logger.info('通知のメールを {sent} 件送り、{dropped} 件をやめた', { sent, dropped });
      }
      if (expired > 0) {
        logger.warn('{expired} 件の通知のメールを、送れないまま 24 時間たったのであきらめた', {
          expired,
        });
      }
      countMailFailures(failed);
      for (const { id, error } of failed) {
        logger.warn('通知 {id} のメールを送れなかった。次の回に送り直す', { id, error });
      }
    },
    [QUEUES.sendWeeklyMails]: async () => {
      const mailer = await currentMailer(mailSettings);
      if (mailer === null) return;
      const { sent, skipped, failed } = await sendWeeklyMails({
        weeklyMails,
        views,
        notes,
        users,
        mailer,
        settingGroups: mailSettings.settingGroups,
        siteSettings,
        clock: systemClock,
        webOrigin,
        stopping: stopping.signal,
      });
      if (sent + skipped > 0) {
        logger.info('週次のお知らせを {sent} 人に送り、{skipped} 人には送らないことにした', {
          sent,
          skipped,
        });
      }
      countMailFailures(failed);
      for (const { recipientId, error } of failed) {
        logger.warn('{recipientId} への週次のお知らせのメールを送れなかった。次の回に送り直す', {
          recipientId,
          error,
        });
      }
    },
  };

  const boss = createBoss(url);
  logBossErrors(boss);
  // 時間の上限を超えて動き続けるジョブや、たまったキューの知らせ。data には SQL の値が入ることがあるので書かない
  boss.on('warning', ({ message }) => logger.warn('pg-boss の警告: {message}', { message }));
  await boss.start();
  // 上限までに終わらないジョブは pg-boss が失敗にするので、次のジョブを塞がない
  stops.push(() => boss.stop({ timeout: STOP_LIMIT_MS }));

  observeOutbox(outbox);
  observeBackup(new PostgresBackupMonitor(db));
  await registerQueues(boss, handlers, running);

  // アウトボックスのイベントを受け取る側へ配る。検索の索引の作り直しとフィードの項目はこれで行う。
  // 間隔を変えたら、公開から検索とフィードに出るまでの目安（契約の PUBLISH_LAG と、画面の文言の Search.none）も直す
  const stopDelivering = repeat(deliver, {
    waitMs: 1000,
    retryMs: 60_000,
    onError: (error) => logger.error('イベントを配れなかった。1 分後に配り直す', { error }),
  });

  // Webhook の配信。応答を待つ間にイベントの配信を止めないよう、別に繰り返す。送っている途中のものは、止めるときだけ待つ
  const stopNotifying = repeat(notifyWebhooks, {
    waitMs: 1000,
    retryMs: 60_000,
    onError: (error) =>
      logger.error('Webhook を配れないか、結果を記録できなかった。1 分ほどのうちに配り直す', {
        error,
      }),
  });
  // リンク先のページの読み取り。公開してからカードが出るまでを短くするため、1 分ごとの定期実行にはしない
  const stopReading = repeat(readPages, {
    waitMs: 1000,
    retryMs: 60_000,
    onError: (error) =>
      logger.error('リンク先のページの結果を保存できなかった。1 分後に試し直す', { error }),
  });
  stops.push(stopDelivering, stopNotifying, stopReading);

  logger.info('起動した');
}

main().catch((error) => {
  logger.fatal('起動に失敗した', { error });
  process.exit(1);
});
