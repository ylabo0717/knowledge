import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { browserLocale } from './locale';

/** 選んだ言語の Cookie と、その前後に並ぶほかの Cookie。chosen は選んだ言語 */
const cookies = [
  { cookie: '', chosen: undefined },
  { cookie: 'knowledge-locale=ja', chosen: 'ja' },
  { cookie: 'knowledge-locale=en', chosen: 'en' },
  { cookie: 'a=1; knowledge-locale=en', chosen: 'en' },
  { cookie: 'knowledge-locale=en; a=1', chosen: 'en' },
  { cookie: 'x-knowledge-locale=en', chosen: undefined },
  { cookie: 'x-knowledge-locale=en; knowledge-locale=ja', chosen: 'ja' },
  { cookie: 'a=knowledge-locale=en', chosen: undefined },
  { cookie: 'knowledge-locale=', chosen: undefined },
  { cookie: 'knowledge-locale=fr', chosen: undefined },
] as const;

/** ブラウザーの言語（好きな順）。accepted は、そのうち先にある出せる言語 */
const browsers = [
  { languages: [], accepted: undefined },
  { languages: ['fr-FR', 'fr'], accepted: undefined },
  { languages: ['ja'], accepted: 'ja' },
  { languages: ['en-US', 'en'], accepted: 'en' },
  { languages: ['en-US', 'ja'], accepted: 'en' },
  { languages: ['ja-JP', 'en'], accepted: 'ja' },
  { languages: ['fr', 'EN-gb', 'ja'], accepted: 'en' },
] as const;

const histories = cookies.flatMap((cookie) =>
  browsers.map((browser) => ({ ...cookie, ...browser })),
);

oracleProperty({
  id: 'browser-locale',
  owns: ['lib/locale.ts#browserLocale', 'lib/cookie-value.ts#cookieValue'],
  law: {
    statement:
      'ブラウザーの中で決める画面の言語は、選んだ言語、ブラウザーの言語のうち先にある出せるもの、日本語の順になる。',
    authority: '#432（日本語と英語のどちらの利用者にも読める）',
    limits:
      'Cookie 10 通りとブラウザーの言語 7 通りの組み合わせ。同じ名前の Cookie の重なりは除く。',
  },
  histories,
  label: ({ cookie, languages }) => `${cookie}/${languages.join(',')}`,
  model: ({ chosen, accepted }) => chosen ?? accepted ?? 'ja',
  driver: ({ cookie, languages }, observe) => {
    try {
      observe('表示', browserLocale(cookie, languages));
    } catch (error) {
      observe('表示', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('表示', '画面の言語', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選んだ言語よりブラウザーの言語を先に使う',
      history: { enumerated: 'knowledge-locale=en/ja' },
      law: '画面の言語',
      corrupt: () => [{ checkpoint: '表示', value: 'ja' }],
    },
    {
      name: '英語のブラウザーでも日本語にする',
      history: { enumerated: '/en-US,en' },
      law: '画面の言語',
      corrupt: () => [{ checkpoint: '表示', value: 'ja' }],
    },
  ],
});
