import { mailLocale } from '../domain/locale.js';
import type { MailTemplates } from '../domain/mail-template.js';
import { weeklyMail, weeklyMailPeriod } from '../domain/weekly-mail.js';
import type {
  Clock,
  DayPeriod,
  Mail,
  Mailer,
  NoteRepository,
  NoteViewRepository,
  ReadNote,
  SiteSettingsRepository,
  UserRepository,
  WeeklyMailRepository,
} from '../ports/index.js';
import { siteSettings } from './admin.js';
import { type MailTemplatesDeps, mailTemplates } from './current-mail-templates.js';
import { MAIL_RUN_LIMIT_MS } from './mail-run.js';
import type { Stoppable } from './stoppable.js';

/** 週次のお知らせを送る操作が使う接続口。読まれた数は計測のモジュールの、題はノートのモジュールの公開している口で読む */
export interface SendWeeklyMailsDeps extends MailTemplatesDeps {
  weeklyMails: WeeklyMailRepository;
  views: Pick<NoteViewRepository, 'listReadNotes' | 'periodTotals'>;
  notes: Pick<NoteRepository, 'findSummaries'>;
  users: Pick<UserRepository, 'findById'>;
  siteSettings: SiteSettingsRepository;
  mailer: Mailer;
  clock: Clock;
  /** メールに書く URL の起点（例: https://knowledge.example.co.jp） */
  webOrigin: string;
}

export interface SendWeeklyMailsResult {
  sent: number;
  /** 送らないことにした人。メールを止めている、無効、読まれたノートをゴミ箱に移した */
  skipped: number;
  /** 送れなかった人。次の回に送り直す */
  failed: { recipientId: string; error: unknown }[];
}

/** 1 回に送る人の数 */
const SEND_BATCH = 100;

/** recipientId へのメール。reads はその人の、period に読まれたノート。送らないなら null */
async function composeWeeklyMail(
  deps: SendWeeklyMailsDeps,
  period: DayPeriod,
  recipientId: string,
  reads: ReadNote[],
  templates: MailTemplates,
): Promise<Mail | null> {
  const recipient = await deps.users.findById(recipientId);
  if (recipient === null || recipient.disabled || !recipient.notificationMails.weekly) return null;
  const summaries = await deps.notes.findSummaries(
    reads.map((r) => r.noteId),
    recipientId,
  );
  if (summaries.length === 0) return null;
  const titles = new Map(summaries.map((s) => [s.id, s.title]));
  const notes = reads
    .toSorted((a, b) => b.readers - a.readers || (a.noteId < b.noteId ? 1 : -1))
    .flatMap(({ noteId, readers }) => {
      const title = titles.get(noteId);
      return title === undefined
        ? []
        : [{ title, readers, url: `${deps.webOrigin}/notes/${noteId}` }];
    });
  const content = {
    period,
    readers: (await deps.views.periodTotals([...titles.keys()], period)).readers,
    notes,
    myPageUrl: `${deps.webOrigin}/me`,
    settingsUrl: `${deps.webOrigin}/settings#notification-mails`,
  };
  return { to: recipient.email, ...weeklyMail(content, mailLocale(recipient), templates) };
}

/**
 * 週次のお知らせ（先週、自分のノートが何人に読まれたか）を、先週だれかに読まれたノートの持ち主へ送る。送る時間（weeklyMailPeriod）の間、
 * ジョブ処理が 1 分ごとに呼び、1 回に SEND_BATCH 人、MAIL_RUN_LIMIT_MS まで送る。人ごとに結果を記録するので、何度呼んでも、途中で止まっても、同じ週は 1 人に 1 通になる。
 * 送ってから記録する前に止まったときだけ、同じメールが 2 通届くことがある。送れなかった人は後ろへ回して次の回から送り直す
 */
export async function sendWeeklyMails(
  deps: SendWeeklyMailsDeps & Stoppable,
): Promise<SendWeeklyMailsResult> {
  const result: SendWeeklyMailsResult = { sent: 0, skipped: 0, failed: [] };
  const startedAt = deps.clock.now();
  const period = weeklyMailPeriod(startedAt, (await siteSettings(deps)).timeZone);
  if (period === null) return result;

  const records = await deps.weeklyMails.list(period.from);
  const finished = new Set(records.filter((r) => r.outcome !== 'failed').map((r) => r.recipientId));
  const failedAt = new Map(records.map((r) => [r.recipientId, r.at.getTime()]));
  const readsByOwner = new Map<string, ReadNote[]>();
  for (const read of await deps.views.listReadNotes(period)) {
    readsByOwner.set(read.ownerId, [...(readsByOwner.get(read.ownerId) ?? []), read]);
  }
  const recipients = [...readsByOwner]
    .filter(([id]) => !finished.has(id))
    .toSorted(([a], [b]) => (failedAt.get(a) ?? 0) - (failedAt.get(b) ?? 0) || (a < b ? -1 : 1))
    .slice(0, SEND_BATCH);

  if (recipients.length === 0) return result;
  const templates = await mailTemplates(deps);
  for (const [recipientId, reads] of recipients) {
    const elapsed = deps.clock.now().getTime() - startedAt.getTime();
    if (deps.stopping?.aborted || elapsed >= MAIL_RUN_LIMIT_MS) break;
    const mail = await composeWeeklyMail(deps, period, recipientId, reads, templates);
    if (mail === null) {
      await deps.weeklyMails.record(period.from, recipientId, 'skipped', deps.clock.now());
      result.skipped++;
      continue;
    }
    try {
      await deps.mailer.send(mail);
    } catch (error) {
      await deps.weeklyMails.record(period.from, recipientId, 'failed', deps.clock.now());
      result.failed.push({ recipientId, error });
      continue;
    }
    await deps.weeklyMails.record(period.from, recipientId, 'sent', deps.clock.now());
    result.sent++;
  }
  return result;
}
