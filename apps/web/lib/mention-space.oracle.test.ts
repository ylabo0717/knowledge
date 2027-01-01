// @vitest-environment jsdom

import { insertCompletionText, pickedCompletion } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { mentionCompletionSource, singleMentionSpace } from './mention-completion';
import { optionsAt } from './testing/complete';

/** 選んだあとの操作。打つ文字、← キー、本文を変えない画面の更新（添付の進み具合など） */
const STEPS = [' ', '　', 'a', '←', '更新'] as const;
type Step = (typeof STEPS)[number];
const upTo = (length: number): Step[][] =>
  length === 0
    ? [[]]
    : [[], ...upTo(length - 1).flatMap((steps) => STEPS.map((step) => [...steps, step]))];

/** カーソルのあとにある文字 */
const AFTER = ['', 'さん', '、', ' と話す', '　と話す', '\n次の行', '\n 字下げ'];
const MENTION = '@yamada';
const LAW = '空白は 1 つ';
const people = {
  users: {
    list: async () => ({
      users: [{ id: 'u', handle: 'yamada', displayName: '山田', disabled: false, affiliation: '' }],
    }),
  },
};

/** 画面で文字を打ったときと同じく、受け持つものがなければ、そのまま入れる */
function type(view: EditorView, text: string) {
  const { from, to } = view.state.selection.main;
  const insert = () =>
    view.state.update({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      userEvent: 'input.type',
    });
  const taken = view.state
    .facet(EditorView.inputHandler)
    .some((handle) => handle(view, from, to, text, insert));
  if (!taken) view.dispatch(insert());
}

/** 本文。カーソルを「|」で書く */
const shown = (view: EditorView) => {
  const { head } = view.state.selection.main;
  return `${view.state.sliceDoc(0, head)}|${view.state.sliceDoc(head)}`;
};

oracleProperty({
  id: 'mention-space',
  owns: [
    'lib/mention-completion.ts#mentionCompletionSource',
    'lib/mention-completion.ts#singleMentionSpace',
  ],
  law: {
    statement:
      '@ の候補を選ぶと、ユーザー名のあとに空白が 1 つある。選んだ直後に空白を打っても増えず、その空白のあとから続けて書ける。ほかの文字を打つか、カーソルを動かしたあとの空白は、打ったとおりに入る',
    authority:
      'issue #536 の完了条件「直後に空白を打っても、空白は 1 つのまま」「空白を打たずに続けて書いても、メンションとして正しく読まれる」',
    limits: '選んだあとの操作は 3 手まで。変換中の入力はブラウザーに任せる',
  },
  histories: AFTER.flatMap((after) => upTo(3).map((steps) => ({ after, steps }))),
  label: ({ after, steps }) => `[${after.replace('\n', '↵')}]の前で[${steps.join()}]`,
  model: ({ after, steps }) => {
    const spaced = /^[ 　]/.test(after);
    let left = spaced ? MENTION : `${MENTION} `;
    let right = after;
    let justPicked = true;
    const shownAt = [`${left}|${right}`];
    for (const step of steps) {
      if (step === '←') {
        right = left.slice(-1) + right;
        left = left.slice(0, -1);
      } else if (justPicked && step.trim() === '') {
        // 空白は打たずにすむ。まだ空白の前にいるなら、あとへ移る
        if (spaced) {
          left += right.slice(0, 1);
          right = right.slice(1);
        }
      } else if (step !== '更新') left += step;
      if (step !== '更新') justPicked = false;
      shownAt.push(`${left}|${right}`);
    }
    return shownAt;
  },
  driver: async ({ after, steps }, observe) => {
    let view: EditorView | undefined;
    try {
      view = new EditorView({
        state: EditorState.create({
          doc: `@${after}`,
          selection: { anchor: 1 },
          extensions: singleMentionSpace,
        }),
      });
      const result = await optionsAt(mentionCompletionSource(people), view.state);
      const option = result?.options[0];
      if (!result || typeof option?.apply !== 'string') throw new Error('候補が出ない');
      view.dispatch({
        ...insertCompletionText(view.state, option.apply, result.from, 1),
        annotations: pickedCompletion.of(option),
      });
      observe('本文', shown(view));
      for (const step of steps) {
        if (step === '更新') view.dispatch({});
        else if (step === '←')
          view.dispatch({ selection: { anchor: view.state.selection.main.head - 1 } });
        else type(view, step);
        observe('本文', shown(view));
      }
    } catch (error) {
      observe('本文', String(error));
    } finally {
      view?.destroy();
    }
  },
  check: (_, trace, expected) => {
    const seen = trace.map((o) => String(o.value));
    return JSON.stringify(seen) === JSON.stringify(expected)
      ? pass
      : violation('本文', `${seen.join(' → ')}（正しくは ${expected.join(' → ')}）`, LAW);
  },
  calibrations: [
    {
      name: '選んだ直後の空白を、そのまま入れる',
      history: { enumerated: '[]の前で[ ]' },
      law: LAW,
      corrupt: (trace) => trace.map((o, i) => (i === 1 ? { ...o, value: `${MENTION}  |` } : o)),
    },
  ],
});
