import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';

type Sender = { id?: string; frameId?: number; tab?: object; origin?: string };
// 利用者の PC で動く、型のないスクリプト。道を変数にして、型検査に中を読ませない
const scripts = {
  extension: '../public/ai-review/extension/sender.js',
  host: '../public/ai-review/review.mjs',
};
const {
  siteOf,
  patternOf,
}: {
  siteOf(sender: Sender, ownId: string): string | null;
  patternOf(origin: string): string;
} = await import(scripts.extension);
const {
  answer,
}: {
  answer(
    message: unknown,
    config: { origins: string[] },
    signal: AbortSignal,
  ): Promise<{ ok: boolean; trouble?: string }>;
} = await import(scripts.host);

/** 頼んだサイトと、そこで使うことを許す形（許せないサイトは null） */
const SITES: Record<string, string | null> = {
  'https://knowledge.example.com': 'https://knowledge.example.com/*',
  'https://knowledge.example.com:8443': 'https://knowledge.example.com/*',
  'http://localhost:3000': 'http://localhost/*',
  'http://127.0.0.1:3000': 'http://127.0.0.1/*',
  'http://[::1]:3000': 'http://[::1]/*',
  // 暗号化しないので、秘密の値と原稿が途中で読める
  'http://knowledge.example.com': null,
  'http://localhost.example.com': null,
  'http://127.0.0.1.example.com': null,
  'chrome-extension://abcdefghijklmnopabcdefghijklmnop': null,
  'file://': null,
  // sandbox の付いた枠やファイルのオリジン
  null: null,
  '': null,
};

oracleProperty({
  id: 'ai-review-sender',
  owns: [
    'public/ai-review/extension/sender.js#siteOf',
    'public/ai-review/extension/sender.js#patternOf',
  ],
  law: {
    statement:
      '拡張が頼みを受けるのは、自分の content script が入った、暗号化したサイト（か手元で動かすもの）のいちばん外のページからだけ。',
    authority: '#503 の設計「画面と拡張の約束」と、親の #207「連携時の権限と送信範囲」',
    limits:
      '利用者がそのサイトを許しているかは background.js がブラウザーに聞く。本物のブラウザーで確かめる。',
  },
  histories: Object.keys(SITES).flatMap((origin) =>
    ['自分', 'ほかの拡張', 'なし'].flatMap((from) =>
      [0, 1, undefined].flatMap((frameId) =>
        [true, false].map((inTab) => ({ origin, from, frameId, inTab })),
      ),
    ),
  ),
  label: ({ origin, from, frameId, inTab }) =>
    [origin || '空', from, `枠 ${frameId}`, inTab ? 'タブ' : 'タブの外'].join('・'),
  model: ({ origin, from, frameId, inTab }) =>
    SITES[origin] && from === '自分' && frameId === 0 && inTab
      ? { 受ける相手: origin, 許しの形: SITES[origin] }
      : { 受ける相手: null },
  driver: ({ origin, from, frameId, inTab }, observe) => {
    const id = { 自分: 'own', ほかの拡張: 'other' }[from];
    try {
      const site = siteOf({ id, frameId, origin, tab: inTab ? {} : undefined }, 'own');
      observe('頼み', {
        受ける相手: site,
        ...(site === null ? {} : { 許しの形: patternOf(site) }),
      });
    } catch (error) {
      observe('頼み', String(error));
    }
  },
  check: (_, trace, expected) => differs('頼み', '受ける相手', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '枠の中からの頼みを受ける',
      history: { enumerated: 'https://knowledge.example.com・自分・枠 1・タブ' },
      law: '受ける相手',
      corrupt: () => [
        {
          checkpoint: '頼み',
          value: {
            受ける相手: 'https://knowledge.example.com',
            許しの形: 'https://knowledge.example.com/*',
          },
        },
      ],
    },
  ],
});

oracleProperty({
  id: 'ai-review-host-origin',
  owns: ['public/ai-review/review.mjs#answer'],
  law: {
    statement:
      '連携プログラムが答えるのは、利用者が ZIP で入れた knowledge のうち、暗号化したもの（か手元で動かすもの）だけ。拡張と版が合わなければ、中身を読まずに版の違いを伝える。',
    authority: '#503 の設計「連携プログラム」と、親の #207「連携時の権限と送信範囲」',
    limits: '頼みは CLI の一覧だけ。レビューのやりとりは ai-review-host.test.ts で確かめる。',
  },
  histories: Object.keys(SITES).flatMap((origin) =>
    ['登録した', 'ポートだけ違う', '登録していない'].flatMap((registered) =>
      [1, 0, 2, undefined].map((protocol) => ({ origin, registered, protocol })),
    ),
  ),
  label: ({ origin, registered, protocol }) =>
    [origin || '空', registered, `版 ${protocol}`].join('・'),
  model: ({ origin, registered, protocol }) => {
    if (protocol !== 1) return { ok: false, trouble: 'host_outdated' };
    return SITES[origin] && registered === '登録した'
      ? { ok: true }
      : { ok: false, trouble: 'origin_refused' };
  },
  driver: async ({ origin, registered, protocol }, observe) => {
    const origins = {
      登録した: ['https://other.example.com', origin],
      ポートだけ違う: [`${origin}1`],
      登録していない: ['https://other.example.com'],
    }[registered] as string[];
    // この PC に入っている CLI によらず、同じ答えにする
    vi.stubEnv('PATH', '');
    try {
      const { ok, trouble } = await answer(
        { protocol, origin, ask: { type: 'agents' } },
        { origins },
        new AbortController().signal,
      );
      observe('答え', trouble ? { ok, trouble } : { ok });
    } catch (error) {
      observe('答え', String(error));
    } finally {
      vi.unstubAllEnvs();
    }
  },
  check: (_, trace, expected) => differs('答え', '答える相手', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '登録していないサイトに答える',
      history: { enumerated: 'https://knowledge.example.com・登録していない・版 1' },
      law: '答える相手',
      corrupt: () => [{ checkpoint: '答え', value: { ok: true } }],
    },
  ],
});
