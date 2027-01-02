import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { keepMailMark, visitOnLoad, withoutMailMark } from './visit';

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
  owns: ['lib/visit.ts'],
  law: {
    statement:
      '新しく開いたページは、通知のメールの印があればメール、ほかのサイトから来たならリンク、どこから来たか分からなければ自分で開いたとする。このサービスの中から開いたなら数えず、ログインの前後だけは自分で開いたとする。中のリンクの URL に付いた印はメールとみなさない。読み込み直しと履歴の移動では、前に開いたときの手掛かりを使わない。印だけを URL から外し、ほかの条件と節は残す。ログインのあとに戻る先には、印のあるときだけ印を残す。',
    authority:
      '依頼「通知メールからアクセスされた数と、自らブラウザで開いてみた人の数もわかるようにしたい」',
    limits:
      'どこから来たかを伝えないアプリのリンクは、自分で開いたものと区別できない。画面が動き出す前にログインの画面へ移った遅い端末では、ほかのサイトのリンクも自分で開いたものになる。',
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
  ],
});
