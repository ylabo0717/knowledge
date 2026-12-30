'use client';

import {
  NOTE_TAG_MAX_LENGTH,
  OWN_EXPORT_SELECTION_MAX,
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_TERMS_MAX,
} from '@knowledge/contract';
import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { Fragment, useId, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Field, FieldLabel } from '../../components/ui/field';
import { DownloadIcon, XIcon } from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { Radio, RadioGroup } from '../../components/ui/radio';
import { Select } from '../../components/ui/select';
import { API_PREFIX, browserApi, type OwnNote } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { draftHeading } from '../../lib/draft-display';
import {
  changedSelections,
  downloadFailure,
  type ExportScope,
  exportFilters,
  exportStates,
  missingSelections,
  recheckMarks,
  rereadSelection,
  resolvePreview,
  type SelectionPreview,
} from '../../lib/export-selection';
import { refusedText } from '../../lib/note-display';
import { ownNoteLabels } from '../../lib/own-notes';
import { DEFAULT_TEXT_MATCH } from '../../lib/text-search';
import { useNoteWords } from '../../lib/use-note-words';
import { ClientForm } from '../client-form';
import { Failure } from '../failure-message';
import { actions, badge, hint } from '../styles';

export function DownloadNotes() {
  const t = useTranslations('DownloadNotes');
  const target = useId();
  const submitted = useRef<ExportScope | null>(null);
  const [failed, setFailed] = useState<ExportScope | null>(null);
  return (
    <>
      {/* 未保存の入力がある画面を離れず、大きな ZIP もメモリーに溜めず保存する。
        成功時は attachment なので枠は移動しない。送信後に文書が読み込まれたら失敗。 */}
      <iframe
        hidden
        name={target}
        title={t('title')}
        onLoad={() => {
          if (submitted.current) setFailed(submitted.current);
          submitted.current = null;
        }}
      />
      <Dialog
        onOpenChange={() => {
          submitted.current = null;
          setFailed(null);
        }}
      >
        <DialogTrigger size="small">
          <DownloadIcon />
          {t('title')}
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>{t('title')}</DialogTitle>
          <DownloadForm
            target={target}
            failed={failed}
            onReload={() => setFailed((scope) => (scope === 'selected' ? null : scope))}
            onSubmit={(scope) => {
              submitted.current = scope;
              setFailed(null);
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

const allNotes = exportFilters('all', '', '');

function DownloadForm({
  target,
  failed,
  onReload,
  onSubmit,
}: {
  target: string;
  failed: ExportScope | null;
  onReload: () => void;
  onSubmit: (scope: ExportScope) => void;
}) {
  const t = useTranslations('DownloadNotes');
  const labels = useTranslations('OwnNotes');
  const search = useTranslations('Search');
  const words = useNoteWords();
  const errorMessage = useApiErrorMessage();
  const [mode, setMode] = useState<ExportScope>('all');
  const [reset, setReset] = useState(0);
  const [filterError, setFilterError] = useState<string>();
  const [filters, setFilters] = useState(allNotes);
  const [chosen, setChosen] = useState(new Map<string, OwnNote>());
  const selected = new Map([...chosen].map(([id, note]) => [id, note.version]));

  const [changed, setChanged] = useState(new Set<string>());
  const [notes, setNotes] = useState(new Map<string, OwnNote>());
  const [cursor, setCursor] = useState<string | null>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; restart: boolean } | null>(null);
  const [unseen, setUnseen] = useState<Pick<OwnNote, 'id' | 'title'>[]>([]);
  const [preview, setPreview] = useState<SelectionPreview | null>(null);
  const failure = downloadFailure(mode, failed);
  const choosing = mode === 'selected';
  const outside = [...chosen.values()].filter((note) => !notes.has(note.id));
  const filtered = filters.state !== 'all' || filters.q || filters.tag;
  const full = selected.size >= OWN_EXPORT_SELECTION_MAX;

  async function togglePreview(note: OwnNote) {
    if (preview?.id === note.id) {
      setPreview(null);
      return;
    }
    const request = { id: note.id, version: note.version };
    setPreview(request);
    const { data } = await safe(browserApi.notes.getDraft({ id: note.id }));
    setPreview((current) => resolvePreview(current, request, data));
  }

  async function load(action: 'more' | 'reload' | typeof filters = 'more') {
    if (loading || (action === 'more' && cursor === null)) return;
    // 選び直しでは絞り込みを外す。条件に合わないだけの原稿を削除済みとみなさない。
    const restart = action === 'reload';
    const query = action === 'more' ? filters : action === 'reload' ? allNotes : action;
    if (typeof action !== 'string') {
      const reason = action.q && refusedText(action.q, DEFAULT_TEXT_MATCH);
      if (reason) {
        setFilterError(
          reason === 'tooLong'
            ? search('tooLong', { max: SEARCH_QUERY_MAX_LENGTH })
            : t('reduce', { count: SEARCH_TERMS_MAX }),
        );
        return;
      }
      // 前の条件で続きや再試行を読み込む間は、まだ送っていない欄のエラーを残す。
      setFilterError(undefined);
      setFilters(query);
      setNotes(new Map());
      setCursor(undefined);
    }
    setPreview(null);
    setLoading(true);
    setError(null);
    const read = (cursor: string | undefined) =>
      browserApi.me.notes.list({ ...query, match: DEFAULT_TEXT_MATCH, cursor });
    const result = await safe(
      restart
        ? rereadSelection([...selected.keys(), ...changed], read)
        : read(action === 'more' ? (cursor ?? undefined) : undefined).then((page) => ({
            ...page,
            missing: [],
          })),
    );
    setLoading(false);
    if (result.error !== null) {
      setError({ message: errorMessage(result.error, t('failed')), restart });
      return;
    }
    const stale = changedSelections(selected, result.data.notes);
    const { missing } = result.data;
    if (restart) {
      setReset((n) => n + 1);
      setFilterError(undefined);
      setFilters(allNotes);
      setUnseen(missingSelections(missing, selected, chosen));
      onReload();
    }
    if (stale.length || missing.length) {
      setChanged(recheckMarks(changed, selected, stale, missing));
      setChosen((previous) => {
        const remaining = new Map(previous);
        for (const id of [...stale, ...missing]) remaining.delete(id);
        return remaining;
      });
    }
    const next = action === 'more' ? new Map(notes) : new Map<string, OwnNote>();
    for (const note of result.data.notes) next.set(note.id, note);
    setNotes(next);
    setCursor(result.data.nextCursor);
  }

  function toggle(note: OwnNote, checked: boolean) {
    const { id } = note;
    const next = new Map(chosen);
    if (checked) {
      next.set(id, note);
      const remaining = new Set(changed);
      remaining.delete(id);
      setChanged(remaining);
    } else next.delete(id);
    setChosen(next);
  }

  return (
    <>
      <div className="grid content-start gap-3 overflow-y-auto overscroll-contain p-0.5">
        <DialogDescription>{t('guide')}</DialogDescription>
        <RadioGroup
          aria-label={t('scope')}
          value={mode}
          className="flex flex-wrap gap-x-5 gap-y-2"
          onValueChange={(next) => {
            if (next === null) return;
            setPreview(null);
            setFilterError(undefined);
            setMode(next);
            if (next === 'selected' && cursor === undefined) void load();
          }}
        >
          <Radio value="all" className="flex items-center gap-1">
            {t('all')}
          </Radio>
          <Radio value="selected" className="flex items-center gap-1">
            {t('selected')}
          </Radio>
        </RadioGroup>
        <p className={`${hint} m-0`}>{t('scopeGuide')}</p>
        {choosing && (
          <>
            <ClientForm
              aria-label={t('filter')}
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void load(
                  exportFilters(
                    String(data.get('state') ?? ''),
                    String(data.get('q') ?? ''),
                    String(data.get('tag') ?? ''),
                  ),
                );
              }}
            >
              {/* 条件を外した後も、押したボタンに焦点が残るように入力欄だけを作り直す。 */}
              <Fragment key={reset}>
                <Field>
                  <FieldLabel>{t('query')}</FieldLabel>
                  <Input
                    name="q"
                    defaultValue={filters.q}
                    maxLength={SEARCH_QUERY_MAX_LENGTH}
                    className="min-w-0"
                  />
                </Field>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>{t('tag')}</FieldLabel>
                    <Input
                      name="tag"
                      defaultValue={filters.tag}
                      maxLength={NOTE_TAG_MAX_LENGTH}
                      className="min-w-0"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>{t('state')}</FieldLabel>
                    <Select
                      name="state"
                      defaultValue={filters.state}
                      items={exportStates.map((value) => ({
                        value,
                        label: labels(`state.${value}`),
                      }))}
                    />
                  </Field>
                </div>
              </Fragment>
              {filterError && <Failure className="m-0">{filterError}</Failure>}
              <div className={actions}>
                <Button size="small" type="submit" disabled={loading}>
                  {t('filter')}
                </Button>
                <Button
                  size="small"
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setReset((n) => n + 1);
                    void load(allNotes);
                  }}
                >
                  {t('clear')}
                </Button>
              </div>
            </ClientForm>
            {outside.length > 0 && (
              <div className="grid gap-1">
                <p className="m-0 text-meta">{t('outside')}</p>
                {outside.map((note) => (
                  <Checkbox
                    key={note.id}
                    checked
                    disabled={loading}
                    onCheckedChange={() => toggle(note, false)}
                  >
                    <span className="wrap-anywhere">
                      {words.displayTitle(note.title)} ({t('shortId', { id: note.id.slice(-8) })})
                    </span>
                  </Checkbox>
                ))}
              </div>
            )}
            {notes.size > 0 && (
              <ul className="m-0 list-none divide-y divide-border rounded-card border border-border px-3">
                {[...notes.values()].map((note) => (
                  <li key={note.id} className="py-2">
                    <Checkbox
                      checked={selected.has(note.id)}
                      disabled={loading || (full && !selected.has(note.id))}
                      onCheckedChange={(checked) => toggle(note, checked)}
                    >
                      <span className="grid min-w-0 gap-1">
                        <span className="wrap-anywhere font-semibold">
                          {draftHeading(note, words).text}
                        </span>
                        {note.tags.length > 0 && (
                          <span className="flex flex-wrap gap-1 wrap-anywhere">
                            {note.tags.map((tag) => (
                              <span key={tag} className={badge}>
                                #{tag}
                              </span>
                            ))}
                          </span>
                        )}
                        {note.opening && <span className={`${hint} truncate`}>{note.opening}</span>}
                        <span className={`${hint} flex flex-wrap items-center gap-2`}>
                          {changed.has(note.id) && <span className={badge}>{t('changed')}</span>}
                          <time dateTime={note.updatedAt}>
                            {words.formatDateTime(note.updatedAt)}
                          </time>
                          <span className="font-mono">
                            {t('shortId', { id: note.id.slice(-8) })}
                          </span>
                          {ownNoteLabels(note, labels).map((label) => (
                            <span className={badge} key={label}>
                              {label}
                            </span>
                          ))}
                          {note.publishedRevision === null && (
                            <span className={badge}>{labels('state.unpublished')}</span>
                          )}
                        </span>
                      </span>
                    </Checkbox>
                    <Button
                      size="small"
                      tone="ghost"
                      disabled={loading}
                      aria-expanded={preview?.id === note.id}
                      onClick={() => void togglePreview(note)}
                    >
                      {t(preview?.id === note.id ? 'closePreview' : 'preview')}
                    </Button>
                    {preview?.id === note.id &&
                      (preview.text === undefined ? (
                        <p role="status">{t('loading')}</p>
                      ) : preview.text === null ? (
                        <Failure>{t('previewFailed')}</Failure>
                      ) : (
                        <p className="m-0 max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere text-meta">
                          {preview.text || t('emptyBody')}
                        </p>
                      ))}
                  </li>
                ))}
              </ul>
            )}
            {error !== null && <Failure className="m-0">{error.message}</Failure>}
            {cursor !== null && !error?.restart ? (
              <Button size="small" disabled={loading} onClick={() => load()}>
                {t(loading ? 'loading' : error ? 'retry' : 'more')}
              </Button>
            ) : (
              !error &&
              notes.size === 0 && (
                <p role="status" className="m-0">
                  {filtered ? labels('noMatch') : t('empty')}
                </p>
              )
            )}
          </>
        )}
      </div>
      {choosing && unseen.length > 0 && (
        <div role="alert" className="max-h-28 overflow-y-auto wrap-anywhere text-danger">
          {t('missing', { count: unseen.length })}
          <ul className="m-0">
            {unseen.map(({ id, title }) => (
              <li key={id}>
                {words.displayTitle(title)} ({t('shortId', { id: id.slice(-8) })})
              </li>
            ))}
          </ul>
        </div>
      )}
      {failure && <Failure className="m-0">{t(failure)}</Failure>}
      {(failure || unseen.length > 0 || preview?.text === null || error?.restart) && choosing && (
        <Button size="small" disabled={loading} onClick={() => load('reload')}>
          {t('reload')}
        </Button>
      )}
      <form
        method="post"
        target={target}
        onSubmit={() => {
          setPreview(null);
          onSubmit(mode);
        }}
        action={`${API_PREFIX}/me/notes.zip`}
        className={`${actions} items-center justify-end`}
      >
        <input type="hidden" name="mode" value={mode} />
        {choosing &&
          [...selected].map(([id, version]) => (
            <Fragment key={id}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="version" value={version} />
            </Fragment>
          ))}
        {choosing && (
          <span role="status" className="mr-auto text-meta">
            {t(full ? 'limit' : 'count', { count: selected.size })}
          </span>
        )}
        <DialogClose type="button">
          <XIcon />
          {t('cancel')}
        </DialogClose>
        <Button
          type="submit"
          tone="primary"
          disabled={choosing && (loading || selected.size === 0)}
        >
          <DownloadIcon />
          {t('download')}
        </Button>
      </form>
    </>
  );
}
