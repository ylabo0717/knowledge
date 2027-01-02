import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { AWAY_MS, keepMailMark, visitOnLoad, visitOnReturn, withoutMailMark } from './visit';

const ORIGIN = 'https://knowledge.example.com';
const NOW = 1_800_000_000_000;

const pages = [
  { path: '/', mail: false },
  { path: '/?via=mail', mail: true },
  { path: '/?via=chat', mail: false },
  { path: '/notes/1?comment=c-1&via=mail', mail: true },
  { path: '/settings?via=mail#notification-mails', mail: true },
  // ログインが切れていて、ログインの画面へ移された
  { path: `/login?next=${encodeURIComponent('/notes/1?via=mail')}`, mail: true },
  { path: `/login?next=${encodeURIComponent('/notes/1')}`, mail: false },
  { path: '/login?next=http%3A%2F%2F%5B', mail: false },
];
const referrers = [
  { referrer: '', outside: false, inside: false },
  { referrer: `${ORIGIN}/login`, outside: false, inside: true },
  { referrer: 'https://portal.example.com/', outside: true, inside: false },
  // 別のポートは別のサイト
  { referrer: 'https://knowledge.example.com:8443/', outside: true, inside: false },
];
const types = ['navigate', 'prerender', 'reload', 'back_forward'];
const gaps = [
  { lastSeen: null, away: true },
  { lastSeen: NOW, away: false },
  { lastSeen: NOW - AWAY_MS, away: false },
  { lastSeen: NOW - AWAY_MS - 1, away: true },
  // 端末の時計を戻した
  { lastSeen: NOW + AWAY_MS + 1, away: true },
];

const histories = pages.flatMap((page) =>
  referrers.flatMap((from) =>
    types.flatMap((type) => gaps.map((gap) => ({ ...page, ...from, type, ...gap }))),
  ),
);

oracleProperty({
  id: 'visit-source',
  owns: ['lib/visit.ts'],
  law: {
    statement:
      '新しく開いたページは、通知のメールの印があればメール（このサービスの中のリンクから開いたときは除く）、なければほかのサイトから来たときはリンクとして数える。どちらでもなければ、30 分より長く離れていたときだけ、自分で開いたとして数える。読み込み直しと履歴の移動では、前に開いたときの手掛かりを使わない。印だけを URL から外し、ほかの条件と節は残す。ログインのあとに戻る先には、印のあるときだけ印を残す。',
    authority:
      '依頼「通知メールからアクセスされた数と、自らブラウザで開いてみた人の数もわかるようにしたい」',
    limits: 'どこから来たかを伝えないアプリのリンクは、自分で開いたものと区別できない。',
  },
  histories,
  label: (h) => `${h.path} ← ${h.referrer || '（なし）'} ${h.type} ${h.lastSeen}`,
  model: ({ mail, outside, inside, type, away, path }) => {
    const fresh = type === 'navigate' || type === 'prerender';
    const onReturn = away ? 'direct' : null;
    return {
      load:
        fresh && mail && (!inside || path.startsWith('/login'))
          ? 'mail'
          : fresh && outside
            ? 'link'
            : onReturn,
      onReturn,
      clean:
        mail && !path.startsWith('/login')
          ? path.replace('?via=mail', '').replace('&via=mail', '')
          : null,
      kept: path.split('#')[0],
    };
  },
  driver: ({ path, referrer, type, lastSeen }, observe) => {
    let result: unknown;
    try {
      const url = new URL(path, ORIGIN);
      result = {
        load: visitOnLoad({ url, referrer, type, lastSeen, now: NOW }),
        onReturn: visitOnReturn(lastSeen, NOW),
        clean: withoutMailMark(url),
        // 印を外した戻り先に付け直すと、元の戻り先になる
        kept: keepMailMark(
          (withoutMailMark(url) ?? path).split('#')[0] ?? '',
          url.searchParams.get('via') ?? undefined,
        ),
      };
    } catch (error) {
      result = { error: String(error) };
    }
    observe('きっかけ', result);
  },
  check: (_, trace, expected) => differs('きっかけ', 'source', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'メールを自分で開いたものに数える',
      history: { enumerated: gaps.length * types.length * referrers.length },
      law: 'source',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), load: 'direct' },
        })),
    },
  ],
});
