import { decodedFilename, LINK_PREVIEW_MAX, linkedNoteId } from '@knowledge/contract';
import type { Words } from '../i18n/words';
import type { LinkPreview } from './api';
import { type AutosaveState, type Draft, type PublishTarget, publicationLabel } from './autosave';
import { draftDiff } from './draft-diff';
import { closedOf } from './note-display';
import { restrictedAudience } from './restricted-audience';

/**
 * 書く画面の公開の確認。ノートの状態ごとの操作名と確認の中身を 1 つの表で決め、
 * 確認に出す差（公開中の版と下書き）と、確定のあとの成り行きを、状態遷移（lib/autosave.ts）から求める
 */

export interface PublishPlan {
  /** 確認を開くボタン */
  open: string;
  /** 確認の題 */
  title: string;
  /**
   * 確認の中身。settings は公開先を選び、題・タグ・AI 生成の印・添付・見た目を見せる（初回）。
   * changes は、読者がいま見ている公開中の版と下書きの題・タグ・AI 生成の印・本文・添付の差を見せる（改訂）
   */
  review: 'settings' | 'changes';
  /** 確定した版を読める人 */
  readers: string;
  /** 確定のボタン */
  confirm: string;
  /** AI エージェントが確定を押すときに、人に確かめる文（data-agent-confirm） */
  agentConfirm: string;
  /** 反映できたときの文。フィードに載るかは書いた量で決まるので、載るとは書かない */
  done: (revision: number) => string;
  /** 文言の「公開中」を「確定済み」に替えるか（closedOf） */
  closed: ReturnType<typeof closedOf>['closed'];
  /** 確定した版を読む画面へのリンク */
  read: string;
  /** 共有のリンクを出すか。非公開の版は、ほかの人に共有できるように案内しない */
  share: boolean;
  /** フィードに載るかの決まりを案内するか。前に公開したバージョンと比べる説明なので、公開し直したときだけ出す */
  feedGuide: boolean;
}

/** 公開先（確かめる公開範囲と、公開中の版）から、操作名と確認の中身を引く。文言は Publish に、状態ごとに置く */
export function publishPlan(
  { visibility, publishedRevision, readers, coEditors }: PublishTarget,
  t: Words<'Publish'>,
): PublishPlan {
  const first = publishedRevision === null;
  const review = first ? 'settings' : 'changes';
  const privately = first ? 'firstPrivate' : 'privateRevision';
  const people = visibility === 'restricted' ? restrictedAudience(readers, coEditors) : [];
  const audience = visibility === 'restricted' && people.length === 0 ? 'unshared' : visibility;
  const action = audience === 'private' ? privately : audience;
  const share = audience === 'public' || audience === 'restricted';
  const done = {
    unshared: 'unshared',
    public: first ? 'firstPublic' : 'publicRevision',
    restricted: first ? 'firstRestricted' : 'restrictedRevision',
    private: privately,
  } as const;
  return {
    open: t(`openAction.${review}`),
    title: t(`dialogTitle.${review}`),
    review,
    readers: t(`readers.${action}`, {
      count: people.length,
      shared: people.some(({ role }) => role !== 'reader') ? 'yes' : 'no',
    }),
    confirm: t(`confirm.${action}`),
    agentConfirm: t(`agentConfirm.${audience}`),
    done: (revision) => t(`done.${done[audience]}`, { revision }),
    ...closedOf(share ? visibility : 'private'),
    read: t(share ? 'read.published' : 'read.saved'),
    share,
    feedGuide: !first && share,
  };
}

/** 本文の添付。id はファイルの ID（小文字）、name は URL のファイル名を戻したもの */
export interface AttachmentRef {
  id: string;
  name: string;
}

/**
 * 本文に書いた添付のパス（/files/{ID}/{ファイル名}）。書く画面が入れる形（Markdown のリンクを閉じる括弧は符号にしてある）。
 * どのノートがどのファイルを使うかは API が中核の attachmentIdsIn で決め、画面は確認に名前を出すためだけにここで読む
 */
const ATTACHMENT_PATH =
  /\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([^\s)?#"'<>]*)/gi;

/** 本文の添付を、重なりを除いて出てきた順に返す */
export function attachmentsIn(markdown: string): AttachmentRef[] {
  const found = new Map<string, AttachmentRef>();
  for (const [, id = '', name = ''] of markdown.matchAll(ATTACHMENT_PATH)) {
    const key = id.toLowerCase();
    if (!found.has(key)) found.set(key, { id: key, name: decodedFilename(name) });
  }
  return [...found.values()];
}

/** 本文のリンクのうち、公開しても開けない人がいるもの。label はリンクの文字（画像だけなど文字がなければリンク先のパス） */
export interface ClosedLink {
  id: string;
  label: string;
}

/** リンク（a 要素）の行き先と文字 */
interface Anchor {
  href: string;
  text: string;
}

/** 変換の結果の HTML にあるリンク。DOMParser の文書は画面につながらず、スクリプトも画像の読み込みも動かない */
export function anchorsIn(html: string): Anchor[] {
  const page = new DOMParser().parseFromString(html, 'text/html');
  return [...page.querySelectorAll('a[href]')].map((a) => ({
    href: a.getAttribute('href') ?? '',
    text: a.textContent ?? '',
  }));
}

/**
 * 公開しても、読む人の全員が開けるとは限らないノートへのリンク（まだ公開していない・指定した人だけ・非公開・消した）を、重なりを除いて
 * 出てきた順に返す。指定した人だけのノートは、だれを指定したかが違えば開けないので、いつも知らせる。
 * [[ の補完は自分の未公開のノートも候補に出すので、公開の確認で知らせる。anchors は公開するときと同じ変換の結果（POST /preview）のリンク（anchorsIn）。
 * Markdown を画面で読み直すと、コード・脚注・[[題]] などの読み方が公開の変換とずれるので、変換の結果から探す。
 * find は公開中の版の下見（GET /notes/link-previews。本人に読めるものだけを返す）で、失敗はそのまま投げる。
 * self は公開するノート自身で、公開すれば開けるので除く
 */
export async function closedLinks(
  anchors: readonly Anchor[],
  self: string | null,
  find: (ids: string[]) => Promise<Pick<LinkPreview, 'id' | 'visibility'>[]>,
): Promise<ClosedLink[]> {
  const links = new Map<string, ClosedLink>();
  for (const { href, text } of anchors) {
    const id = linkedNoteId(href);
    if (id === undefined || id === self || links.has(id)) continue;
    links.set(id, { id, label: text.trim() || `/notes/${id}` });
  }
  const ids = [...links.keys()];
  const open = new Set<string>();
  for (let i = 0; i < ids.length; i += LINK_PREVIEW_MAX) {
    for (const note of await find(ids.slice(i, i + LINK_PREVIEW_MAX))) {
      if (note.visibility === 'public') open.add(note.id);
    }
  }
  return [...links.values()].filter((link) => !open.has(link.id));
}

/**
 * 読者がいま見ている公開中の版と、確定する下書きの差。違わないものは null、添付は足したものと外したもの。
 * 題・タグ・絵文字・AI 生成の印・本文は保存の食い違いと同じ求め方（lib/draft-diff.ts。本文は前後の同じ行を除いた残り）
 */
export interface PublishChanges {
  title: { published: string; draft: string } | null;
  tags: { published: string[]; draft: string[] } | null;
  emoji: { published: string | null; draft: string | null } | null;
  aiGenerated: { published: boolean; draft: boolean } | null;
  body: { line: number; published: string[]; draft: string[] } | null;
  attachments: { added: AttachmentRef[]; removed: AttachmentRef[] };
  /** 公開中の版と同じ */
  none: boolean;
}

export function publishChanges(published: Draft, draft: Draft): PublishChanges {
  const diff = draftDiff(draft, published);
  const before = attachmentsIn(published.markdown);
  const after = attachmentsIn(draft.markdown);
  const missingFrom = (list: AttachmentRef[]) => (a: AttachmentRef) =>
    !list.some((b) => b.id === a.id);
  const attachments = {
    added: after.filter(missingFrom(before)),
    removed: before.filter(missingFrom(after)),
  };
  return {
    title: diff.title && { published: diff.title.latest, draft: diff.title.local },
    tags: diff.tags && { published: diff.tags.latest, draft: diff.tags.local },
    emoji: diff.emoji && { published: diff.emoji.latest, draft: diff.emoji.local },
    aiGenerated: diff.aiGenerated && {
      published: diff.aiGenerated.latest,
      draft: diff.aiGenerated.local,
    },
    body: diff.body && {
      line: diff.body.line,
      published: diff.body.latest,
      draft: diff.body.local,
    },
    attachments,
    none: Object.values(diff).every((change) => change === null),
  };
}

/**
 * 確認の中身が確定できる形か。初めての公開（settings）は比べる版がないので確定できる。改訂（changes）は、読者がいま見ている
 * 公開中の版（published）を読めていて、下書きと差があるときだけ確定できる（差がなければ新しい版はできない）
 */
export function reviewReady(
  review: PublishPlan['review'],
  published: Draft | null,
  draft: Draft,
): boolean {
  if (review === 'settings') return true;
  return published !== null && !publishChanges(published, draft).none;
}

/**
 * 確定のあとの成り行き。sending は保存と公開を送っている、checking は結果が分からず公開中の版を読み直している、
 * done は公開できた（revision はその版、leftover は確定のあとに書いた分が下書きに残っている）、
 * unchanged は下書きが公開中の版と同じで、サーバーが何もしなかった（公開したとは出さない）、
 * stopped は止められた・断られた・食い違った・確定を受け付けなかった（確認に戻ってわけを出す）
 */
export type PublishOutcome =
  | { kind: 'sending' }
  | { kind: 'checking' }
  | { kind: 'done'; revision: number; leftover: boolean }
  | { kind: 'unchanged' }
  | { kind: 'stopped' };

export function publishOutcome(state: AutosaveState): PublishOutcome {
  const { status, publishTrouble } = state;
  if (state.publishWanted !== null || status.kind === 'publishing') return { kind: 'sending' };
  if (publishTrouble?.kind === 'unknown' && publishTrouble.checking) return { kind: 'checking' };
  const { lastPublish } = state;
  if (lastPublish?.kind === 'unchanged') return { kind: 'unchanged' };
  if (lastPublish?.kind === 'published') {
    return {
      kind: 'done',
      revision: lastPublish.revision,
      leftover: publicationLabel(state) === 'changed',
    };
  }
  return { kind: 'stopped' };
}

/** 共有のリンク（読む画面の URL） */
export const shareUrl = (origin: string, id: string): string =>
  `${origin}/notes/${encodeURIComponent(id)}`;
