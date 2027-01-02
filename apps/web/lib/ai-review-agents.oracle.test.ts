import { reviewAgent, reviewResult } from '@knowledge/contract';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { expect, it } from 'vitest';
import type { z } from 'zod';

type Output = { code: number; stdout: string; stderr: string };
type Agent = z.infer<typeof reviewAgent>;
// 利用者の PC で動く、型のないスクリプト。道を変数にして、型検査に中を読ませない
const script = '../public/ai-review/agents.mjs';
const { AGENTS }: { AGENTS: Record<Agent, { read(output: Output): unknown }> } = await import(
  script
);

it('Claude Code で途中の出力も出す設定にしていても、答えを読む', () => {
  const stdout = JSON.stringify([
    { type: 'system', subtype: 'init' },
    { type: 'result', is_error: false, structured_output: { items: [item] } },
  ]);
  expect(AGENTS.claude_code.read({ code: 0, stdout, stderr: '' })).toEqual(found(item));
});

// 配ったものは契約を読み込めないので、写しがずれたらここで落とす
it('頼める AI は、契約にあるものと同じ', () => {
  expect(Object.keys(AGENTS)).toEqual(reviewAgent.options);
});

/** API が受け取る結果か。どの文字列も、保存できない文字があれば断る（apps/api の storableInput） */
const accepted = (sent: unknown) =>
  reviewResult.safeParse(sent).success && !/\\u0000|\\ud[89a-f]/.test(JSON.stringify(sent));

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

/** それぞれの CLI が、モデルの答えを書く形（claude 2.1.358・codex 0.180.0・copilot 1.0.129 が書いたものから、関わる欄だけを残した） */
const WRITTEN: Record<Agent, (answer: unknown, before?: string, after?: string) => string> = {
  // 形を確かめた答えを、文とは別の欄に書く
  claude_code: (answer) =>
    line({ type: 'result', is_error: false, result: 'ok', structured_output: answer }),
  codex: (answer, before = '', after = '') =>
    line({ type: 'turn.started' }) +
    // 途中の知らせも、同じ形で書く
    line({ type: 'item.completed', item: { type: 'agent_message', text: '{"items":[]}' } }) +
    line({ type: 'item.completed', item: { type: 'reasoning', text: '考え中' } }) +
    line({
      type: 'item.completed',
      item: { type: 'agent_message', text: before + JSON.stringify(answer) + after },
    }) +
    line({ type: 'turn.completed' }),
  copilot: (answer, before = '', after = '') =>
    `更新があります\n${line({ type: 'session.start', data: {} })}` +
    line({ type: 'assistant.message', data: { content: '{"items":[]}' } }) +
    line({
      type: 'assistant.message',
      data: { content: before + JSON.stringify(answer) + after },
    }) +
    line({ type: 'result', exitCode: 0 }),
};
const WRAPS = {
  そのまま: ['', ''],
  囲み付き: ['見直しました。\n```json\n', '\n```\n以上です。'],
} as const;

const item = {
  original: '誤時を直す',
  replacement: '誤字を直す',
  reason: '変換の誤りです',
  category: 'typo',
  priority: 'high',
  evidence: null,
};
const remark = { ...item, replacement: null };
const invalid = { kind: 'failed', failure: 'invalid_output' };
const found = (...items: unknown[]) => ({ kind: 'reviewed', items });
const RTL = '\u202E';

/** モデルの答えと、knowledge に送るもの */
const ANSWERS: Record<string, { answer: unknown; sent: unknown }> = {
  '1 件': { answer: { items: [item] }, sent: found(item) },
  '0 件': { answer: { items: [] }, sent: found() },
  '30 件': {
    answer: { items: Array.from({ length: 30 }, () => item) },
    sent: found(...Array.from({ length: 30 }, () => item)),
  },
  '31 件目から捨てる': {
    answer: { items: [...Array.from({ length: 30 }, () => item), { ...item, reason: 1 }] },
    sent: found(...Array.from({ length: 30 }, () => item)),
  },
  知らない欄は送らない: { answer: { items: [{ ...item, extra: 1 }], note: '' }, sent: found(item) },
  全体への指摘: {
    answer: { items: [{ ...item, original: null, replacement: null }] },
    sent: found({ ...remark, original: null }),
  },
  ないことを空の文字で書く: {
    answer: { items: [{ ...item, original: '', replacement: ' \u200B', evidence: '\n' }] },
    sent: found({ ...remark, original: null }),
  },
  直す文のない置き換え: {
    answer: { items: [{ ...item, original: null }] },
    sent: found({ ...remark, original: null }),
  },
  欄の省略: {
    answer: { items: [{ original: '誤時を直す', reason: '変換の誤りです' }] },
    sent: found({ ...remark, category: null, priority: null }),
  },
  同じ文への置き換え: {
    answer: { items: [{ ...item, replacement: item.original }] },
    sent: found(remark),
  },
  '上限ちょうどの 2000 字': {
    answer: { items: [{ ...item, original: '前'.repeat(2000), replacement: '後'.repeat(2000) }] },
    sent: found({ ...item, original: '前'.repeat(2000), replacement: '後'.repeat(2000) }),
  },
  '直す文が 2001 字': {
    answer: { items: [{ ...item, original: '前'.repeat(2001) }] },
    sent: found({ ...remark, original: '前'.repeat(2000) }),
  },
  '入れる文が 2001 字': {
    answer: { items: [{ ...item, replacement: '後'.repeat(2001) }] },
    sent: found(remark),
  },
  向きを変える文字を入れる: {
    answer: { items: [{ ...item, replacement: `誤字${RTL}を直す` }] },
    sent: found(remark),
  },
  理由と根拠の向きを変える文字と前後の空白: {
    answer: { items: [{ ...item, reason: ` ${RTL}理由\n`, evidence: `根拠${RTL} ` }] },
    sent: found({ ...item, reason: '理由', evidence: '根拠' }),
  },
  '理由と根拠が 500 字': {
    answer: { items: [{ ...item, reason: '理'.repeat(500), evidence: '拠'.repeat(500) }] },
    sent: found({ ...item, reason: '理'.repeat(500), evidence: '拠'.repeat(500) }),
  },
  '理由と根拠が 501 字': {
    answer: { items: [{ ...item, reason: '理'.repeat(501), evidence: '拠'.repeat(501) }] },
    sent: found({
      ...item,
      reason: `${'理'.repeat(499)}…`,
      evidence: `${'拠'.repeat(499)}…`,
    }),
  },
  切る所に絵文字がある理由: {
    answer: { items: [{ ...item, reason: `${'理'.repeat(498)}😀😀` }] },
    sent: found({ ...item, reason: `${'理'.repeat(498)}…` }),
  },
  知らない種類と優先度: {
    answer: { items: [{ ...item, category: 'toString', priority: '高' }] },
    sent: found({ ...item, category: null, priority: null }),
  },
  中かっこを含む文: {
    answer: { items: [{ ...item, original: '} {"items":[', replacement: '```' }] },
    sent: found({ ...item, original: '} {"items":[', replacement: '```' }),
  },
  // 原稿を渡すときに「@」と「$」の後ろへ入れる、見えない空白。答えに写っていても、原稿の文と照らし合わせられるように除く
  '「@」と「$」の後ろの見えない空白': {
    answer: {
      items: [
        {
          ...item,
          original: '@\uFEFF山田と$\uFEFFHOME',
          replacement: '@\uFEFF山田、$\uFEFFHOME',
          reason: '@\uFEFFが 2 つ',
          evidence: 'a@\uFEFFexample.com',
        },
      ],
    },
    sent: found({
      ...item,
      original: '@山田と$HOME',
      replacement: '@山田、$HOME',
      reason: '@が 2 つ',
      evidence: 'a@example.com',
    }),
  },
  もとから原稿にある見えない空白: {
    answer: { items: [{ ...item, original: '\uFEFF誤時@\uFEFF\uFEFF' }] },
    sent: found({ ...item, original: '\uFEFF誤時@\uFEFF' }),
  },
  // API が要求ごと断る文字
  '理由と根拠に NUL と途中で切れた絵文字': {
    answer: { items: [{ ...item, reason: '理\0由\uD83D', evidence: '根\uDE00拠' }] },
    sent: found({ ...item, reason: '理由', evidence: '根拠' }),
  },
  入れる文に途中で切れた絵文字: {
    answer: { items: [item, { ...item, replacement: '誤字\uD83D' }] },
    sent: found(item, remark),
  },
  直す文に途中で切れた絵文字: {
    answer: { items: [{ ...item, original: '誤時\uD83D' }] },
    sent: found({ ...remark, original: '誤時' }),
  },
  // ここから、全体を読めなかったことにするもの
  '1 件だけ理由がない': { answer: { items: [item, { ...item, reason: null }] }, sent: invalid },
  理由が見えない文字だけ: { answer: { items: [{ ...item, reason: `${RTL} ` }] }, sent: invalid },
  直す文が数: { answer: { items: [{ ...item, original: 1 }] }, sent: invalid },
  入れる文が配列: { answer: { items: [{ ...item, replacement: ['誤字'] }] }, sent: invalid },
  根拠が真偽: { answer: { items: [{ ...item, evidence: true }] }, sent: invalid },
  '1 件が null': { answer: { items: [null] }, sent: invalid },
  一覧がない: { answer: { nope: 1 }, sent: invalid },
  一覧が文: { answer: { items: 'なし' }, sent: invalid },
  答えが文: { answer: '直す所はありません', sent: invalid },
};

oracleProperty({
  id: 'ai-review-answer',
  // 変異検査は、ここに挙げた関数だけを調べる
  owns: [
    'public/ai-review/agents.mjs#read',
    'public/ai-review/agents.mjs#reviewed',
    'public/ai-review/agents.mjs#itemOf',
    'public/ai-review/agents.mjs#isText',
    'public/ai-review/agents.mjs#note',
    'public/ai-review/agents.mjs#cut',
    'public/ai-review/agents.mjs#unguarded',
    'public/ai-review/agents.mjs#eventsIn',
    'public/ai-review/agents.mjs#jsonIn',
    'public/ai-review/agents.mjs#parse',
    'public/ai-review/agents.mjs#AGENTS',
  ],
  law: {
    statement:
      'どの CLI の、どんな答えも、API が受け取る形の結果にする。形の違うものが 1 件でもあれば「指摘なし」や一部だけの結果にせず、読めなかったとする。置き換える文は切り詰めず、置き換えられない案は指摘として残す。',
    authority: '#503 の設計「結果」「連携プログラム」と、packages/contract の suggestionNote',
    limits:
      '終わった CLI の出力だけ。CLI が本当にこの形で書くことは、本物の CLI をモデルの代わりのサーバーにつないで確かめる。',
  },
  histories: (Object.keys(WRITTEN) as Agent[]).flatMap((agent) =>
    Object.keys(WRAPS).flatMap((wrap) =>
      Object.keys(ANSWERS).map((name) => ({ agent, wrap: wrap as keyof typeof WRAPS, name })),
    ),
  ),
  label: ({ agent, wrap, name }) => [agent, wrap, name].join('・'),
  model: ({ name }) => ANSWERS[name]?.sent,
  driver: ({ agent, wrap, name }, observe) => {
    const stdout = WRITTEN[agent](ANSWERS[name]?.answer, ...WRAPS[wrap]);
    try {
      observe('結果', AGENTS[agent].read({ code: 0, stdout, stderr: '' }));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '届ける結果', trace[0]?.value, expected) ??
    differs('結果', 'API が受け取る形', accepted(trace[0]?.value), true) ??
    pass,
  calibrations: [
    {
      name: '読めない答えを「指摘なし」にする',
      history: { enumerated: 'codex・そのまま・一覧がない' },
      law: '届ける結果',
      corrupt: () => [{ checkpoint: '結果', value: found() }],
    },
  ],
});

const claude = (fields: object) => line({ type: 'result', is_error: true, ...fields });
const codex = (message: string) =>
  line({ type: 'error', message: 'Reconnecting... 1/5' }) +
  line({ type: 'turn.failed', error: { message } });
const copilot = (data: object) =>
  line({ type: 'session.error', data }) + line({ type: 'result', exitCode: 1 });

/** 途中の出力も出す設定（verbose）の人の claude は、1 つの結果の代わりに、知らせをすべて並べた配列を書く */
const verbose = (result: string) =>
  JSON.stringify([{ type: 'system', subtype: 'init' }, JSON.parse(result)]);

/** 失敗した CLI の出力。code を書かないものは 1 で終わる */
const FAILURES: Record<
  'signed_out' | 'usage_limit' | 'invalid_output' | 'failed',
  Record<string, Partial<Output> & { agent: Agent }>
> = {
  signed_out: {
    'claude ログインなし': {
      agent: 'claude_code',
      stdout: claude({
        api_error_status: null,
        api_error: 'no_credential',
        result: 'Not logged in · Please run /login',
      }),
    },
    'claude 期限切れ': {
      agent: 'claude_code',
      stdout: claude({
        api_error_status: 401,
        result: 'Failed to authenticate. API Error: 401 OAuth token has expired.',
      }),
    },
    'claude ログインのやり直し': {
      agent: 'claude_code',
      stdout: claude({ api_error_status: 403, result: 'OAuth token revoked · Please run /login' }),
    },
    'claude 途中の出力も出す設定': {
      agent: 'claude_code',
      stdout: verbose(claude({ api_error: 'no_credential', result: '' })),
    },
    'codex ログインなし': {
      agent: 'codex',
      stderr:
        'WARNING: proceeding, even though we could not create PATH aliases\nError: Not logged in. Run `codex login` or set CODEX_API_KEY.\n',
    },
    'codex 期限切れ': {
      agent: 'codex',
      stdout: codex('unexpected status 401 Unauthorized: Incorrect API key provided, url: …'),
    },
    'codex ログインのやり直し': {
      agent: 'codex',
      stdout: codex('Your access token could not be refreshed. Please log out and sign in again.'),
    },
    'copilot ログインなし': {
      agent: 'copilot',
      stdout: line({ type: 'result', exitCode: 1 }),
      stderr: 'Error: No authentication information found.\n\nCopilot can be authenticated with…',
    },
    'copilot 断られたログイン': {
      agent: 'copilot',
      stderr: 'Error: Authentication failed (401): GitHub returned: Bad credentials',
    },
    'copilot 期限切れ': {
      agent: 'copilot',
      stdout: copilot({ errorType: 'authentication', statusCode: 401 }),
    },
    'copilot 種類のない 401': {
      agent: 'copilot',
      stdout: copilot({ errorType: 'query', statusCode: 401 }),
    },
  },
  usage_limit: {
    'claude 利用枠': {
      agent: 'claude_code',
      stdout: claude({
        api_error_status: 429,
        api_error: 'usage_limit_reached',
        result: "You've hit your limit · resets Jan 1, 2030, 12am (UTC)",
      }),
    },
    'claude 残高': {
      agent: 'claude_code',
      stdout: claude({ api_error_status: 400, result: 'Credit balance is too low' }),
    },
    ...Object.fromEntries(
      [
        'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), …',
        'Quota exceeded. Check your plan and billing details.',
        'To use Codex with your ChatGPT plan, upgrade to Plus: …',
        'Your workspace is out of credits. …',
        'You hit your spend cap. …',
        'You have reached your workspace credit limit. …',
      ].map((message) => [`codex ${message}`, { agent: 'codex' as const, stdout: codex(message) }]),
    ),
    'copilot 利用枠': { agent: 'copilot', stdout: copilot({ errorType: 'quota' }) },
    'copilot 回数': { agent: 'copilot', stdout: copilot({ errorType: 'rate_limit' }) },
    'copilot 種類のない 402': {
      agent: 'copilot',
      stdout: copilot({ errorType: 'query', statusCode: 402 }),
    },
    'copilot 種類のない 429': {
      agent: 'copilot',
      stdout: copilot({ errorType: 'query', statusCode: 429 }),
    },
  },
  invalid_output: {
    'claude 形に合う答えを作れない': {
      agent: 'claude_code',
      stdout: claude({ subtype: 'error_max_structured_output_retries' }),
    },
    'claude JSON でない出力': { agent: 'claude_code', code: 0, stdout: 'こんにちは' },
    'codex 答えを書かない': {
      agent: 'codex',
      code: 0,
      stdout: line({ type: 'turn.completed' }),
    },
    'copilot 答えを書かない': {
      agent: 'copilot',
      code: 0,
      stdout: line({ type: 'result', exitCode: 0 }),
    },
  },
  failed: {
    'claude サーバーの失敗': {
      agent: 'claude_code',
      stdout: claude({ api_error_status: 500, result: 'API Error: 500 Internal server error.' }),
    },
    'claude 知らない引数': {
      agent: 'claude_code',
      stderr: "error: unknown option '--safe-mode'",
    },
    'codex 混雑': { agent: 'codex', stdout: codex('stream disconnected before completion') },
    // 0 で終わっても、失敗を書いていれば成功にしない
    'codex 0 で終わる失敗': { agent: 'codex', code: 0, stdout: codex('stream disconnected') },
    'codex 知らない引数': { agent: 'codex', stderr: 'Error: Unknown feature flag: view_image' },
    'codex 古い CLI': {
      agent: 'codex',
      stdout: codex(
        'The model requires a newer version of Codex. Please upgrade to the latest CLI.',
      ),
    },
    'copilot 通信の失敗': {
      agent: 'copilot',
      stderr:
        'Error: Authentication token found but could not be validated against https://api.github.com: network fetch failed',
    },
    'copilot 0 で終わる失敗': {
      agent: 'copilot',
      code: 0,
      stdout: copilot({ errorType: 'query', statusCode: 500 }),
    },
  },
};

oracleProperty({
  id: 'ai-review-failure',
  owns: ['public/ai-review/agents.mjs#read', 'public/ai-review/agents.mjs#AGENTS'],
  law: {
    statement:
      'CLI の失敗を、書き手が次にすることの分かる種類に分ける。見分けられないものは「失敗」にし、ログイン切れや上限と偽らない。失敗を「指摘なし」にしない。',
    authority: '#503 の設計「ReviewFailure」',
    limits:
      'codex の workspace と spend cap、copilot の利用枠の文は、CLI の中にある文から作った。本物のアカウントでは出していない。',
  },
  histories: Object.entries(FAILURES).flatMap(([failure, outputs]) =>
    Object.entries(outputs).map(([name, output]) => ({ failure, name, output })),
  ),
  label: ({ name }) => name,
  model: ({ failure }) => ({ kind: 'failed', failure }),
  driver: ({ output: { agent, ...output } }, observe) => {
    try {
      observe('結果', AGENTS[agent].read({ code: 1, stdout: '', stderr: '', ...output }));
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) => differs('結果', '失敗の種類', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '通信の失敗をログイン切れにする',
      history: { enumerated: 'copilot 通信の失敗' },
      law: '失敗の種類',
      corrupt: () => [{ checkpoint: '結果', value: { kind: 'failed', failure: 'signed_out' } }],
    },
  ],
});
