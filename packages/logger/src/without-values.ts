import type { LogRecord, Sink } from '@logtape/logtape';

/**
 * エラーに付いた項目のうち、ログに残すもの。原因と場所を知るためのもので、利用者の書いた内容は入らない。
 * ここにない項目（SQL の引数の params、行の中身を含む PostgreSQL の detail や where など）は残さない
 */
const SAFE_FIELDS = [
  'code',
  'errno',
  'syscall',
  'address',
  'hostname',
  'port',
  // メール（nodemailer）の失敗。command は RCPT TO などの種類で、宛先は入らない
  'responseCode',
  'command',
  'originalCode',
  'severity',
  // PostgreSQL の失敗の場所。前の 3 つは postgres、後の 3 つは pg（pg-boss が使う）での名前
  'table_name',
  'column_name',
  'constraint_name',
  'table',
  'column',
  'constraint',
  // pg-boss のジョブの名前
  'queue',
] as const;

/** 原因の連なりは輪になることがあるので、数段だけ残す */
const MAX_DEPTH = 5;

type Fields = Record<string, unknown>;

/** エラーか。pg-boss は Error を広げた素のオブジェクトを渡すので、文と stack を持つものもエラーとして扱う */
function isErrorLike(value: unknown): value is Error {
  if (value instanceof Error) return true;
  if (typeof value !== 'object' || value === null) return false;
  const { message, stack } = value as Fields;
  return typeof message === 'string' && typeof stack === 'string';
}

/**
 * 値を含まない文。SQL の失敗は SQL（値は $1 などの印）だけ、PostgreSQL の失敗と、宛先が文に入るメールの失敗は
 * コードだけにする（コードのない、アプリが包んだメールの失敗は、わけの名前 reason）
 */
function safeMessage(error: Error): string {
  const { query, params, severity, code, response, reason } = error as Error & Fields;
  if (typeof query === 'string' && params !== undefined) return `Failed query: ${query}`;
  if (typeof severity === 'string' && typeof code === 'string') return `PostgreSQL ${code}`;
  if (code === 'EENVELOPE' || typeof response === 'string')
    return `SMTP ${code ?? reason ?? 'error'}`;
  return error.message;
}

/** エラーを、値を含まない写しにする。エラーでないものはそのまま返す */
function safeError(value: unknown, depth = 0): unknown {
  if (!isErrorLike(value)) return value;
  const name = value.name ?? 'Error';
  const message = safeMessage(value);
  const nested = (inner: unknown) =>
    depth < MAX_DEPTH && isErrorLike(inner) ? safeError(inner, depth + 1) : undefined;
  const cause = nested(value.cause);
  const copy = (
    value instanceof AggregateError
      ? new AggregateError(value.errors.map(nested), message)
      : new Error(message)
  ) as Error & Fields;
  copy.name = name;
  if (cause !== undefined) copy.cause = cause;
  // stack は元の文で始まるので、文を除いて呼び出しの場所だけを写す
  const messageAt = value.stack?.indexOf(value.message) ?? -1;
  copy.stack =
    `${name}: ${message}` +
    (messageAt < 0 ? '' : value.stack?.slice(messageAt + value.message.length));
  const fields = value as Error & Fields;
  for (const field of SAFE_FIELDS) {
    if (fields[field] !== undefined) copy[field] = fields[field];
  }
  return copy;
}

/**
 * エラーに入った利用者の値（ノートの本文、検索語など）を落としてから書き出す。
 * DB の失敗の文には SQL の引数が入るので、書く側の注意に任せず、すべてのログが通る出口で落とす
 */
export function withoutValues(sink: Sink): Sink {
  return (record: LogRecord) =>
    sink({
      ...record,
      message: record.message.map((part) => safeError(part)),
      properties: Object.fromEntries(
        Object.entries(record.properties).map(([key, value]) => [key, safeError(value)]),
      ),
    });
}
