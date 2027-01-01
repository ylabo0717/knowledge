// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { showPopoversInJsdom } from '../../../lib/testing/shown-popovers';

const { create, refresh } = vi.hoisted(() => ({ create: vi.fn(), refresh: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { readerSuggestions: { create } } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { QuoteButton, QuoteScope } from './quote-comment';

showPopoversInJsdom();

const EXACT = '直したい文です。';
/** 欄に入れる文と、送る文。送れない文なら null */
const TYPED = {
  直した文: { text: '直した文です。', sent: '直した文です。' },
  前後に空白: { text: ' 直した文です。 ', sent: '直した文です。' },
  改行を貼り付け: { text: '直した\n  文です。', sent: '直した 文です。' },
  '1000 文字': { text: 'あ'.repeat(1000), sent: 'あ'.repeat(1000) },
  同じ文: { text: EXACT, sent: null },
  前後の空白だけ違う: { text: ` ${EXACT}`, sent: null },
  空白だけ: { text: '  ', sent: null },
  '1001 文字': { text: 'あ'.repeat(1001), sent: null },
} as const;
type Typed = keyof typeof TYPED;

const UNSETTLED =
  '修正提案が送られたかどうかを確認できませんでした。通信状況を確認して、もう一度試してください。';
const ALREADY =
  '同じ修正をすでに提案しています。タイトルの下の「送った修正提案」（スマートフォンでは「その他の操作」の中）で確認できます。';
/** 送ったあとの応答と、出すわけ。null なら送れた */
const ANSWERS = {
  届く: null,
  違う内容が返る: UNSETTLED,
  前に見送られた案が返る: ALREADY,
  前に送った理由の違う案が返る: ALREADY,
  分からない: UNSETTLED,
  サーバーの失敗: UNSETTLED,
  REVISION_CHANGED:
    'ノートが更新されたため、送っていません。最新の本文を確認して、もう一度送ってください。',
  ORIGINAL_NOT_PLAIN:
    '選んだ文には修正を提案できませんでした。本文が更新されたか、装飾などの記号が含まれています。選び直すか、コメントで伝えてください。',
  COMMENTS_CLOSED: 'このノートではコメントと修正提案を受け付けていません。',
  UNAUTHORIZED:
    'ログインの有効期限が切れました。別のタブでログインし直してから、もう一度試してください。 ログインの画面を開く',
  OTHER_USER:
    'ログイン中のユーザーが変わったため、送信できませんでした。別のタブで、元のユーザーでログインし直してください',
} as const;
type Answer = keyof typeof ANSWERS;
const STATUS: Partial<Record<Answer, number>> = {
  サーバーの失敗: 500,
  REVISION_CHANGED: 409,
  ORIGINAL_NOT_PLAIN: 422,
  COMMENTS_CLOSED: 403,
  UNAUTHORIZED: 401,
  OTHER_USER: 409,
};

interface Given {
  typed: Typed;
  reason: '' | ' 誤字です ';
  /** 送った順の応答。送れたら終わり */
  answers: readonly Answer[];
  /** 送る前に、1 度閉じて選び直す */
  reopened: boolean;
  /** 初めの応答のあと本文を読み直すと、コメントと修正提案を受け付けなくなっている */
  stops: boolean;
}
const answers = Object.keys(ANSWERS) as Answer[];
const HISTORIES: Given[] = [
  ...(Object.keys(TYPED) as Typed[]).flatMap((typed) =>
    [false, true].map(
      (reopened): Given => ({ typed, reopened, stops: false, reason: ' 誤字です ', answers: [] }),
    ),
  ),
  ...(['直した文', '前後に空白', '改行を貼り付け', '1000 文字'] as const).map(
    (typed): Given => ({ typed, reopened: false, stops: false, reason: '', answers: ['届く'] }),
  ),
  ...answers.flatMap((first) =>
    (first === '届く' ? [[first]] : [[first], ...answers.map((next) => [first, next])]).map(
      (sent): Given => ({
        typed: '直した文',
        reopened: false,
        stops: false,
        reason: ' 誤字です ',
        answers: sent,
      }),
    ),
  ),
  ...answers.map(
    (next): Given => ({
      typed: '直した文',
      reopened: false,
      stops: true,
      reason: ' 誤字です ',
      answers: ['REVISION_CHANGED', next],
    }),
  ),
];

/** 公開し直された版は、読み直したときに届く */
const revisionAfter = (sent: readonly Answer[]) =>
  3 + sent.filter((answer) => answer === 'REVISION_CHANGED').length;

function model({ typed, reason, answers: sent, reopened, stops }: Given) {
  const { text, sent: replacement } = TYPED[typed];
  const shown = text.replace(/\s*\n\s*/g, ' ');
  const done = sent.at(-1) === '届く';
  return {
    初めの欄: EXACT,
    選び直した欄: reopened ? [shown, reason] : null,
    送れる: replacement !== null,
    長すぎる知らせ: typed === '1001 文字' ? '修正後は 1,000 文字までです' : null,
    送った: sent.map((_, index) => ({
      id: 'n-1',
      exact: EXACT,
      prefix: '前の文。',
      suffix: `\n次の段落。\n別。${EXACT}`,
      revision: revisionAfter(sent.slice(0, index)),
      replacement,
      reason: reason.trim() || null,
      // 別のタブでほかの人がログインしていたら、その人の名前で届かない
      writer: 'u-1',
    })),
    // 送っている間は、もう一度押しても送らず、閉じない。書き足すと届かないまま消えるので、書かせない
    送っている間: sent.map(() => ({
      送った数: 1,
      開いている: true,
      送れる: false,
      書ける欄: 0,
    })),
    結果: sent.map((answer) => ({
      わけ: ANSWERS[answer],
      送れた: answer === '届く',
      欄: answer === '届く' ? null : [shown, reason],
      書ける欄: answer === '届く' ? 0 : 2,
    })),
    読み直した: sent.filter((answer) => answer === '届く' || answer === 'REVISION_CHANGED').length,
    閉じたあと: '選んだ段落',
    // 送れたら書きかけは残さず、送れなければ残す
    次に選んだ欄: stops ? null : done ? [EXACT, ''] : [shown, reason],
    別の所の同じ文の欄: stops ? null : [EXACT, ''],
  };
}

async function run({ typed, reason, answers: sent, reopened, stops }: Given) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const FRAME = 16;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  const settle = async (change: () => void) => {
    await act(async () => change());
    await act(async () => void vi.advanceTimersByTime(FRAME));
  };
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  let revision = 3;
  let accepts = true;
  const render = () =>
    root.render(
      <WithMessages>
        <main>
          <QuoteScope>
            <div
              className="note-body"
              data-heading-links
              // biome-ignore lint/security/noDangerouslySetInnerHtml: テストの本文
              dangerouslySetInnerHTML={{
                __html: `<p>前の文。${EXACT}</p>\n<p>次の段落。</p>\n<p>別。${EXACT}</p>`,
              }}
            />
            <QuoteButton
              revision={revision}
              acceptsComments={accepts}
              suggestsTo={accepts ? { noteId: 'n-1', writer: 'u-1' } : null}
            />
          </QuoteScope>
        </main>
      </WithMessages>,
    );
  let answer = (_: Answer) => {};
  const payloads: unknown[] = [];
  create.mockReset().mockImplementation(
    ({ ...payload }, { context }: { context: { writer: string } }) =>
      new Promise((resolve, reject) => {
        payloads.push({ ...payload, writer: context.writer });
        answer = (kind) => {
          const { exact: original, replacement, reason } = payload;
          const saved = { id: 's-1', status: 'open', original, replacement, reason };
          const status = STATUS[kind];
          if (kind === '届く') resolve(saved);
          else if (kind === '違う内容が返る') resolve({ ...saved, replacement: '別の文' });
          else if (kind === '前に見送られた案が返る') resolve({ ...saved, status: 'declined' });
          else if (kind === '前に送った理由の違う案が返る')
            resolve({ ...saved, reason: '前の理由' });
          else if (status === undefined) reject(new TypeError('Failed to fetch'));
          else {
            const code = kind === 'サーバーの失敗' ? 'INTERNAL_SERVER_ERROR' : kind;
            reject(new ORPCError(code, { status, defined: status !== 500 }));
          }
        };
      }),
  );
  refresh.mockReset().mockImplementation(() => {
    if (sent[payloads.length - 1] === 'REVISION_CHANGED') {
      revision++;
      accepts = !stops;
    }
    render();
  });
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find(({ textContent }) => textContent === name);
  const press = (name: string) => settle(() => button(name)?.click());
  const fields = () => {
    const values = [...(dialog()?.querySelectorAll('textarea') ?? [])].map(({ value }) => value);
    return values.length === 0 ? null : values;
  };
  const type = (index: number, text: string) =>
    settle(() => {
      const field = dialog()?.querySelectorAll('textarea')[index] as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        field,
        text,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const choose = async (paragraph = 0) => {
    await settle(() => {
      const text = host.querySelectorAll('.note-body p')[paragraph]?.firstChild as Text;
      document
        .getSelection()
        ?.setBaseAndExtent(text, text.length - EXACT.length, text, text.length);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await press('修正を提案');
  };
  const sendable = () => {
    const send = button('修正提案を送る') ?? button('送信中…');
    return send !== undefined && send.getAttribute('aria-disabled') !== 'true';
  };
  const writable = () => dialog()?.querySelectorAll('textarea:not([readonly])').length;
  const alert = () => dialog()?.querySelector('[role=alert]')?.textContent ?? null;
  try {
    await settle(render);
    await choose();
    const first = fields()?.[0];
    await type(0, TYPED[typed].text);
    await type(1, reason);
    let again: string[] | null = null;
    if (reopened) {
      await press('閉じる');
      await choose();
      again = fields();
    }
    const ready = sendable();
    const long = alert();
    if (!ready) await press('修正提案を送る');
    const waiting: unknown[] = [];
    const results: unknown[] = [];
    for (const [index, kind] of sent.entries()) {
      await press('修正提案を送る');
      await press('送信中…');
      await press('閉じる');
      waiting.push({
        送った数: payloads.length - index,
        開いている: dialog() !== null,
        送れる: sendable(),
        書ける欄: writable(),
      });
      await settle(() => answer(kind));
      results.push({
        わけ: alert(),
        送れた:
          dialog()
            ?.querySelector('[role=status]')
            ?.textContent?.startsWith('修正提案を送りました') ?? false,
        欄: fields(),
        書ける欄: writable(),
      });
    }
    await press('閉じる');
    const paragraph = host.querySelector('.note-body p');
    const closed =
      dialog() === null && document.activeElement === paragraph ? '選んだ段落' : 'ほかの所';
    await choose();
    const next = fields();
    await press('閉じる');
    await choose(2);
    return {
      初めの欄: first,
      選び直した欄: again,
      送れる: ready,
      長すぎる知らせ: long,
      送った: payloads,
      送っている間: waiting,
      結果: results,
      読み直した: refresh.mock.calls.length,
      閉じたあと: closed,
      次に選んだ欄: next,
      別の所の同じ文の欄: fields(),
    };
  } finally {
    await settle(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
}

type Result = Awaited<ReturnType<typeof run>>;
const corrupt =
  (change: (result: Result) => Partial<Result>) =>
  (trace: readonly Observation[]): Observation[] =>
    trace.map((o) => ({ ...o, value: { ...(o.value as Result), ...change(o.value as Result) } }));

oracleProperty({
  id: 'suggest-edit',
  owns: ['app/notes/[id]/suggest-edit.tsx#SuggestEdit'],
  law: {
    statement:
      '選んだ 1 か所の文と、直した文・理由をそのまま 1 回だけ送る。送っている間は書き足せない。返った内容が送ったものと同じときだけ送れたと言い、ほかはわけを出して書いたものを残す。本文が公開し直されていたら読み直し、もう一度押されたときに新しい版へ送る。閉じても、受け付けなくなっても書きかけは残り、別の所の同じ文には入らない。フォーカスは選んだ段落に戻る。',
    authority:
      'knowledge の issue #207（読者は選んだ文の直し方を送り、送っても公開中の版は変わらない）と、CLAUDE.md の書き込みの原則 2',
    limits:
      '応答は 2 回まで。サーバーは写し。選んだ文が読み直した本文にもうないときは、API が断る（reader-suggestions の検査）。',
  },
  histories: HISTORIES,
  label: ({ typed, reason, answers: sent, reopened, stops }) =>
    [
      typed,
      reason ? '理由あり' : '理由なし',
      ...(reopened ? ['選び直す'] : []),
      ...(stops ? ['受け付けなくなる'] : []),
      ...sent,
    ].join('、'),
  model,
  driver: async (given, observe) => {
    let result: unknown;
    try {
      result = await run(given);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('修正提案', result);
  },
  check: (_, trace, expected) =>
    differs('修正提案', '送った内容と結果', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '違う内容が返っても、送れたと見せる',
      history: { enumerated: '直した文、理由あり、違う内容が返る' },
      law: '送った内容と結果',
      corrupt: corrupt(() => ({ 結果: [{ わけ: null, 送れた: true, 欄: null, 書ける欄: 0 }] })),
    },
    {
      name: '閉じると書きかけが消える',
      history: { enumerated: '直した文、理由あり、選び直す' },
      law: '送った内容と結果',
      corrupt: corrupt(() => ({ 選び直した欄: [EXACT, ''] })),
    },
  ],
});
