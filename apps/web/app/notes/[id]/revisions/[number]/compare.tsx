import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '../../../../../components/ui/button';
import { Field, FieldLabel } from '../../../../../components/ui/field';
import { CompareIcon } from '../../../../../components/ui/icons';
import { Select } from '../../../../../components/ui/select';
import type { DiffLine, NoteDraft, RevisionSummary } from '../../../../../lib/api';
import { closedOf } from '../../../../../lib/note-display';
import { unlinedChanges } from '../../../../../lib/revision-diff';
import { revisionAiLabel, revisionsInRange } from '../../../../../lib/revision-display';
import { revisionTextPath } from '../../../../../lib/section-link';
import { useNoteWords } from '../../../../../lib/use-note-words';
import { actionLink, aiBadge, hint, notice } from '../../../../styles';
import { RevisionMeta } from '../revision-meta';

/**
 * 版の画面の差分で、比べている 2 つの版（比較元と比較先）を並べる。どちらも版の題・きっかけ・日時・公開中・AI の印を出し、
 * 前の版からの文字数は比べた差と取り違えないよう出さない。間に版があれば、差分にまとめた版とその AI の印も出す
 */
export function ComparedRevisions({
  revisions,
  base,
  number,
  publishedRevision,
  visibility,
}: {
  revisions: RevisionSummary[];
  base: number;
  number: number;
  publishedRevision: number | null;
  visibility: NoteDraft['visibility'] | undefined;
}) {
  const t = useTranslations('Revisions');
  const { displayTitle } = useNoteWords();
  const from = revisions.find((r) => r.number === base);
  const to = revisions.find((r) => r.number === number);
  if (from === undefined || to === undefined) return null;
  const included = revisionsInRange(revisions, base, number);
  return (
    <section aria-label={t('compared')} className="my-4 grid gap-2">
      <dl className="m-0 grid gap-2">
        {[
          { label: t('from'), revision: from },
          { label: t('to'), revision: to },
        ].map(({ label, revision }) => (
          <div key={label}>
            <dt className="font-semibold">{label}</dt>
            <dd className="m-0">
              <span className="font-semibold">{t('number', { number: revision.number })}</span>
              <span className="ml-2 wrap-anywhere">{displayTitle(revision.title)}</span>
              <RevisionMeta
                revision={revision}
                published={revision.number === publishedRevision}
                visibility={visibility}
                counts={false}
              />
            </dd>
          </div>
        ))}
      </dl>
      {included.length > 1 && (
        <p className="m-0">
          {t('included', { base, number })}
          {included.toReversed().map((revision, i) => {
            const ai = revisionAiLabel(revision, t);
            return (
              <span key={revision.number}>
                {i > 0 && t('separator')}
                {t('number', { number: revision.number })}
                {ai && (
                  <span className={`ml-1 ${aiBadge}`} title={ai}>
                    AI
                  </span>
                )}
              </span>
            );
          })}
        </p>
      )}
      <p className={`m-0 ${hint}`}>{t('aiGuide')}</p>
    </section>
  );
}

/**
 * 比較元を選ぶ欄。選べるのはこの人がいま読める、この版より古い版だけ（版の履歴に並ぶ版）。
 * 前回読んだ版の記録がないときも、ここで読んだ覚えのある版を選べる。選べる版が 1 つしかなければ出さない
 */
export function BaseChooser({
  action,
  revisions,
  number,
  base,
}: {
  /** 選んだ版を ?from= に付けて開く、この版の差分の画面のパス */
  action: string;
  revisions: RevisionSummary[];
  number: number;
  base: number | null;
}) {
  const t = useTranslations('Revisions');
  const { formatDateTime } = useNoteWords();
  const older = revisions.filter((r) => r.number < number);
  if (older.length < 2) return null;
  const items = older.map((r) => ({
    value: String(r.number),
    label: t(r.authorType === 'agent' ? 'optionAi' : 'option', {
      number: r.number,
      date: formatDateTime(r.endedAt),
    }),
  }));
  return (
    <Form action={action} className="my-4 flex flex-wrap items-end gap-2">
      <Field>
        <FieldLabel>{t('chooseBase')}</FieldLabel>
        <Select name="from" defaultValue={String(base ?? older[0]?.number)} items={items} />
      </Field>
      <Button type="submit">
        <CompareIcon />
        {t('compare')}
      </Button>
    </Form>
  );
}

/** 色に頼らず、+ と − が何を表すかと、足した・消した行の数を文字で書く */
export function DiffLegend({
  lines,
  base,
  number,
}: {
  lines: DiffLine[];
  base: number;
  number: number;
}) {
  const t = useTranslations('Revisions');
  const inserted = lines.filter((line) => line.op === 'insert').length;
  const deleted = lines.filter((line) => line.op === 'delete').length;
  return <p className={hint}>{t('legend', { number, inserted, base, deleted })}</p>;
}

/**
 * 行の差分では違いが分からない図・表・添付が変わっていれば、比べている両方の版を開いて確かめるよう案内する。
 * 過去の版の図と添付は、いまの公開版で使っていなければ読めないので、開けるとは約束しない
 */
export function UnlinedNotice({
  id,
  lines,
  base,
  number,
  visibility,
}: {
  id: string;
  lines: DiffLine[];
  base: number;
  number: number;
  visibility: NoteDraft['visibility'] | undefined;
}) {
  const t = useTranslations('Revisions');
  const kinds = unlinedChanges(lines);
  if (kinds.length === 0) return null;
  const files = kinds.includes('figure') || kinds.includes('attachment');
  return (
    <div role="note" className={`${notice} grid gap-1`}>
      <p className="m-0">
        {t('unlined', {
          kinds: kinds
            .map((kind) => t(`kind.${kind}`))
            .reduce((first, second) => t('joinKinds', { first, second })),
        })}
      </p>
      <p className="m-0 flex flex-wrap gap-x-4">
        <Link href={revisionTextPath(id, base)} className={actionLink}>
          {t('fullFrom', { base })}
        </Link>
        <Link href={revisionTextPath(id, number)} className={actionLink}>
          {t('fullTo', { number })}
        </Link>
      </p>
      {files && <p className={`m-0 ${hint}`}>{t('oldFiles', closedOf(visibility))}</p>}
    </div>
  );
}
