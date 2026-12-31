'use client';

import { CONNECTIONS_MAX_LIMIT } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { type MouseEvent as ReactMouseEvent, useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
} from '../../../components/ui/popover';
import { browserApi, type NoteConnections } from '../../../lib/api';
import {
  type ConnectionGroup,
  type ConnectionView,
  connectionGroups,
  type EvidenceView,
} from '../../../lib/connection-display';
import { opensInThisTab } from '../../../lib/same-tab-click';
import { useReopened } from '../../../lib/server-value';
import { useNoteWords } from '../../../lib/use-note-words';
import { LoadingSkeleton } from '../../loading-skeleton';
import { OutdatedMark } from '../../outdated-mark';
import { aiBadge, authorLink, badge, hint, noteMeta } from '../../styles';
import { UserAvatar } from '../../user-avatar';
import { ReceivedRelation, useRemovedLines } from './received-relation';
import { SectionRetry, useSection } from './section';
import { landOn } from './section-link-landing';

/** 押した「この節の関連」のボタンと、その節のアンカー（「このノートの関連」なら null） */
interface Target {
  trigger: HTMLElement;
  anchor: string | null;
}

/** ほかのノートが付けた関係を、外したか戻したとき。読む人が持ち主でなければ外せないので null */
type OnRemove = ReturnType<typeof useRemovedLines>;

/**
 * 本文の「この節の関連」「このノートの関連」（lib/section-connections.ts が HTML に書いたもの）を押すと、次に読むノートと、
 * なぜつながるかを、ボタンのそばに出す。開くたびに、読む人のいまの権限で、出している版（revision）のその節のつながりを取る。
 * 面の開き方・閉じ方は内部リンクの「概要」（link-preview.tsx）と同じ。
 * 本文は変換済みの HTML なので、ボタンごとに付けず、ページで押されたボタンを見る。
 * ほかのノートが付けた関係は、読む人が持ち主（manages）なら、ここから外せる
 */
export function Connections({
  id,
  revision,
  manages,
}: {
  id: string;
  revision: number;
  manages: boolean;
}) {
  const t = useTranslations('Connections');
  const tButton = useTranslations('ConnectionButtons');
  const [target, setTarget] = useState<Target | null>(null);
  const [open, setOpen] = useState(false);
  /** 根拠のリンクで選んだ、このノートの見出し。面を閉じ終えてから移る（次に開くまで覚えておく） */
  const chosen = useRef<string | null>(null);
  const onRemove = useRemovedLines(target?.trigger ?? null);
  // 開いたまま離れると、面も残る。前に取ったつながりを見せないよう閉じる
  useReopened(() => setOpen(false));

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const trigger =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('.note-body .connections-button')
          : null;
      if (trigger === null) return;
      chosen.current = null;
      setTarget({ trigger, anchor: trigger.dataset.anchor ?? null });
      setOpen(true);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  // 読み上げに、押したボタンの面が開いているかを伝える（ボタンは HTML に書いたもので、部品のトリガーではない）
  useEffect(() => {
    if (target === null || !open) return;
    target.trigger.setAttribute('aria-expanded', 'true');
    return () => target.trigger.setAttribute('aria-expanded', 'false');
  }, [target, open]);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(next) => {
        if (!next && chosen.current !== null) landOn(chosen.current);
      }}
      modal="trap-focus"
    >
      {target && (
        <PopoverContent
          anchor={target.trigger}
          side="bottom"
          align="start"
          // 中身は後から届くので、面そのものにフォーカスを置く（「閉じる」に置くと、届いたリンクがその前に入る）
          initialFocus="content"
          // 根拠のリンクで移る見出しを選んだらそこへ、ほかは押したボタンへ戻す
          finalFocus={() =>
            chosen.current === null ? target.trigger : document.getElementById(chosen.current)
          }
        >
          <PopoverTitle>
            {target.anchor === null ? tButton('ofNote') : tButton('ofSection')}
          </PopoverTitle>
          <Found
            key={target.anchor}
            id={id}
            revision={revision}
            anchor={target.anchor}
            onRemove={manages ? onRemove : null}
            onChoose={(anchor) => {
              chosen.current = anchor;
              setOpen(false);
            }}
          />
          <div>
            <PopoverClose>{t('close')}</PopoverClose>
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}

/** 節（anchor が null ならノート全体）のつながり。出している版がもう公開中の版でなければ republished */
async function findConnections(
  id: string,
  revision: number,
  anchor: string | null,
): Promise<NoteConnections | 'republished'> {
  const result = await safe(
    browserApi.notes.connections({
      id,
      revision,
      limit: CONNECTIONS_MAX_LIMIT,
      ...(anchor !== null && { heading: anchor }),
    }),
  );
  if (result.error === null) return result.data;
  if (isDefinedError(result.error) && result.error.code === 'REVISION_CHANGED') {
    return 'republished';
  }
  throw result.error;
}

/** 面の中身。取っている間・取れなかったとき・公開し直されていたとき・ないときも、それぞれ伝える */
function Found({
  id,
  revision,
  anchor,
  onRemove,
  onChoose,
}: {
  id: string;
  revision: number;
  anchor: string | null;
  onRemove: OnRemove | null;
  onChoose: (anchor: string) => void;
}) {
  const t = useTranslations('Connections');
  const { data, failed, pending, reload } = useSection<NoteConnections | 'republished'>(null, () =>
    findConnections(id, revision, anchor),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開いたとき（節ごとに作り直す）に 1 回だけ取る
  useEffect(() => {
    void reload();
  }, []);
  if (failed) {
    return (
      <SectionRetry pending={pending} onRetry={reload}>
        {t('failed')}
      </SectionRetry>
    );
  }
  if (data === null) return <LoadingSkeleton kind="rows" />;
  if (data === 'republished') {
    return (
      <div role="alert" className="grid justify-items-start gap-2">
        <p className="m-0">{t('republished')}</p>
        <Button size="small" onClick={() => window.location.reload()}>
          {t('reload')}
        </Button>
      </div>
    );
  }
  const groups = connectionGroups(data, t);
  if (groups.length === 0) return <p className="m-0">{t('none')}</p>;
  return (
    <>
      {groups.map((group) => (
        <Group key={group.kind} group={group} id={id} onRemove={onRemove} onChoose={onChoose} />
      ))}
      {data.truncated && <p className={`${hint} m-0`}>{t('more')}</p>}
    </>
  );
}

function Group({
  group: { kind, items },
  id,
  onRemove,
  onChoose,
}: {
  group: ConnectionGroup;
  id: string;
  onRemove: OnRemove | null;
  onChoose: (anchor: string) => void;
}) {
  const t = useTranslations('Connections');
  return (
    <section className="grid min-w-0 gap-2">
      <h3 className="m-0 text-meta font-bold text-muted">{t(`group.${kind}`)}</h3>
      {/* 候補は言葉の一致だけで挙げたもので、リンクと同じ確かさに見せない */}
      {kind === 'suggested' && <p className={`${hint} m-0`}>{t('suggestedGuide')}</p>}
      <ul className="m-0 grid min-w-0 list-none gap-3 p-0">
        {items.map((item) => (
          <Item key={item.note.id} item={item} id={id} onRemove={onRemove} onChoose={onChoose} />
        ))}
      </ul>
    </section>
  );
}

/** 見出しの文字が同じ節が 1 つのノートにいくつもあることがあるので、リンク先でも見分ける */
const evidenceKey = ({ where, link, text }: EvidenceView) => JSON.stringify([where, link, text]);

/** 1 件。相手の題と書いた人（同じ題のノートを見分ける）、なぜつながるか、その根拠 */
function Item({
  item: { note, href, reasons },
  id,
  onRemove,
  onChoose,
}: {
  item: ConnectionView;
  id: string;
  onRemove: OnRemove | null;
  onChoose: (anchor: string) => void;
}) {
  const { t, aiLabel, displayTitle, authorName } = useNoteWords();
  const ai = aiLabel(note);
  return (
    <li className="grid min-w-0 gap-1 border-t border-t-border pt-2 first:border-t-0 first:pt-0">
      <a href={href} className="w-fit wrap-anywhere font-bold leading-snug">
        {displayTitle(note.title)} <OutdatedMark status={note.status} />
      </a>
      <div className={noteMeta}>
        <span className="inline-flex items-center gap-1.5">
          <UserAvatar user={note.author} />
          {authorName(note.author)}
        </span>
        {note.visibility !== 'public' && <span className={badge}>{t(note.visibility)}</span>}
        {ai && (
          <span className={aiBadge} title={ai}>
            AI
          </span>
        )}
      </div>
      {reasons.map((reason) => (
        <div
          // 種類と条件が同じ関係が、違う節に付いていることがある
          key={[reason.label, ...reason.evidence.map(evidenceKey)].join('\n')}
          className="grid min-w-0 gap-1"
        >
          <p className="m-0 wrap-anywhere text-meta">{reason.label}</p>
          {reason.evidence.map((evidence) => (
            <Evidence key={evidenceKey(evidence)} evidence={evidence} onChoose={onChoose} />
          ))}
          {onRemove !== null && reason.receivedId !== undefined && (
            <ReceivedRelation id={id} relationId={reason.receivedId} onChange={onRemove} />
          )}
        </div>
      ))}
    </li>
  );
}

/** 根拠の節と文。このノートの節なら、ページを読み込まずに面を閉じてその節へ移る */
function Evidence({
  evidence: { where, link, text },
  onChoose,
}: {
  evidence: EvidenceView;
  onChoose: (anchor: string) => void;
}) {
  const choose = (event: ReactMouseEvent, anchor: string) => {
    if (!opensInThisTab(event)) return;
    event.preventDefault();
    onChoose(anchor);
  };
  const linkClass = `${authorLink} w-fit underline`;
  return (
    <div className="grid min-w-0 gap-0.5 border-l-2 border-border pl-3 text-meta text-muted">
      {link === null ? (
        where && <span>{where}</span>
      ) : link.kind === 'here' ? (
        <a
          href={`#${link.anchor}`}
          onClick={(event) => choose(event, link.anchor)}
          className={linkClass}
        >
          {where}
        </a>
      ) : (
        <a href={link.href} className={linkClass}>
          {where}
        </a>
      )}
      {text && <p className="m-0 wrap-anywhere">{text}</p>}
    </div>
  );
}
