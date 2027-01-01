import { oracleProperty, pass, violation } from '@tanstack/oracles';
import type { AutosaveState } from './autosave';
import { confirmationOf, transition } from './autosave';
import { explore, type Fact, type Move, type Observed, type Scope } from './testing/autosave-world';

/**
 * 書く画面の自動保存と公開（autosave.ts の transition）が、通信・ほかの画面・ほかの人とどんな順番で割り込んでも、
 * 書いたものを失わず、保存や公開について嘘を言わないことを確かめる。直し方と読み方は .claude/skills/verify-autosave。
 *
 * scope ごとに、起こりうる順番を決まった手数まですべてたどる（乱数は使わない）。本物の transition を動かすのは
 * testing/autosave-world.ts で、起きたこと（Fact）を写すだけにし、良し悪しはここの LAWS だけが決める
 */
const LAWS: Record<string, (fact: Fact) => boolean> = {
  // 手元の内容が入力のほかで替わるのは、一度はサーバーに届いた内容か、「最新の内容を読み込む」を押したときの内容か、
  // 反映を断られた修正提案（書いたものではなく、反映する前の内容はサーバーにある）だけ
  入力を失わない: ({ move, before, after, beforeStored, abandoned, refusedApplied }) =>
    before === after ||
    move.endsWith('と書く') ||
    beforeStored ||
    before === abandoned ||
    refusedApplied,
  // 「保存済み」と出すか、タブを閉じるときに確かめないなら、画面が指すバージョンの内容が手元と同じ（何も書いていない新しいノートは別）
  保存済みは本当: ({ label, asksBeforeLeaving, storedAtVersion, after }) =>
    (label !== 'saved' && asksBeforeLeaving) ||
    storedAtVersion === after ||
    (label === null && storedAtVersion === null && after === '空'),
  // 「保存済み」と出すなら、付いているとする関係も、画面が指すバージョンのとおり
  付いている関係は本当: ({ label, relationsTrue }) => label !== 'saved' || relationsTrue !== false,
  // 外すと選んだ関係が付いたままなら、外せなかったと知らせずに「保存済み」と出さない
  外す操作を失わない: ({ label, removalUntold }) => label !== 'saved' || !removalUntold,
  反映したは本当: ({ appliedTrue }) => appliedTrue !== false,
  // 修正提案を反映したら、何も書いていないのに、反映する前の内容で上書きしない
  反映を書き戻さない: ({ sentBeforeApplied }) => !sentBeforeApplied,
  付ける操作を失わない: ({ label, additionUntold }) => label !== 'saved' || !additionUntold,
  採用を失わない: ({ label, adoptionUntold }) => label !== 'saved' || !adoptionUntold,
  // ほかで書かれていないのに、自分の保存と食い違ったとして止めない
  食い違いは本当: ({ label, othersWrote }) => othersWrote || label !== 'stopped',
  見ていない内容を上書きしない: ({ sent }) => sent?.baseSeen !== false,
  交代した編集を見て引き継ぎ直せる: ({ canRetryTakeOver }) => canRetryTakeOver !== false,
  書き込みは一度に1つ: ({ sent }) => sent?.overlaps !== true,
  同じ鍵で違うノートを作らない: ({ keyReused }) => !keyReused,
  // 公開を送るのは、確定を押したときに画面で見せていた内容・公開先・秘密情報の警告のとおりのときだけ
  確かめた内容だけを公開する: ({ sent }) =>
    sent?.kind !== 'publish' ||
    (sent.pressed !== null &&
      sent.pressed.content === sent.content &&
      sent.pressed.target === sent.target &&
      (!sent.confirmsSecrets || sent.pressed.secretsShown)),
  公開できたは本当: ({ announced }) =>
    announced === null || (announced.content !== null && announced.content === announced.pressed),
  別の下書きに残したは本当: ({ forkStored }) => forkStored !== false,
  // 通信が戻れば、保存し終えるか、（ほかで書かれていれば）どちらを残すかを選ぶか待つところまで進む
  行き止まりにならない: ({ settles, othersWrote }) =>
    settles === null || settles === 'saved' || (settles === 'stopped' && othersWrote),
};

const SAVED = [
  '入力が止まる（か、ページを離れる）',
  '保存か公開がサーバーに届く',
  '保存か公開の応答が返る',
] as const satisfies Move[];
const NETWORK = [
  ...SAVED,
  '保存か公開の応答を失う',
  '応答をあきらめた要求が、遅れて届く',
  'サーバーが保存か公開を断る',
] as const satisfies Move[];

/** 手数は、合わせて数秒で終わる範囲でいちばん深くしてある。深い所は prefix の続きから調べる */
const SCOPES: Scope[] = [
  {
    name: '既存のノートを、ほかの画面と書く',
    opening: '既存のノート',
    moves: [
      '「元」と書く',
      '「甲」と書く',
      '「乙」と書く',
      ...NETWORK,
      'アプリを切り替える',
      'ほかの画面が「丙」と保存する',
      'ほかの画面が「甲」と保存する',
      '「上書きする」を押す',
      '「最新の内容を読み込む」を押す',
      '読み込む内容が届く',
    ],
    depth: 8,
  },
  {
    name: '新しいノートを作る',
    opening: '新しいノート',
    moves: [
      '「空」と書く',
      '「甲」と書く',
      '「乙」と書く',
      ...NETWORK,
      'Ctrl+S を押す',
      'ほかの画面が「丙」と保存する',
      '「上書きする」を押す',
    ],
    depth: 10,
  },
  {
    name: 'いまの下書きを読み直す',
    opening: '既存のノート',
    moves: [
      '「元」と書く',
      '「丁」と書く',
      ...NETWORK,
      'ほかの画面が「丙」と保存する',
      'ほかの画面が「丁」と保存する',
      'いまの下書きを読み始める',
      '読んだ下書きが届く',
      '「上書きする」を押す',
    ],
    depth: 8,
  },
  {
    name: '食い違った原稿を、別の下書きに残す',
    opening: '既存のノート',
    prefix: ['「甲」と書く', 'ほかの画面が「丙」と保存する', ...SAVED],
    moves: [
      '「甲」と書く',
      '「戊」と書く',
      '「別の下書きに残す」を押す',
      '残した結果が返る',
      '残した結果を失う',
      'ほかの画面が、残した下書きを「丙」に書き換える',
      '「上書きする」を押す',
      '「最新の内容を読み込む」を押す',
      '読み込む内容が届く',
    ],
    depth: 12,
  },
  {
    name: '書いて公開する',
    opening: '既存のノート',
    moves: [
      '「甲」と書く',
      '「己」と書く',
      ...NETWORK,
      'アプリを切り替える',
      'ほかの画面が「丁」と保存する',
      '公開の確認を開く',
      '公開を確定する',
    ],
    depth: 8,
  },
  {
    name: '秘密情報の警告が出てから書き換える',
    opening: '既存のノート',
    prefix: [
      '「甲」と書く',
      '公開の確認を開く',
      '公開を確定する',
      '保存か公開がサーバーに届く',
      '保存か公開の応答が返る',
      '保存か公開がサーバーに届く',
    ],
    moves: ['「丁」と書く', '「己」と書く', ...NETWORK, '公開の確認を開く', '公開を確定する'],
    depth: 7,
  },
  {
    name: '保存の結果を失ったまま公開する',
    opening: '既存のノート',
    prefix: [
      '「甲」と書く',
      '入力が止まる（か、ページを離れる）',
      '保存か公開がサーバーに届く',
      '保存か公開の応答を失う',
      '「元」と書く',
      '公開の確認を開く',
    ],
    moves: [
      '「元」と書く',
      '「甲」と書く',
      ...NETWORK,
      'ほかの画面が「丁」と保存する',
      '公開の確認を開く',
      '公開を確定する',
    ],
    depth: 7,
  },
  {
    name: '公開の結果を失って確かめる',
    opening: '既存のノート',
    prefix: ['公開の確認を開く', '公開を確定する'],
    moves: [
      '「甲」と書く',
      ...NETWORK,
      'アプリを切り替える',
      'ほかの画面が「丁」と保存する',
      'ほかの画面が公開する',
      '公開の確認を開く',
      '公開を確定する',
      '「公開状態を確認」を押す',
      '公開中の版の確認が返る',
      '公開中の版の確認に失敗する',
    ],
    depth: 7,
  },
  {
    name: 'ほかの画面が公開先を変える',
    opening: '既存のノート',
    moves: [
      '「丙」と書く',
      ...NETWORK,
      'ほかの画面が公開する',
      'ほかの画面が公開範囲を変える',
      '公開の確認を開く',
      '公開の確認が、公開中の版を読む',
      '公開を確定する',
      '「いまの公開先で確かめ直す」を押す',
      '公開中の版の確認が返る',
    ],
    depth: 9,
  },
  {
    name: '付いている関係を外しながら書く',
    opening: '関係の付いたノート',
    moves: [
      '「元」と書く',
      '「甲」と書く',
      ...NETWORK,
      'アプリを切り替える',
      '付いている関係を外す',
      'ほかの画面が「丁」と保存する',
      'ほかの画面が公開する',
      '公開の確認を開く',
      '公開を確定する',
    ],
    depth: 8,
  },
  {
    name: 'ほかの画面が関係を付ける間に外す',
    opening: '関係の付いたノート',
    moves: [
      '「甲」と書く',
      ...NETWORK,
      '付いている関係を外す',
      'ほかの画面が、関係を付ける',
      'ほかの画面が「丁」と保存する',
      '「上書きする」を押す',
      '「最新の内容を読み込む」を押す',
      '読み込む内容が届く',
    ],
    depth: 9,
  },
  {
    name: '修正提案を反映しながら書く',
    opening: '既存のノート',
    moves: [
      '「甲」と書く',
      ...NETWORK,
      '修正提案を反映する',
      'ほかの画面が、修正提案を反映する',
      'ほかの画面が、修正提案を見送る',
      'ほかの画面が「丁」と保存する',
      '公開の確認を開く',
      '公開を確定する',
    ],
    depth: 8,
  },
  {
    name: '修正提案を反映する間に、ほかの人が編集する',
    opening: '既存のノート',
    prefix: ['修正提案を反映する'],
    moves: [
      '「乙」と書く',
      ...NETWORK,
      'アプリを切り替える',
      'ほかの人が編集を始めて「丙」と保存する',
      'ほかの人が編集を終える',
      'いまの下書きを読み始める',
      '読んだ下書きが届く',
      '「引き継ぐ」を押す',
      '引き継ぎの結果が返る',
      '「上書きする」を押す',
    ],
    depth: 7,
  },
  {
    name: '関係の提案を採用しながら書く',
    opening: '関係の付いたノート',
    moves: [
      '「甲」と書く',
      ...NETWORK,
      '関係の提案を採用する',
      'ほかの画面が、修正提案を見送る',
      'ほかの画面が「丁」と保存する',
      '付いている関係を外す',
      '公開の確認を開く',
      '公開を確定する',
    ],
    depth: 7,
  },
  {
    name: '関係を付けながら書く',
    opening: '関係の付いたノート',
    moves: [
      '「甲」と書く',
      ...NETWORK,
      'アプリを切り替える',
      '関係を付ける',
      '付いている関係を外す',
      'ほかの画面が、関係を付ける',
      'ほかの画面が「丁」と保存する',
      '「上書きする」を押す',
      '「最新の内容を読み込む」を押す',
      '読み込む内容が届く',
      '公開の確認を開く',
      '公開を確定する',
    ],
    depth: 7,
  },
  {
    name: 'ほかの人と交代で書く',
    opening: '既存のノート',
    moves: [
      '「甲」と書く',
      '「乙」と書く',
      ...NETWORK,
      'ほかの人が編集を始めて「丙」と保存する',
      'ほかの人が編集を終える',
      'いまの下書きを読み始める',
      '読んだ下書きが届く',
      '「引き継ぐ」を押す',
      '引き継ぎの結果が返る',
      '引き継ぎに失敗する',
      '「上書きする」を押す',
      '「最新の内容を読み込む」を押す',
      '読み込む内容が届く',
    ],
    depth: 8,
  },
  {
    name: '引き継ぎを待つ間に編集が終わり、下書きを読み直す',
    opening: '既存のノート',
    prefix: [
      'ほかの人が編集を始めて「丙」と保存する',
      'いまの下書きを読み始める',
      '読んだ下書きが届く',
      '「引き継ぐ」を押す',
      'ほかの人が編集を終える',
      'いまの下書きを読み始める',
    ],
    moves: ['ほかの人が編集を始めて「丙」と保存する', '読んだ下書きが届く', '引き継ぎの結果が返る'],
    depth: 3,
  },
];

/** たどった中に、必ず入っていてほしい場面。なければ、照合が通っても何も確かめていない */
const REACH: Record<string, (fact: Fact) => boolean> = {
  保存できた: ({ label, sent }) => label === 'saved' && sent === null,
  食い違って止まった: ({ label, move }) => label === 'stopped' && move === '保存か公開の応答が返る',
  見たうえで上書きした: ({ move, sent }) => move === '「上書きする」を押す' && sent !== null,
  手元を捨てて読み込んだ: ({ abandoned, after }) => abandoned !== null && abandoned !== after,
  別の下書きに残した: ({ forkStored }) => forkStored === true,
  読み直した内容に合わせた: ({ move, before, after }) =>
    move === '読んだ下書きが届く' && before !== after,
  公開できた: ({ announced, move }) => announced !== null && move === '保存か公開の応答が返る',
  結果を失った公開が届いていた: ({ announced, move }) =>
    announced !== null && move === '公開中の版の確認が返る',
  関係を外せた: ({ relationsAnswered, label }) => relationsAnswered && label === 'saved',
  修正提案を反映できた: ({ appliedTrue, label }) => appliedTrue === true && label === 'saved',
  関係の提案を採用できた: ({ adopted, appliedTrue, label }) =>
    adopted && appliedTrue === true && label === 'saved',
  反映を断られて元に戻した: ({ refusedApplied, before, after }) =>
    refusedApplied && before !== after,
  秘密情報を確かめて公開した: ({ sent }) => sent?.confirmsSecrets === true,
  変わった公開先を確かめ直して公開した: ({ sent }) => sent?.target?.startsWith('private:') === true,
  新たな編集を引き継がずに止まった: ({ canRetryTakeOver }) => canRetryTakeOver !== null,
  引き継いで続きを書いた: ({ move, label }) => move === '引き継ぎの結果が返る' && label === 'saved',
};

const CHECKPOINT = '起きたこと';
const observedIn = (trace: readonly { checkpoint: string; value: unknown }[]) =>
  trace.find(({ checkpoint }) => checkpoint === CHECKPOINT)?.value as Observed[];

const NEVER_THROWS = '例外を投げない';
const DEAD_END = '行き止まりにならない';
/** 起きたことが破る約束の名前 */
const brokenLaws = (fact: Observed['fact']) =>
  'threw' in fact ? [NEVER_THROWS] : Object.keys(LAWS).filter((law) => !LAWS[law]?.(fact));

/** 決まりを 1 つ外した transition で、同じ照合が落ちることを確かめる */
const broken =
  (step: typeof transition) =>
  (scope: Scope, observe: (checkpoint: string, value: unknown) => void) =>
    observe(CHECKPOINT, explore(scope, step));

const withStatus = (state: AutosaveState, status: AutosaveState['status']) => ({
  ...state,
  status,
});

oracleProperty({
  id: 'autosave',
  owns: [
    'lib/autosave.ts#transition',
    'lib/autosave.ts#statusLabel',
    'lib/autosave.ts#confirmLeave',
  ],
  law: {
    statement: `どの順番で割り込まれても、次が成り立つ: ${Object.keys(LAWS).join('、')}`,
    authority: 'autosave.ts の先頭のコメントと、CLAUDE.md の「書き込みの原則」2・3',
    limits:
      'ノート 1 つと画面 1 つを、scope の手と手数の範囲で調べる。範囲外は .claude/skills/verify-autosave の「範囲外」',
  },
  histories: { enumerated: SCOPES, states: Object.keys(REACH) },
  label: ({ name }) => name,
  reached: (_, trace) =>
    Object.entries(REACH)
      .filter(([, enters]) =>
        observedIn(trace).some(({ fact }) => !('threw' in fact) && enters(fact)),
      )
      .map(([name]) => name),
  driver: (scope, observe) => observe(CHECKPOINT, explore(scope)),
  // 短い手順から並んでいるので、最初に見つかったものがいちばん短い反例になる。
  // 行き着く先だけがおかしい手順は、害が目に見えるところまで進んだ手順があれば、そちらを先に出す
  model: (_, trace) =>
    observedIn(trace)
      .flatMap(({ steps, fact }) => brokenLaws(fact).map((law) => ({ law, steps, fact })))
      .toSorted(
        (a, b) =>
          Number(a.law === DEAD_END) - Number(b.law === DEAD_END) ||
          a.steps.length - b.steps.length,
      ),
  check: (scope, _, [first]) =>
    first === undefined
      ? pass
      : violation(
          CHECKPOINT,
          [
            `「${first.law}」が破れる（${scope.name}）:`,
            ...first.steps.map((step, i) => `  ${i + 1}. ${step}`),
            `最後の手で起きたこと: ${JSON.stringify(first.fact)}`,
          ].join('\n'),
          first.law,
        ),
  calibrations: [
    {
      name: '保存の応答で、送ったあとの入力を捨てる',
      law: '入力を失わない',
      history: { enumerated: '既存のノートを、ほかの画面と書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return event.type === 'saved'
          ? { ...next, state: { ...next.state, draft: next.state.saved } }
          : next;
      }),
    },
    {
      name: '食い違って返った下書きを、比べずに自分の保存とみなす',
      law: '保存済みは本当',
      history: { enumerated: '既存のノートを、ほかの画面と書く' },
      driver: broken((state, event) =>
        transition(
          state,
          event.type === 'conflicted' && state.status.kind === 'saving'
            ? { ...event, current: { ...event.current, ...state.status.sent } }
            : event,
        ),
      ),
    },
    {
      name: '結果の分からない更新を忘れる',
      law: '食い違いは本当',
      history: { enumerated: '既存のノートを、ほかの画面と書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return { ...next, state: { ...next.state, updatesInDoubt: [] } };
      }),
    },
    {
      name: '食い違いを見せずに上書きする',
      law: '見ていない内容を上書きしない',
      history: { enumerated: '既存のノートを、ほかの画面と書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return event.type === 'conflicted' && next.state.status.kind === 'conflict'
          ? transition(next.state, { type: 'overwrite' })
          : next;
      }),
    },
    {
      name: '入力が止まると引き継ぎの待機を終えてしまう',
      law: '交代した編集を見て引き継ぎ直せる',
      history: { enumerated: 'ほかの人と交代で書く' },
      driver: broken((state, event) =>
        transition(
          event.type === 'save' && state.status.kind === 'beingEdited' && state.status.takingOver
            ? withStatus(state, { kind: 'idle' })
            : state,
          event,
        ),
      ),
    },
    {
      name: '交代の応答を受けても古い編集を見せる',
      law: '交代した編集を見て引き継ぎ直せる',
      history: { enumerated: 'ほかの人と交代で書く' },
      driver: broken((state, event) =>
        transition(
          state,
          event.type === 'takeOverFailed' ? { type: event.type, message: event.message } : event,
        ),
      ),
    },
    {
      name: '関係を外した応答を受けても、付いたままにする',
      law: '付いている関係は本当',
      history: { enumerated: '付いている関係を外しながら書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        const { relationIds } = state.target;
        return event.type === 'saved'
          ? { ...next, state: { ...next.state, target: { ...next.state.target, relationIds } } }
          : next;
      }),
    },
    {
      name: '送れなかったか先に書かれた関係の解除を忘れる',
      law: '外す操作を失わない',
      history: { enumerated: 'ほかの画面が関係を付ける間に外す' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return event.type === 'conflicted' || event.type === 'failed'
          ? {
              state: { ...next.state, relationToRemove: undefined, status: { kind: 'idle' } },
              save: null,
            }
          : next;
      }),
    },
    {
      name: '断られた修正提案を、反映したとする',
      law: '反映したは本当',
      history: { enumerated: '修正提案を反映しながら書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        const { lastSuggestion } = next.state;
        return {
          ...next,
          state: {
            ...next.state,
            lastSuggestion: lastSuggestion && { ...lastSuggestion, failure: null },
          },
        };
      }),
    },
    {
      name: '反映の応答を失うと、反映する前の内容を保存し直す',
      law: '反映を書き戻さない',
      history: { enumerated: '修正提案を反映しながら書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return next.save?.kind === 'update' && state.updatesInDoubt.length > 0
          ? { ...next, save: { ...next.save, draft: state.saved } }
          : next;
      }),
    },
    {
      name: '送れなかったか先に書かれた関係の追加を忘れる',
      law: '付ける操作を失わない',
      history: { enumerated: '関係を付けながら書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return event.type === 'conflicted' || event.type === 'failed'
          ? {
              state: { ...next.state, relationToAdd: undefined, status: { kind: 'idle' } },
              save: null,
            }
          : next;
      }),
    },
    {
      name: '応答を失った関係の提案の採用を忘れる',
      law: '採用を失わない',
      history: { enumerated: '関係の提案を採用しながら書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return event.type === 'failed'
          ? { ...next, state: { ...next.state, lastSuggestion: undefined } }
          : next;
      }),
    },
    {
      name: '応答を失った関係の変更を忘れる',
      law: '食い違いは本当',
      history: { enumerated: '付いている関係を外しながら書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return { ...next, state: { ...next.state, updatesInDoubt: [] } };
      }),
    },
    {
      name: '引き継いだら、食い違いを見せずに上書きする',
      law: '見ていない内容を上書きしない',
      history: { enumerated: 'ほかの人と交代で書く' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return event.type === 'tookOver' && next.state.status.kind === 'conflict'
          ? transition(next.state, { type: 'overwrite' })
          : next;
      }),
    },
    {
      name: '保存を送っている間に、もう 1 つ送る',
      law: '書き込みは一度に1つ',
      history: { enumerated: '新しいノートを作る' },
      driver: broken((state, event) =>
        transition(event.type === 'saveNow' ? withStatus(state, { kind: 'idle' }) : state, event),
      ),
    },
    {
      name: '結果の分からない作成を忘れる',
      law: '同じ鍵で違うノートを作らない',
      history: { enumerated: '新しいノートを作る' },
      driver: broken((state, event) =>
        transition(state, event.type === 'failed' ? { ...event, unknown: false } : event),
      ),
    },
    {
      name: '確認を開いたあとに変わった内容を公開する',
      law: '確かめた内容だけを公開する',
      history: { enumerated: '書いて公開する' },
      driver: broken((state, event) =>
        transition(
          state,
          event.type === 'publish' ? { ...event, confirmed: confirmationOf(state) } : event,
        ),
      ),
    },
    {
      name: '本文を書き換えても、前の本文の秘密情報の警告を残す',
      law: '確かめた内容だけを公開する',
      history: { enumerated: '秘密情報の警告が出てから書き換える' },
      driver: broken((state, event) => {
        const next = transition(state, event);
        return event.type === 'edited'
          ? { ...next, state: { ...next.state, secretsFound: state.secretsFound } }
          : next;
      }),
    },
    {
      name: '公開中の版があれば、内容を比べずに公開できたとする',
      law: '公開できたは本当',
      history: { enumerated: '公開の結果を失って確かめる' },
      driver: broken((state, event) =>
        transition(
          state,
          event.type === 'publicationChecked' &&
            event.published &&
            state.publishTrouble?.kind === 'unknown'
            ? { ...event, published: { ...event.published, content: state.publishTrouble.sent } }
            : event,
        ),
      ),
    },
    {
      name: '送り直した退避に違う下書きが返っても、残したとする',
      law: '別の下書きに残したは本当',
      history: { enumerated: '食い違った原稿を、別の下書きに残す' },
      driver: broken((state, event) =>
        transition(
          state,
          event.type === 'forked' &&
            state.status.kind === 'conflict' &&
            state.status.fork?.kind === 'sending'
            ? { ...event, current: { ...event.current, ...state.status.fork.sent } }
            : event,
        ),
      ),
    },
    {
      name: '断られたあとも、保存中のままにする',
      law: '行き止まりにならない',
      history: { enumerated: '既存のノートを、ほかの画面と書く' },
      driver: broken((state, event) =>
        event.type === 'failed' ? { state, save: null } : transition(state, event),
      ),
    },
  ],
});
