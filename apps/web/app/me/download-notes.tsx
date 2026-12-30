'use client';

import { OWN_EXPORT_SELECTION_MAX } from '@knowledge/contract';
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
import { DownloadIcon, XIcon } from '../../components/ui/icons';
import { Radio, RadioGroup } from '../../components/ui/radio';
import { API_PREFIX, browserApi, type OwnNote } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { draftHeading } from '../../lib/draft-display';
import {
  changedSelections,
  downloadFailure,
  type ExportScope,
  missingSelections,
  recheckMarks,
  rereadSelection,
  resolvePreview,
  type SelectionPreview,
} from '../../lib/export-selection';
import { ownNoteLabels } from '../../lib/own-notes';
import { DEFAULT_TEXT_MATCH } from '../../lib/text-search';
import { useNoteWords } from '../../lib/use-note-words';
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
  const words = useNoteWords();
  const errorMessage = useApiErrorMessage();
  const [mode, setMode] = useState<ExportScope>('all');
  const [selected, setSelected] = useState(new Map<string, number>());
  const [changed, setChanged] = useState(new Set<string>());
  const [notes, setNotes] = useState(new Map<string, OwnNote>());
  const [cursor, setCursor] = useState<string | null>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; restart: boolean } | null>(null);
  const [unseen, setUnseen] = useState<Pick<OwnNote, 'id' | 'title'>[]>([]);
  const [preview, setPreview] = useState<SelectionPreview | null>(null);
  const failure = downloadFailure(mode, failed);
  const choosing = mode === 'selected';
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

  async function load(restart = false) {
    if (loading || (!restart && cursor === null)) return;
    setPreview(null);
    setLoading(true);
    setError(null);
    const read = (cursor: string | undefined) =>
      browserApi.me.notes.list({ state: 'all', match: DEFAULT_TEXT_MATCH, cursor });
    const result = await safe(
      restart
        ? rereadSelection([...selected.keys(), ...changed], read)
        : read(cursor ?? undefined).then((page) => ({ ...page, missing: [] })),
    );
    setLoading(false);
    if (result.error !== null) {
      setError({ message: errorMessage(result.error, t('failed')), restart });
      return;
    }
    const stale = changedSelections(selected, result.data.notes);
    const { missing } = result.data;
    if (restart) {
      setUnseen(missingSelections(missing, selected, notes));
      onReload();
    }
    if (stale.length || missing.length) {
      setChanged(recheckMarks(changed, selected, stale, missing));
      setSelected((previous) => {
        const remaining = new Map(previous);
        for (const id of [...stale, ...missing]) remaining.delete(id);
        return remaining;
      });
    }
    const next = restart ? new Map<string, OwnNote>() : new Map(notes);
    for (const note of result.data.notes) next.set(note.id, note);
    setNotes(next);
    setCursor(result.data.nextCursor);
  }

  function toggle({ id, version }: OwnNote, checked: boolean) {
    const next = new Map(selected);
    if (checked) {
      next.set(id, version);
      const remaining = new Set(changed);
      remaining.delete(id);
      setChanged(remaining);
    } else next.delete(id);
    setSelected(next);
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
                  {t('empty')}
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
        <Button size="small" disabled={loading} onClick={() => load(true)}>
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
