import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { isAway, isDue, keepMailMark, replacesHeld, visitOnLoad, withoutMailMark } from './visit';

const ORIGIN = 'https://knowledge.example.com';

const pages = [
  { path: '/', mark: null },
  { path: '/?via=mail', mark: 'url' },
  { path: '/?via=chat', mark: null },
  { path: '/notes/1?comment=c-1&via=mail', mark: 'url' },
  { path: '/settings?via=mail#notification-mails', mark: 'url' },
  // ログインが切れていて、ログインの画面へ移された
  { path: `/login?next=${encodeURIComponent('/notes/1?via=mail')}`, mark: 'next' },
  { path: `/login?next=${encodeURIComponent('/notes/1')}`, mark: null },
  { path: '/login?next=http%3A%2F%2F%5B', mark: null },
  { path: '/login/link', mark: null },
];
const referrers = [
  { referrer: '', from: 'なし' },
  { referrer: `${ORIGIN}/`, from: '中' },
  { referrer: `${ORIGIN}/login?next=%2F`, from: 'ログイン' },
  { referrer: 'https://portal.example.com/', from: '外' },
  { referrer: 'https://portal.example.com/login', from: '外' },
  // 別のポートは別のサイト
  { referrer: 'https://knowledge.example.com:8443/', from: '外' },
];
const types = ['navigate', 'prerender', 'reload', 'back_forward'];

oracleProperty({
  id: 'visit-source',
  owns: ['lib/visit.ts#visitOnLoad', 'lib/visit.ts#withoutMailMark', 'lib/visit.ts#keepMailMark'],
  law: {
    statement:
      '新しく開いたページは、通知のメールの印があればメール、ほかのサイトから来たならリンク、どこから来たか分からなければ自分で開いたとする。このサービスの中から開いたなら数えず、ログインの前後だけは自分で開いたとする。中のリンクの URL に付いた印はメールとみなさない。読み込み直しと履歴の移動では、前に開いたときの手掛かりを使わない。印だけを URL から外し、ほかの条件と節は残す。ログインのあとに戻る先には、印のあるときだけ印を残す。',
    authority:
      '依頼「通知メールからアクセスされた数と、自らブラウザで開いてみた人の数もわかるようにしたい」',
    limits:
      'どこから来たかを伝えないアプリのリンクと、HTML のノートの枠の中のリンクは、自分で開いたものと区別できない。画面が動き出す前にログインの画面へ移った遅い端末では、ほかのサイトのリンクも自分で開いたものになる。',
  },
  histories: pages.flatMap((page) =>
    referrers.flatMap((from) => types.map((type) => ({ ...page, ...from, type }))),
  ),
  label: (h) => `${h.path} ← ${h.referrer || '（なし）'} ${h.type}`,
  model: ({ mark, from, type, path }) => {
    const again = type === 'reload' || type === 'back_forward';
    const aroundLogin = from === 'ログイン' || path.startsWith('/login');
    const inside = from === '中' || from === 'ログイン';
    const fresh = {
      メール: 'mail',
      中: aroundLogin ? 'direct' : null,
      外: 'link',
      なし: 'direct',
    };
    const reason = mark === 'next' || (mark === 'url' && !inside) ? 'メール' : inside ? '中' : from;
    return {
      load: again ? 'direct' : fresh[reason as keyof typeof fresh],
      clean: mark === 'url' ? path.replace('?via=mail', '').replace('&via=mail', '') : null,
      kept: path.split('#')[0],
    };
  },
  driver: ({ path, referrer, type }, observe) => {
    let result: unknown;
    try {
      const url = new URL(path, ORIGIN);
      result = {
        load: visitOnLoad({ url, referrer, type }),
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
      history: { enumerated: types.length * referrers.length },
      law: 'source',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), load: 'direct' },
        })),
    },
    {
      name: '印を URL に残す',
      history: { enumerated: types.length * referrers.length },
      law: 'source',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), clean: null },
        })),
    },
    {
      name: 'ログインのあとの戻り先で印を落とす',
      history: { enumerated: types.length * referrers.length },
      law: 'source',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), kept: '/' },
        })),
    },
  ],
});

const causes = ['mail', 'link', 'direct'] as const;
const arrivals = [
  { path: '/login', redirected: true },
  { path: '/login?next=%2Fnotes%2F1', redirected: true },
  { path: '/login?sso=failed', redirected: false },
  { path: '/', redirected: false },
  { path: '/notes/1?comment=c-1', redirected: false },
];
/** 最後に送ってみてから（操作してから）の時間。1 分と 30 分の境目の両側を見る */
const ages = [null, 0, 59_999, 60_000, 1_800_000, 1_800_001];

oracleProperty({
  id: 'visit-held-cause',
  owns: ['lib/visit.ts#replacesHeld', 'lib/visit.ts#isAway', 'lib/visit.ts#isDue'],
  law: {
    statement:
      'まだ送っていないきっかけは、はじめのものを残す。ただし、メールのリンクだと分かったら必ず替え、自分で開いたと残していたものは、ほかのサイトのリンクからログインの画面へ移されたときに替える。SSO のサイトから戻っただけでは替えない。送ってみてから 30 分より長くたったものは、記録済みかもしれないので、いつも替える。送り直すのは、送ってみてから 1 分たってからにする。最後の操作から 30 分より長く離れていれば、もう一度開いたとみなす。',
    authority: 'visit-source と同じ依頼',
    limits:
      'SSO のサイトから戻ったことは、ログインの画面の ?sso= か、ログインの画面でないことで見分ける。',
  },
  histories: causes.flatMap((held) =>
    causes.flatMap((next) =>
      arrivals.flatMap((arrival) => ages.map((age) => ({ held, next, ...arrival, age }))),
    ),
  ),
  label: ({ held, next, path, age }) =>
    `${held} のあとに ${next}（${path}、${age === null ? '送っていない' : `${age} ミリ秒前に送ってみた`}）`,
  model: ({ held, next, redirected, age }) => {
    const long = age !== null && age >= 1_800_001;
    const wins = { direct: 0, link: redirected ? 1 : 0, mail: 2 };
    const better =
      held === 'link' && next === 'link' ? false : wins[next] > (held === 'link' ? 1 : wins[held]);
    return { replaces: long || better, due: age === null || age > 59_999, away: long };
  },
  driver: ({ held: from, next, path, age }, observe) => {
    const now = Date.UTC(2027, 0, 2);
    const held = { from, triedAt: age === null ? null : now - age };
    observe('替えるか', {
      replaces: replacesHeld(held, next, new URL(path, ORIGIN), now),
      due: isDue(held, now),
      away: isAway(now - (age ?? 0), now),
    });
  },
  check: (_, trace, expected) => differs('替えるか', 'held', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '替えてはいけないのに替える',
      history: { enumerated: 0 },
      law: 'held',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), replaces: true },
        })),
    },
    {
      name: '一度も送っていないのに待つ',
      history: { enumerated: 0 },
      law: 'held',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), due: false },
        })),
    },
    {
      name: '30 分より長く離れても、開いたとみなさない',
      history: { enumerated: ages.length - 1 },
      law: 'held',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), away: false },
        })),
    },
    {
      name: '30 分より前に送ってみたものを替えない',
      history: { enumerated: ages.length - 1 },
      law: 'held',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), replaces: false },
        })),
    },
  ],
});
