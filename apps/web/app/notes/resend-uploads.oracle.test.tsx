// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { EditorView } from 'codemirror';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { bodyState, editorBody } from '../../lib/editor-body';
import { pendingUploads } from '../../lib/pending-images';
import { MarkdownEditor } from './markdown-editor';

const { upload } = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock('../../lib/api', () => ({ browserApi: { attachments: { upload } } }));

const STEPS = [
  '通信が戻る',
  '届かない',
  '断られる',
  '送れた',
  '再試行',
  '取り消す',
  '離れる',
  '書けなくなる',
  '書けるようになる',
] as const;
type Step = (typeof STEPS)[number];
type Photo = '送信中' | '届かず失敗' | '断られて失敗' | '入った' | '取り消した';
interface Shown {
  送った回数: number;
  写真: Photo;
  /** 本文に入った枚数 */
  枚数: number;
  /** 送り直しのために、ファイルを持ち続けているか。済んだ写真まで持つと、書いている間ずっとメモリーに残る */
  ファイルを持つ: boolean;
  自動で再試行すると言う: boolean;
}
const WAITS: readonly Photo[] = ['届かず失敗', '断られて失敗'];

/** 約束どおりの画面。できない操作（失敗していない写真の再試行など）なら null */
function follow(steps: readonly Step[]): Shown[] | null {
  let photo: Photo = '送信中';
  let sent = 1;
  /** いまの送信を始めてから、通信が戻ったか。届かなかったと分かるのが、戻ったあとになることがある */
  let back = false;
  /** 端末が通信の切断に気づいているか。気づいていなければ、戻った知らせも来ないので、自動で再試行すると約束しない */
  let offline = true;
  let promised = false;
  let left = false;
  let locked = false;
  const shown = (): Shown => ({
    送った回数: sent,
    写真: photo,
    枚数: photo === '入った' ? 1 : 0,
    ファイルを持つ: photo !== '入った' && photo !== '取り消した',
    自動で再試行すると言う: photo === '届かず失敗' && promised,
  });
  const send = () => {
    photo = '送信中';
    sent += 1;
    back = false;
  };
  const trace = [shown()];
  for (const step of steps) {
    if (step === '通信が戻る') {
      offline = false;
      if (photo === '届かず失敗' && !locked) send();
      else back = true;
    } else if (step === '書けなくなる' || step === '書けるようになる') {
      if (left || locked === (step === '書けなくなる')) return null;
      locked = !locked;
      if (!locked && photo === '届かず失敗' && back) send();
    } else if (step === '離れる') {
      if (left) return null;
      left = true;
    } else if (step === '再試行') {
      if (left || locked || !WAITS.includes(photo)) return null;
      send();
    } else if (step === '取り消す') {
      if (left || locked || photo === '入った' || photo === '取り消した') return null;
      photo = '取り消した';
    } else {
      if (photo !== '送信中') return null;
      if (step === '送れた') photo = '入った';
      else if (step === '断られる') photo = '断られて失敗';
      else if (back && !locked) send();
      else {
        photo = '届かず失敗';
        promised = offline;
      }
    }
    trace.push(shown());
  }
  return trace;
}

/** 手数が length の順番。途中の場面も 1 手ごとに見るので、短い順番は別に調べない */
const histories = (length: number): Step[][] =>
  length === 0
    ? [[]]
    : histories(length - 1)
        .flatMap((steps) => STEPS.map((step) => [...steps, step]))
        .filter((steps) => follow(steps) !== null);
const LAW = '届かなかった写真だけを送り直す';

oracleProperty({
  id: 'resend-uploads',
  owns: [
    'app/notes/markdown-editor.tsx#MarkdownEditor',
    'lib/reconnect.ts#watchReconnect',
    'lib/reconnect.ts#unreached',
  ],
  law: {
    statement:
      '通信が届かずに失敗した写真は、通信が戻るたびに 1 回だけ送り直し、どの順番でも本文に 1 枚しか入らない。読み取り専用のあいだに通信が戻ったら、書けるようになってから送り直す。自動で再試行すると言うのは、端末が通信の切断に気づいているときだけ。API が断った写真と、取り消した写真は、通信が戻っても送らない。ほかのページへ移ったあとでも同じ',
    authority: 'issue #534 の完了条件',
    limits:
      '写真 1 枚で 5 手まで。離れても本文を残すノートの欄だけで、コメントなどの欄は markdown-editor.test.tsx で確かめる',
  },
  histories: histories(5),
  label: (steps) => steps.join('→'),
  model: (steps) => follow(steps) ?? [],
  driver: async (steps, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let answer: { resolve(value: unknown): void; reject(error: Error): void } | undefined;
    upload.mockReset();
    upload.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answer = { resolve, reject };
        }),
    );
    const body = editorBody();
    let canceled = false;
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const look = () => {
      const state = bodyState(body);
      const count = state?.doc.toString().split('](/files/').length ?? 0;
      const [waiting] = state ? pendingUploads(state) : [];
      observe('写真', {
        送った回数: upload.mock.calls.length,
        写真: canceled
          ? '取り消した'
          : waiting === undefined
            ? '入った'
            : waiting.failure === null
              ? '送信中'
              : waiting.failure.includes('通信')
                ? '届かず失敗'
                : '断られて失敗',
        枚数: count - 1,
        ファイルを持つ: body.waiting.size > 0,
        自動で再試行すると言う: waiting?.failure?.includes('自動で再試行') ?? false,
      });
    };
    const press = (name: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === name)?.click();
    try {
      const show = (readOnly: boolean) =>
        root.render(
          <WithMessages>
            <MarkdownEditor
              writer="u"
              fileMaxMib={50}
              initialDoc="手順"
              body={body}
              mode="source"
              readOnly={readOnly}
              onChange={() => {}}
              onUploadsChange={() => {}}
              ref={null}
            />
          </WithMessages>,
        );
      await act(async () => show(false));
      await act(async () => {
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        const files = [new File(['写真'], '現場.jpg', { type: 'image/jpeg' })];
        Object.assign(paste, { clipboardData: { files, types: ['Files'], getData: () => '' } });
        const editor = host.querySelector<HTMLElement>('.cm-editor');
        (editor && EditorView.findFromDOM(editor))?.contentDOM.dispatchEvent(paste);
      });
      look();
      for (const step of steps) {
        await act(async () => {
          if (step === '通信が戻る') {
            onLine.mockReturnValue(true);
            window.dispatchEvent(new Event('online'));
          } else if (step === '届かない') answer?.reject(new TypeError('Failed to fetch'));
          else if (step === '断られる')
            answer?.reject(new ORPCError('PAYLOAD_TOO_LARGE', { status: 413 }));
          else if (step === '送れた')
            answer?.resolve({
              filename: '現場.jpg',
              url: '/files/01/a.jpg',
              contentType: 'image/jpeg',
            });
          else if (step === '離れる') root.unmount();
          else if (step === '書けなくなる') show(true);
          else if (step === '書けるようになる') show(false);
          else if (step === '再試行') press('再試行');
          else {
            press('添付を取り消す');
            canceled = true;
          }
        });
        look();
      }
    } catch (error) {
      observe('写真', String(error));
    } finally {
      await act(async () => root.unmount());
      // 次の場面へ、通信が戻るのを待つ見張りを残さない
      for (const { reconnect } of body.waiting.values()) reconnect?.stop();
      host.remove();
      onLine.mockRestore();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs(
      '写真',
      LAW,
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '通信が戻っても送り直さない',
      history: { enumerated: '届かない→通信が戻る→送れた→通信が戻る→離れる' },
      law: LAW,
      corrupt: (trace) => trace.map((o, i) => (i === 2 ? { ...o, value: trace[1]?.value } : o)),
    },
  ],
});
