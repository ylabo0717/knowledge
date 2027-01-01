import type { NoteDraft } from '../api';
import {
  type AutosaveEvent,
  type AutosaveState,
  additionFailed,
  type Confirmation,
  canApplySuggestion,
  canChangeRelations,
  canOpenPublish,
  canPublish,
  confirmationOf,
  confirmLeave,
  confirms,
  type Draft,
  forkKeepsDraft,
  newAutosave,
  refOf,
  removalFailed,
  type SaveRequest,
  secretsToConfirm,
  statusLabel,
  suggestionFailure,
  transition,
} from '../autosave';
import { lookedEvent, openedAutosave } from '../co-editing';
import { relation } from './autosave-scenario';

/**
 * 書く画面の自動保存（lib/autosave.ts の transition）を、偽物のサーバー・通信・ほかの画面とつなぎ、起こりうる順番をすべてたどる。
 * 画面の側は本物のコードを呼ぶ。ここでは良し悪しを判断せず、1 手ごとに起きたことを Fact に写すだけにする
 * （約束との照合は autosave.oracle.test.ts。使い方は .claude/skills/verify-autosave）。
 * 部品（NoteEditor など）と同じく、その状態で押せるものだけを押す
 */

/** 書く内容。欄の比べ忘れも見つかるよう、互いに違う欄を 1 つずつ変えてある */
const BASE: Draft = { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文' };
export const CONTENTS = {
  空: { ...BASE, title: '', markdown: '' },
  元: BASE,
  甲: { ...BASE, markdown: '甲' },
  乙: { ...BASE, markdown: '甲', emoji: '🍀' },
  丙: { ...BASE, title: '丙' },
  丁: { ...BASE, tags: ['丁'] },
  戊: { ...BASE, aiGenerated: true },
  己: { ...BASE, markdown: '己' },
  庚: { ...BASE, markdown: '本案' },
} satisfies Record<string, Draft>;
export type Content = keyof typeof CONTENTS;

const textOf = (d: Draft) => JSON.stringify([d.title, d.tags, d.emoji, d.aiGenerated, d.markdown]);
const NAMES = new Map(
  (Object.keys(CONTENTS) as Content[]).map((name) => [textOf(CONTENTS[name]), name]),
);
/** 欄をすべて比べて、どの内容かを返す。autosave.ts の比べ方には頼らない */
function nameOf(draft: Draft): Content {
  const name = NAMES.get(textOf(draft));
  if (name === undefined) throw new Error(`知らない内容: ${textOf(draft)}`);
  return name;
}

/** 「元」に関係を 1 つ付ける提案。本文は変わらない */
const RELATION_SUGGESTION = { id: 's2', fix: null };
/** RELATION_SUGGESTION を採用すると付く関係 */
const SUGGESTED = 'suggested';
/** 「元」の本文の 1 か所を直す修正提案。反映すると「庚」になる */
const SUGGESTION = { id: 's1', fix: { at: 1, original: '文', replacement: '案' } };

/** この画面で付ける関係に、サーバーが付ける ID */
const ADDED = 'added';

const NO_ATTACHMENTS = { uploading: 0, failed: 0 };
const ME = 'me';
const OTHER = { id: 'other', displayName: 'ほかの人', handle: 'other', disabled: false };

/** 人か通信がすること。scope ごとに、使うものを選ぶ */
export type Move =
  | `「${Content}」と書く`
  | '入力が止まる（か、ページを離れる）'
  | 'Ctrl+S を押す'
  | 'アプリを切り替える'
  | '保存か公開がサーバーに届く'
  | '保存か公開の応答が返る'
  | '保存か公開の応答を失う'
  | 'サーバーが保存か公開を断る'
  | '応答をあきらめた要求が、遅れて届く'
  | `ほかの画面が「${Content}」と保存する`
  | 'ほかの画面が公開する'
  | 'ほかの画面が公開範囲を変える'
  | 'いまの下書きを読み始める'
  | '読んだ下書きが届く'
  | '「上書きする」を押す'
  | '「最新の内容を読み込む」を押す'
  | '読み込む内容が届く'
  | '「別の下書きに残す」を押す'
  | '残した結果が返る'
  | '残した結果を失う'
  | 'ほかの画面が、残した下書きを「丙」に書き換える'
  | '付いている関係を外す'
  | '関係を付ける'
  | 'ほかの画面が、関係を付ける'
  | '修正提案を反映する'
  | '関係の提案を採用する'
  | 'ほかの画面が、修正提案を反映する'
  | 'ほかの画面が、修正提案を見送る'
  | '公開の確認を開く'
  | '公開の確認が、公開中の版を読む'
  | '公開を確定する'
  | '「いまの公開先で確かめ直す」を押す'
  | '「公開状態を確認」を押す'
  | '公開中の版の確認が返る'
  | '公開中の版の確認に失敗する'
  | `ほかの人が編集を始めて「${Content}」と保存する`
  | 'ほかの人が編集を終える'
  | '「引き継ぐ」を押す'
  | '引き継ぎの結果が返る'
  | '引き継ぎに失敗する';

type Write = Exclude<SaveRequest, { kind: 'fork' | 'check' | 'takeOver' }>;
type Visibility = NoteDraft['visibility'];

/** サーバーにあるノート。約束は packages/core/src/usecases/notes.ts の createNote・updateNote・publishNote・takeOverEditing と、relations.ts の changeRelations */
interface Server {
  /** 添字がバージョン番号。空なら、まだ作っていない */
  drafts: readonly Content[];
  /** 下書きに付いている関係の ID。添字がバージョン番号 */
  relations: readonly (readonly string[])[];
  /** 添字 + 1 が公開した版の番号 */
  publications: readonly Content[];
  /** 公開した版に付いている関係の ID。添字 + 1 が版の番号 */
  publishedRelations: readonly (readonly string[])[];
  visibility: Visibility;
  /** ほかの画面かほかの人が、一度でも書いたか */
  othersWrote: boolean;
  /** ほかの人の編集セッションが開いているか */
  otherEditing: boolean;
  /** ほかの人が同じ本文で編集を始め直しても、前の編集と区別する */
  generation: number;
  /** 「別の下書きに残す」で作ったノート。鍵と、作ったときに送った内容、いまの内容 */
  forks: Readonly<Record<string, { sent: Content; now: Content }>>;
  /** 預かっている提案。場面ごとに、SUGGESTION か RELATION_SUGGESTION のどちらか 1 件 */
  suggestion: 'open' | 'applied' | 'closed';
}

interface World {
  screen: AutosaveState;
  server: Server;
  /** 送っている保存か公開。answer は、届いて決まった結果（まだ応答は返っていない） */
  write: { request: Write; answer: AutosaveEvent | null } | null;
  /** 届く前に応答をあきらめた要求。あとから届くことがある */
  late: Write | null;
  fork: Extract<SaveRequest, { kind: 'fork' }> | null;
  checking: boolean;
  /** 引き継ぎで送った番号と、応答待ちに編集の終了を読み取ったか */
  takingOver: { generation: number; sawEnd: boolean } | null;
  /** 読んでいる途中の下書き。since は読み始めたときの note */
  looking: { since: AutosaveState['note']; current: NoteDraft } | null;
  /** 「最新の内容を読み込む」で読んでいる途中の下書き。since は押したときの手元の内容 */
  loading: { since: Draft; current: NoteDraft } | null;
  /** 開いている公開の確認が見せている内容。公開先は、固定せずいまのものを見せる（publish-dialog.tsx の Session） */
  dialog: Draft | null;
  /** 最後に外すと選んだ関係 */
  removing: string | null;
  /** 修正提案を反映したあと、まだ何も書いていないか */
  applied: boolean;
  /** 付けると選んだ関係（ADDED）を、もう付けたと分かっていないか */
  adding: boolean;
  /** 関係の提案を採用すると選び、まだ付いたと見せていないか */
  adopting: boolean;
  /** 確定を押して、まだ公開の要求を送っていないもの */
  pressed: Pressed | null;
  /** 最後に送った公開で、確定した内容 */
  publishing: Content | null;
  /** この人が書いたか、画面で見た内容 */
  seen: readonly Content[];
}

interface Pressed {
  content: Content;
  target: string;
  /** 確定を押したときに、その本文で見つけた秘密情報を見せていたか */
  secretsShown: boolean;
}

/** 1 手で起きたこと。照合に使うものだけを、内容の名前で書く */
export interface Fact {
  move: Move;
  /** 交代で引き継げなかったら、いまの編集を示してもう一度押せるか。それ以外は null */
  canRetryTakeOver: boolean | null;
  before: Content;
  after: Content;
  /** 手元にあった内容が、一度はサーバーに届いているか */
  beforeStored: boolean;
  /** 「最新の内容を読み込む」を押したときに手元にあった内容 */
  abandoned: Content | null;
  label: ReturnType<typeof statusLabel>;
  /** タブを閉じる前に確かめさせるか */
  asksBeforeLeaving: boolean;
  /** 画面が指すバージョン番号で、サーバーにある内容。まだ作っていなければ null */
  storedAtVersion: Content | null;
  /** 画面が指すバージョン番号で、付いている関係と、画面が付いているとする関係が同じか。まだ作っていなければ null */
  relationsTrue: boolean | null;
  /** この手で応答が返った、関係の変更 */
  relationsAnswered: boolean;
  /** 外すと選んだ関係が、画面が指すバージョンに付いたままなのに、外せなかったと知らせていないか */
  removalUntold: boolean;
  /** この手で反映を断られた修正提案の、反映したあとの内容が、画面に残っていたか */
  refusedApplied: boolean;
  /** 採用した提案の関係を、付いているとして見せているか */
  adopted: boolean;
  /** 「反映した」と見せている修正提案が、サーバーでも反映済みか。見せていなければ null */
  appliedTrue: boolean | null;
  /** 修正提案を反映したあと何も書いていないのに、反映する前の内容を送ったか */
  sentBeforeApplied: boolean;
  /** 付けると選んだ関係が、画面が指すバージョンに付いていないのに、付いたか確かめられなかったと知らせていないか */
  additionUntold: boolean;
  /** 採用すると選んだ関係が、画面が指すバージョンに付いていないのに、採用できなかったか確かめられなかったと知らせていないか */
  adoptionUntold: boolean;
  /** この手で送った保存か公開 */
  sent: null | {
    kind: Write['kind'];
    /** 送ったとき、前の保存か公開の結果をまだ待っていたか */
    overlaps: boolean;
    /** 作成と更新で送った内容か、公開するバージョン番号にある内容 */
    content: Content;
    /** 更新で上書きする内容を、この人が書いたか見たか */
    baseSeen: boolean;
    /** 公開なら、確定したもの。確定していなければ null */
    pressed: Pressed | null;
    target: string | null;
    confirmsSecrets: boolean;
  };
  /** この手で届いた作成を、同じ鍵で違う内容を送ったとしてサーバーが断ったか */
  keyReused: boolean;
  /** この手で「公開した」と告げた版の内容と、確定した内容 */
  announced: { content: Content | null; pressed: Content | null } | null;
  /** 「別の下書きに残した」と見せているなら、残した内容が手元と同じか。告げた手では、その下書きのいまの内容と比べる */
  forkStored: boolean | null;
  /** ほかの画面かほかの人が、一度でも書いたか */
  othersWrote: boolean;
  /** このあとほかに何も起きず、通信が通れば行き着く保存の状態 */
  settles: ReturnType<typeof statusLabel>;
}

export interface Scope {
  name: string;
  opening: '新しいノート' | '既存のノート' | '関係の付いたノート';
  /** 調べ始めるまでに起きたこと */
  prefix?: readonly Move[];
  moves: readonly Move[];
  /** prefix のあと、何手までのすべての順番を調べるか */
  depth: number;
}

/** 同じことが起きた手は 1 つにまとめ、そこに至るいちばん短い手順を付ける */
export interface Observed {
  steps: readonly Move[];
  /** 起きたこと。画面のコードが例外を投げたら、その例外 */
  fact: Fact | { threw: string };
}

/** 本文を調べた秘密情報。本文が「甲」か「己」なら見つかったことにし、どの本文で見つけたかを excerpt に書く */
const secretsIn = (content: Content): NoteDraft['secrets'] => {
  const { markdown } = CONTENTS[content];
  const found = markdown === '甲' || markdown === '己';
  return {
    complete: true,
    findings: found
      ? [
          {
            ruleId: 'test',
            description: '',
            place: 'body',
            revision: null,
            line: 1,
            excerpt: markdown,
          },
        ]
      : [],
  };
};

function draftOf(server: Server): NoteDraft {
  const content = server.drafts.at(-1);
  if (content === undefined) throw new Error('まだ作っていないノートを読んだ');
  const published = server.publications.at(-1);
  const relationIds = [...(server.relations.at(-1) ?? [])];
  const relationsChanged = relationIds.join() !== (server.publishedRelations.at(-1) ?? []).join();
  return {
    trashScope: 'a'.repeat(64),
    ...CONTENTS[content],
    id: 'n1',
    createdByType: 'human',
    version: server.drafts.length - 1,
    visibility: server.visibility,
    publishedRevision: published === undefined ? null : server.publications.length,
    readers: [],
    coEditors: [],
    editing: server.otherEditing
      ? { generation: server.generation, editor: OTHER, startedAt: AT, lastEditedAt: AT }
      : null,
    hasUnpublishedChanges: published !== content || relationsChanged,
    hasUnpublishedAgentEdits: false,
    relationIds,
    relationsChanged,
    lastEditedByType: 'human',
    acceptsComments: true,
    secrets: secretsIn(content),
    updatedAt: AT,
  };
}
const AT = '2026-12-01T10:00:00+09:00';

const targetText = (target: Pick<NoteDraft, 'visibility' | 'publishedRevision' | 'relationIds'>) =>
  `${target.visibility}:${target.publishedRevision}:${target.relationIds}`;

/** 下書きに content を書いて、版を進める。relations を渡さなければ、付いている関係はそのまま */
const written = (
  server: Server,
  content: Content,
  relations = server.relations.at(-1) ?? [],
): Server => ({
  ...server,
  drafts: [...server.drafts, content],
  relations: [...server.relations, relations],
});
/** いまの下書きを公開する */
const publishedNow = (server: Server): Server => ({
  ...server,
  publications: [...server.publications, server.drafts.at(-1) as Content],
  publishedRelations: [...server.publishedRelations, server.relations.at(-1) ?? []],
});

const failed = (unknown: boolean): AutosaveEvent => ({ type: 'failed', message: '失敗', unknown });
/** 422 IDEMPOTENCY_KEY_REUSED */
const KEY_REUSED = failed(false);
/** 修正提案の反映を断る（lib/save-events.ts の suggestionAppliedEvent） */
const refusedSuggestion = { type: 'suggestionRefused', message: '失敗', current: null } as const;
const FORK_KEY_REUSED: AutosaveEvent = { type: 'forkFailed', message: '失敗', unknown: false };

/** 保存か公開がサーバーに届いた。1 つのトランザクションで決まり、応答はその時点の下書き */
function receive(server: Server, request: Write): { server: Server; answer: AutosaveEvent } {
  if (request.kind === 'create') {
    // 同じ鍵の送り直しには、先に作ったノートのいまの下書きを返す。ほかで書き換わっていれば 409、違う内容なら 422 にする
    if (server.drafts.length > 0) {
      const sent = nameOf(request.draft);
      if (server.drafts[0] !== sent) return { server, answer: KEY_REUSED };
      const type = server.drafts.at(-1) === sent ? 'created' : 'conflicted';
      return { server, answer: { type, current: draftOf(server) } };
    }
    const next = written(server, nameOf(request.draft));
    return { server: next, answer: { type: 'created', current: draftOf(next) } };
  }
  const current = draftOf(server);
  // 案の状態を先に見る。もう反映してあれば、版が違っても成功にする（packages/core/src/usecases/suggestions.ts の applySuggestion）
  if (request.kind === 'applySuggestion' && server.suggestion !== 'open') {
    return {
      server,
      answer: server.suggestion === 'applied' ? { type: 'saved', current } : refusedSuggestion,
    };
  }
  if (server.otherEditing) return { server, answer: { type: 'beingEdited', since: null, current } };
  if (request.version !== current.version) {
    return {
      server,
      answer:
        request.kind === 'applySuggestion'
          ? { ...refusedSuggestion, current }
          : { type: 'conflicted', current },
    };
  }
  if (request.kind === 'update') {
    const next = written(server, nameOf(request.draft));
    return { server: next, answer: { type: 'saved', current: draftOf(next) } };
  }
  if (request.kind === 'changeRelations') {
    // 関係だけを変え、版を進める。もうない関係を外しても成功し、同じ関係をもう一度付けると断る（packages/core/src/usecases/relations.ts の changeRelations）
    const { change } = request;
    if ('add' in change && current.relationIds.includes(ADDED)) {
      return { server, answer: { type: 'relationRefused', message: 'duplicate' } };
    }
    const next = written(
      server,
      nameOf(current),
      'add' in change
        ? [...current.relationIds, ADDED]
        : current.relationIds.filter((id) => !change.remove.includes(id)),
    );
    return { server: next, answer: { type: 'saved', current: draftOf(next) } };
  }
  if (request.kind === 'applySuggestion') {
    const next = {
      ...(request.suggestionId === RELATION_SUGGESTION.id
        ? written(server, nameOf(current), [...current.relationIds, SUGGESTED])
        : written(server, '庚')),
      suggestion: 'applied' as const,
    };
    return { server: next, answer: { type: 'saved', current: draftOf(next) } };
  }
  if (targetText(request.target) !== targetText(current)) {
    return { server, answer: { type: 'targetChanged', current } };
  }
  if (!current.hasUnpublishedChanges) {
    return { server, answer: { type: 'published', note: refOf(current) } };
  }
  if (current.secrets.findings.length > 0 && request.confirmSecrets !== true) {
    return { server, answer: { type: 'secretsFound', secrets: current.secrets } };
  }
  const next = publishedNow(server);
  return { server: next, answer: { type: 'published', note: refOf(draftOf(next)) } };
}

type Transition = typeof transition;

/** world で move が起きるとき、サーバーなどの変わったものと、画面に届くイベント（なければ null）。起こりえなければ null */
function happen(
  world: World,
  move: Move,
): {
  world: World;
  event: AutosaveEvent | null;
  pressed?: Pressed;
  /** event のすぐあとに続けて届くイベント */
  followUp?: (note: AutosaveState['note']) => AutosaveEvent;
} | null {
  const { screen, server, write, looking, loading, dialog } = world;
  const { status } = screen;
  const quoted = /「(.)」と(?:書く|保存する)$/.exec(move)?.[1] as Content | undefined;
  const exists = server.drafts.length > 0;
  /** 食い違いで、どれを残すかのボタンを押せるか（NoteEditor の busy でない） */
  const choosing =
    status.kind === 'conflict' && status.fork?.kind !== 'sending' && loading === null;
  const only = (event: AutosaveEvent | null, changes: Partial<World> = {}) => ({
    world: { ...world, ...changes },
    event,
  });
  const change = (changes: Partial<Server>) => only(null, { server: { ...server, ...changes } });

  if (quoted !== undefined && move.startsWith('「')) {
    // ほかの人が編集している間は書かせない（NoteEditor の locked）
    if (status.kind === 'beingEdited' || nameOf(screen.draft) === quoted) return null;
    return only({ type: 'edited', draft: CONTENTS[quoted] });
  }
  if (quoted !== undefined) {
    const others = move.startsWith('ほかの人');
    if (!exists || (server.drafts.at(-1) === quoted && !others)) return null;
    // 同じ人のほかの画面も、ほかの人が編集している間は書けない
    if (server.otherEditing && !others) return null;
    return change({
      ...written(server, quoted),
      otherEditing: others,
      generation: others && !server.otherEditing ? server.generation + 1 : server.generation,
      othersWrote: true,
    });
  }
  switch (move) {
    case '入力が止まる（か、ページを離れる）':
      return only({ type: 'save' });
    case 'Ctrl+S を押す':
      return only({ type: 'saveNow' });
    case 'アプリを切り替える':
      return only({ type: 'hidden' });
    case '保存か公開がサーバーに届く': {
      if (write === null || write.answer !== null) return null;
      const { server: next, answer } = receive(server, write.request);
      return only(null, { server: next, write: { ...write, answer } });
    }
    case '保存か公開の応答が返る':
      return write?.answer ? only(write.answer, { write: null }) : null;
    case '保存か公開の応答を失う':
      return write
        ? only(failed(true), {
            write: null,
            late: write.answer === null ? write.request : world.late,
          })
        : null;
    case '応答をあきらめた要求が、遅れて届く':
      return world.late
        ? only(null, { late: null, server: receive(server, world.late).server })
        : null;
    case 'サーバーが保存か公開を断る':
      return write && write.answer === null
        ? only(write.request.kind === 'applySuggestion' ? refusedSuggestion : failed(false), {
            write: null,
          })
        : null;
    case 'ほかの画面が公開する':
      return exists && !server.otherEditing && draftOf(server).hasUnpublishedChanges
        ? change(publishedNow(server))
        : null;
    case '付いている関係を外す': {
      const id = screen.target.relationIds[0];
      return id !== undefined && canChangeRelations(screen)
        ? only({ type: 'removeRelation', id }, { removing: id })
        : null;
    }
    case '関係を付ける':
      return canChangeRelations(screen)
        ? only({ type: 'addRelation', relation }, { adding: true })
        : null;
    case 'ほかの画面が、関係を付ける': {
      const content = server.drafts.at(-1);
      const attached = server.relations.at(-1) ?? [];
      return content !== undefined && !server.otherEditing && !attached.includes('r2')
        ? change({ ...written(server, content, [...attached, 'r2']), othersWrote: true })
        : null;
    }
    case '修正提案を反映する':
      // 画面は、いまの下書きで直す所が決まる案だけを反映させる（note-suggestions.tsx）
      return screen.note.id !== null &&
        server.drafts[screen.note.version] === '元' &&
        canApplySuggestion(screen, screen.note.version)
        ? only({
            type: 'applySuggestion',
            suggestion: SUGGESTION,
            version: screen.note.version,
          })
        : null;
    case '関係の提案を採用する':
      return screen.note.id !== null && canApplySuggestion(screen, screen.note.version)
        ? only(
            {
              type: 'applySuggestion',
              suggestion: RELATION_SUGGESTION,
              version: screen.note.version,
            },
            { adopting: true },
          )
        : null;
    case 'ほかの画面が、修正提案を反映する':
      return server.drafts.at(-1) === '元' && server.suggestion === 'open' && !server.otherEditing
        ? change({ ...written(server, '庚'), suggestion: 'applied', othersWrote: true })
        : null;
    case 'ほかの画面が、修正提案を見送る':
      return server.suggestion === 'open' ? change({ suggestion: 'closed' }) : null;
    case 'ほかの画面が公開範囲を変える':
      return exists
        ? change({ visibility: server.visibility === 'public' ? 'private' : 'public' })
        : null;
    case 'いまの下書きを読み始める':
      // 送った保存が済むのを待ってから読む（lib/pending-saves.ts の readAfterSentSaves）
      return screen.note.id !== null && looking === null && write === null
        ? only(null, { looking: { since: screen.note, current: draftOf(server) } })
        : null;
    case '読んだ下書きが届く':
      return looking
        ? only(lookedEvent(looking.since, looking.current, ME), {
            looking: null,
            takingOver:
              world.takingOver && looking.current.editing === null
                ? { ...world.takingOver, sawEnd: true }
                : world.takingOver,
          })
        : null;
    case '「上書きする」を押す':
      return choosing ? only({ type: 'overwrite' }) : null;
    case '「最新の内容を読み込む」を押す':
      return choosing
        ? only(null, { loading: { since: screen.draft, current: draftOf(server) } })
        : null;
    case '読み込む内容が届く':
      // 読み込んだあと、ほかの人が編集していれば待つ（NoteEditor の loadLatest）
      return loading
        ? {
            ...only({ type: 'loadLatest', ...loading }, { loading: null }),
            followUp: (note) => lookedEvent(note, loading.current, ME),
          }
        : null;
    case '「別の下書きに残す」を押す':
      return choosing
        ? only({ type: 'fork', key: `残す${Object.keys(server.forks).length}` })
        : null;
    case '残した結果が返る':
    case '残した結果を失う': {
      const { fork } = world;
      if (fork === null) return null;
      // 同じ鍵の送り直しには、先に作ったノートのいまの下書きを返す（ほかで書き換わっていれば 409）。違う内容なら 422 にする
      const sent = nameOf(fork.draft);
      const made = server.forks[fork.key] ?? { sent, now: sent };
      const reused = made.sent !== sent;
      const forks = { ...server.forks, [fork.key]: made };
      const current = {
        ...draftOf({ ...server, drafts: [made.now], publications: [] }),
        id: fork.key,
      };
      const answer: AutosaveEvent = reused ? FORK_KEY_REUSED : { type: 'forked', current };
      return only(
        move === '残した結果が返る'
          ? answer
          : { type: 'forkFailed', message: '失敗', unknown: true },
        { fork: null, server: { ...server, forks } },
      );
    }
    case 'ほかの画面が、残した下書きを「丙」に書き換える': {
      const last = Object.entries(server.forks).at(-1);
      return last === undefined || last[1].now === '丙'
        ? null
        : change({ forks: { ...server.forks, [last[0]]: { ...last[1], now: '丙' } } });
    }
    case '公開の確認を開く':
      // 開いたままの確認を閉じて開き直すか、「いまの内容で確かめ直す」を押すのも、ここに含める
      return (dialog === null || !confirms(screen, { ...confirmationOf(screen), draft: dialog })) &&
        canOpenPublish(screen, NO_ATTACHMENTS)
        ? only({ type: 'save' }, { dialog: screen.draft })
        : null;
    case '公開の確認が、公開中の版を読む':
      return dialog !== null && server.publications.length > 0
        ? only({
            type: 'publicationSeen',
            current: {
              visibility: server.visibility,
              publishedRevision: server.publications.length,
            },
          })
        : null;
    case '公開を確定する': {
      if (dialog === null || !canPublish(screen, NO_ATTACHMENTS)) return null;
      // 確かめた内容から変わっていても、画面が描き直してボタンを止める前なら押せる。そのとき警告は出していない
      const confirmed: Confirmation = { ...confirmationOf(screen), draft: dialog };
      const secrets = confirms(screen, confirmed) ? secretsToConfirm(screen) : null;
      return {
        ...only({ type: 'publish', confirmed, confirmSecrets: secrets !== null }),
        pressed: {
          content: nameOf(dialog),
          target: targetText(confirmed.target),
          secretsShown: secrets?.findings[0]?.excerpt === dialog.markdown,
        },
      };
    }
    case '「いまの公開先で確かめ直す」を押す':
      return screen.targetChanged ? only({ type: 'acceptTarget' }) : null;
    case '「公開状態を確認」を押す':
      return screen.publishTrouble?.kind === 'unknown' && !screen.publishTrouble.checking
        ? only({ type: 'checkPublication' })
        : null;
    case '公開中の版の確認が返る': {
      if (!world.checking) return null;
      const content = server.publications.at(-1);
      return only(
        {
          type: 'publicationChecked',
          published:
            content === undefined
              ? null
              : {
                  visibility: server.visibility,
                  revision: server.publications.length,
                  outdated: false,
                  content: CONTENTS[content],
                },
        },
        { checking: false },
      );
    }
    case '公開中の版の確認に失敗する':
      return world.checking ? only({ type: 'publicationCheckFailed' }, { checking: false }) : null;
    case 'ほかの人が編集を終える':
      return server.otherEditing ? change({ otherEditing: false }) : null;
    case '「引き継ぐ」を押す':
      return status.kind === 'beingEdited' && !status.takingOver && status.current.editing
        ? only({ type: 'takeOver', generation: status.current.editing.generation })
        : null;
    case '引き継ぎの結果が返る': {
      if (!world.takingOver) return null;
      if (server.otherEditing && server.generation !== world.takingOver.generation) {
        return only(
          { type: 'takeOverFailed', message: '交代', current: draftOf(server) },
          { takingOver: null },
        );
      }
      const next = {
        ...server,
        otherEditing: false,
        generation: server.otherEditing ? server.generation + 1 : server.generation,
      };
      return only({ type: 'tookOver', current: draftOf(next) }, { takingOver: null, server: next });
    }
    case '引き継ぎに失敗する':
      return world.takingOver
        ? only({ type: 'takeOverFailed', message: '失敗' }, { takingOver: null })
        : null;
  }
  throw new Error(`知らない手: ${move}`);
}

/** event を画面に当て、画面が送った要求を通信に載せる */
function apply(world: World, event: AutosaveEvent, step: Transition, pressed?: Pressed) {
  const { state: screen, save } = step(world.screen, event);
  /** 送るのを待っている確定。押したばかりのものがあれば、そちら */
  const held = pressed ?? world.pressed;
  const next: World = { ...world, screen, pressed: screen.publishWanted === null ? null : held };
  let sent: Fact['sent'] = null;
  if (save?.kind === 'fork') next.fork = save;
  else if (save?.kind === 'check') next.checking = true;
  else if (save?.kind === 'takeOver')
    next.takingOver = { generation: save.generation, sawEnd: false };
  else if (save) {
    const { drafts } = world.server;
    const base = save.kind === 'create' ? undefined : drafts[save.version];
    if (save.kind !== 'create' && base === undefined) throw new Error('ない版に送った');
    const content = save.kind === 'publish' ? (base as Content) : nameOf(save.draft);
    sent = {
      kind: save.kind,
      overlaps: world.write !== null,
      content,
      baseSeen: base === undefined || world.seen.includes(base),
      pressed: save.kind === 'publish' ? held : null,
      target: save.kind === 'publish' ? targetText(save.target) : null,
      confirmsSecrets: save.kind === 'publish' && save.confirmSecrets === true,
    };
    next.write = { request: save, answer: null };
    if (save.kind === 'publish') {
      next.publishing = held?.content ?? null;
      next.pressed = null;
    }
  }
  // 公開できたら、確認は結果に替わる（断られたときは、確認に戻って押し直せる）
  if (screen.lastPublish?.kind === 'published' && screen.lastPublish !== world.screen.lastPublish)
    next.dialog = null;
  // 手元の内容と、食い違いで見せている下書きは、この人が見た内容になる。ほかの人が編集している間は、書いた中身を見せない
  const { status } = screen;
  const shown = status.kind === 'conflict' ? [nameOf(status.current)] : [];
  next.seen = [...new Set([...world.seen, nameOf(screen.draft), ...shown])].sort();
  return { world: next, sent };
}

/** ほかに何も起きず、通信が通り、入力が止まるたびに保存したら行き着く状態 */
function settle(start: World, step: Transition): Fact['settles'] {
  let world = start;
  for (let i = 0; i < 8; i += 1) {
    const { screen } = world;
    for (const move of [
      '保存か公開がサーバーに届く',
      '保存か公開の応答が返る',
      '入力が止まる（か、ページを離れる）',
    ] as const) {
      const happened = happen(world, move);
      if (happened === null) continue;
      world = happened.world;
      if (happened.event !== null) world = apply(world, happened.event, step).world;
    }
    if (world.write === null && world.screen === screen) break;
  }
  return statusLabel(world.screen);
}

function advance(
  world: World,
  move: Move,
  step: Transition,
  settled: Map<string, Fact['settles']>,
): { world: World; key: string; fact: Fact } | null {
  const happened = happen(world, move);
  if (happened === null) return null;
  const { event, followUp } = happened;
  let { world: next, sent } =
    event === null
      ? { world: happened.world, sent: null }
      : apply(happened.world, event, step, happened.pressed);
  if (followUp) {
    const followed = apply(next, followUp(next.screen.note), step);
    next = followed.world;
    sent = followed.sent ?? sent;
  }
  const { screen, server } = next;
  // 行き着く状態は、同じ状態からなら同じなので、1 度だけ求める
  const key = keyOf(next);
  let settles = settled.get(key);
  if (settles === undefined) {
    settles = settle(next, step);
    settled.set(key, settles);
  }
  if (screen.target.relationIds.includes(ADDED)) next = { ...next, adding: false };
  if (screen.target.relationIds.includes(SUGGESTED)) next = { ...next, adopting: false };
  const before = nameOf(world.screen.draft);
  if (event?.type === 'applySuggestion' && event.suggestion === SUGGESTION) next.applied = true;
  // 書き足したか、反映したあとの内容でなくなったら、もう反映だけをした画面ではない
  else if (event?.type === 'edited' || nameOf(screen.draft) !== '庚') next.applied = false;
  const after = nameOf(screen.draft);
  const { lastPublish, status } = screen;
  const announced =
    lastPublish?.kind === 'published' && lastPublish !== world.screen.lastPublish
      ? {
          content: server.publications[lastPublish.revision - 1] ?? null,
          pressed: next.publishing,
        }
      : null;
  let forkStored: Fact['forkStored'] = null;
  if (status.kind === 'conflict' && status.fork?.kind === 'done' && forkKeepsDraft(screen)) {
    const made = server.forks[status.fork.id];
    // 告げたあとにほかの画面が書き換えても、残したことは変わらない
    forkStored = (move === '残した結果が返る' ? made?.now : made?.sent) === after;
  }
  return {
    world: next,
    key,
    fact: {
      move,
      canRetryTakeOver:
        // 応答待ちに編集の終了を読み取った場合だけ、押し直す必要がなくなる。
        world.takingOver?.sawEnd === false && event?.type === 'takeOverFailed' && event.current
          ? status.kind === 'beingEdited' &&
            !status.takingOver &&
            status.current.editing?.generation === event.current.editing?.generation
          : null,
      before,
      after,
      beforeStored:
        server.drafts.includes(before) ||
        Object.values(server.forks).some(({ sent }) => sent === before),
      abandoned:
        move === '読み込む内容が届く' && world.loading ? nameOf(world.loading.since) : null,
      label: statusLabel(screen),
      asksBeforeLeaving: confirmLeave(screen, NO_ATTACHMENTS),
      storedAtVersion:
        screen.note.id === null ? null : (server.drafts[screen.note.version] ?? null),
      relationsAnswered:
        move === '保存か公開の応答が返る' && world.write?.request.kind === 'changeRelations',
      removalUntold:
        !removalFailed(screen) &&
        next.removing !== null &&
        screen.note.id !== null &&
        server.relations[screen.note.version]?.includes(next.removing) === true,
      refusedApplied:
        (event?.type === 'suggestionRefused' || event?.type === 'beingEdited') &&
        world.write?.request.kind === 'applySuggestion' &&
        before === '庚',
      adopted: screen.target.relationIds.includes(SUGGESTED),
      appliedTrue: screen.lastSuggestion?.failure === null ? server.suggestion === 'applied' : null,
      sentBeforeApplied: world.applied && sent?.kind === 'update' && sent.content !== '庚',
      additionUntold:
        !additionFailed(screen) &&
        next.adding &&
        screen.note.id !== null &&
        server.relations[screen.note.version]?.includes(ADDED) === false,
      adoptionUntold:
        suggestionFailure(screen) === null &&
        next.adopting &&
        screen.note.id !== null &&
        server.relations[screen.note.version]?.includes(SUGGESTED) === false,
      relationsTrue:
        screen.note.id === null
          ? null
          : `${server.relations[screen.note.version]}` === `${screen.note.relationIds}` &&
            `${screen.note.relationIds}` === `${screen.target.relationIds}`,
      sent,
      keyReused:
        event === FORK_KEY_REUSED ||
        (next.write?.answer === KEY_REUSED && world.write?.answer === null),
      announced,
      forkStored,
      othersWrote: server.othersWrote,
      settles,
    },
  };
}

function open(opening: Scope['opening']): World {
  const server: Server = {
    drafts: opening === '新しいノート' ? [] : ['元'],
    relations: opening === '新しいノート' ? [] : [opening === '関係の付いたノート' ? ['r1'] : []],
    publications: [],
    publishedRelations: [],
    visibility: 'public',
    othersWrote: false,
    otherEditing: false,
    generation: 0,
    forks: {},
    suggestion: 'open',
  };
  const screen =
    opening === '新しいノート' ? newAutosave('作成') : openedAutosave(draftOf(server), ME);
  return {
    screen,
    server,
    write: null,
    late: null,
    fork: null,
    checking: false,
    takingOver: null,
    looking: null,
    loading: null,
    dialog: null,
    removing: null,
    applied: false,
    adding: false,
    adopting: false,
    pressed: null,
    publishing: null,
    seen: [nameOf(screen.draft)],
  };
}

/** 同じ状態か。読み始めたときの note と同じかは参照で比べられる（transition の shownAgain）ので、それも入れる */
const keyOf = (world: World) =>
  JSON.stringify([world, world.looking && world.looking.since === world.screen.note]);

/**
 * scope の手を、depth 手まで、起こりうる順番のすべてで動かし、起きたことを短い手順から順に返す。
 * 幅優先でたどるので、付ける手順はいちばん短い。step は、照合が壊れた版を見つけられるかを確かめるときだけ差し替える
 */
export function explore(scope: Scope, step: Transition = transition): Observed[] {
  let world = open(scope.opening);
  const observed = new Map<string, Observed>();
  const settled = new Map<string, Fact['settles']>();
  const tryMove = (from: World, move: Move, steps: readonly Move[]) => {
    try {
      const next = advance(from, move, step, settled);
      if (next !== null) note(steps, next.fact);
      return next;
    } catch (error) {
      note(steps, { threw: String(error) });
      return null;
    }
  };
  const note = (steps: readonly Move[], fact: Observed['fact']) => {
    const key = JSON.stringify(fact);
    if (!observed.has(key)) observed.set(key, { steps, fact });
  };
  const prefix = scope.prefix ?? [];
  for (const [i, move] of prefix.entries()) {
    const steps = prefix.slice(0, i + 1);
    const next = tryMove(world, move, steps);
    // 調べ始めるところまで進めなければ、何も調べずに通ったことにしない
    if (next === null) {
      note(steps, { threw: '調べ始めるところまで進めない' });
      return [...observed.values()];
    }
    world = next.world;
  }
  const visited = new Set([keyOf(world)]);
  let frontier: { world: World; steps: readonly Move[] }[] = [{ world, steps: prefix }];
  for (let depth = 0; depth < scope.depth; depth += 1) {
    const reached: typeof frontier = [];
    for (const from of frontier) {
      for (const move of scope.moves) {
        const steps = [...from.steps, move];
        const next = tryMove(from.world, move, steps);
        if (next === null || visited.has(next.key)) continue;
        visited.add(next.key);
        reached.push({ world: next.world, steps });
      }
    }
    frontier = reached;
  }
  return [...observed.values()];
}
