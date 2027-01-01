'use client';

import {
  RELATION_CONDITION_MAX_LENGTH,
  RELATION_EVIDENCE_MAX_LENGTH,
  relationKind,
} from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';
import type { NewRelation, SearchResult } from '../../lib/api';
import { useNoteWords } from '../../lib/use-note-words';
import { ClientForm } from '../client-form';
import { NoteFinder, numberedTitle, SelectionLink } from '../note-finder';

/** 付ける関係の、書きかけの内容 */
export interface RelationInput {
  note: SearchResult | null;
  kind: NewRelation['kind'];
  condition: string;
  /** このノートと相手のノートの、根拠の文 */
  here: string;
  other: string;
}

/** 送る内容。根拠の節は、文のあるところにする。相手を選んでいなければ null */
export const relationOf = ({
  note,
  kind,
  condition,
  here,
  other,
}: RelationInput): NewRelation | null =>
  note && {
    kind,
    condition: condition.trim() === '' ? null : condition,
    source: { evidence: here },
    target: { noteId: note.id, revision: note.revision, evidence: other },
  };

/** 関係を付けるフォーム。送るボタンはダイアログの下の段に置くので、id で結ぶ */
export function RelationForm({
  id,
  noteId,
  input,
  onChange,
  onSubmit,
}: {
  id: string;
  /** 関係を付けるノート。相手の候補に出さない */
  noteId: string;
  input: RelationInput;
  onChange: (input: RelationInput) => void;
  onSubmit: () => void;
}) {
  const t = useTranslations('Relations');
  const tKind = useTranslations('Publish.relations.kind');
  const { displayTitle } = useNoteWords();
  const { note, kind } = input;
  // 開いたとき、相手を選んだとき、選び直すときは、押したものが画面から消えるので、相手の欄にフォーカスを移す
  const noteField = useRef<HTMLDivElement>(null);
  const chosen = note !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 欄とボタンが入れ替わったときにも移す
  useEffect(() => {
    noteField.current?.querySelector<HTMLElement>('input, button')?.focus();
  }, [chosen]);
  const change = (changes: Partial<RelationInput>) => onChange({ ...input, ...changes });
  return (
    <ClientForm
      id={id}
      className="grid min-h-0 content-start gap-4 overflow-y-auto overscroll-contain -mx-1 p-1"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div ref={noteField} className="grid gap-1">
        <span>{t('note')}</span>
        {note ? (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="wrap-anywhere min-w-0">
              <SelectionLink note={note} title={numberedTitle(note, displayTitle)} />
            </span>
            <Button size="small" onClick={() => change({ note: null })}>
              {t('changeNote')}
            </Button>
          </div>
        ) : (
          <NoteFinder
            label={t('note')}
            placeholder={t('findNote')}
            excluded={new Set([noteId])}
            onChoose={(found) => change({ note: found })}
          />
        )}
      </div>
      <Field>
        <FieldLabel>{t('kind')}</FieldLabel>
        <Select
          value={kind}
          onValueChange={(next) => change({ kind: next })}
          items={relationKind.options.map((value) => ({
            value,
            label: tKind(value, { note: t('otherNote') }),
          }))}
        />
      </Field>
      <Field>
        <FieldLabel>{t('condition', { kind })}</FieldLabel>
        <Input
          value={input.condition}
          onValueChange={(condition) => change({ condition })}
          required={kind === 'exception_to'}
          maxLength={RELATION_CONDITION_MAX_LENGTH}
        />
      </Field>
      {(['here', 'other'] as const).map((side) => (
        <Field key={side}>
          <FieldLabel>{t(side)}</FieldLabel>
          <Textarea
            value={input[side]}
            onValueChange={(text) => change({ [side]: text })}
            required
            rows={2}
            maxLength={RELATION_EVIDENCE_MAX_LENGTH}
            placeholder={t('paste')}
          />
        </Field>
      ))}
    </ClientForm>
  );
}
