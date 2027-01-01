'use client';

import { locale as localeSchema, siteGuideInput } from '@knowledge/contract';
import { isDefinedError, type ORPCError } from '@orpc/client';
import Link from 'next/link';
import { type Locale, useLocale, useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Button } from '../../../../components/ui/button';
import { UndoIcon } from '../../../../components/ui/icons';
import { Input } from '../../../../components/ui/input';
import { Tabs, TabsList, TabsTab } from '../../../../components/ui/tabs';
import {
  browserApi,
  type EditorMode,
  type SiteGuideMarkdown,
  type SiteGuideSettings,
} from '../../../../lib/api';
import { type ApiErrorMessage, useApiErrorMessage } from '../../../../lib/api-error-message';
import { attachmentsSettled, type WaitingAttachments } from '../../../../lib/autosave';
import { startHereIn, startHerePath } from '../../../../lib/start-here';
import { UnsavedMark } from '../../../../lib/unsaved-mark';
import { useNoteWords } from '../../../../lib/use-note-words';
import { MarkdownEditor } from '../../../notes/markdown-editor';
import { NoteBody } from '../../../notes/note-body';
import { RowItem } from '../../../settings/row-item';
import { hint, textLink } from '../../../styles';
import { useDraftLeave } from '../settings-draft';
import { SettingsFrame } from '../settings-frame';

const locales = localeSchema.options;

const keyOf = ({ ja, en, startHere }: SiteGuideMarkdown) =>
  JSON.stringify([ja, en, startHere?.kind, startHere?.id]);

const pathOf = (startHere: SiteGuideMarkdown['startHere']) =>
  startHere ? startHerePath(startHere) : '';

/** 案内を書く人。エディターの表示方式と、画像でないファイルの上限（MiB）も渡す */
interface Writer {
  userId: string;
  editorMode: EditorMode;
  fileMaxMib: number;
}

const SETTLED: WaitingAttachments = { uploading: 0, failed: 0 };

/** 「このサイトについて」の案内のフォーム。日本語と英語を切り替えて書き、まとめて保存する */
export function SiteGuideForm({ initial, writer }: { initial: SiteGuideSettings; writer: Writer }) {
  const t = useTranslations('SiteGuideForm');
  const errorMessage = useApiErrorMessage();
  const { displayTitle } = useNoteWords();
  const [locale, setLocale] = useState<Locale>(useLocale());
  const [texts, setTexts] = useState({ ja: initial.ja, en: initial.en });
  /** 使い始めた人に出すノートか本の URL */
  const [start, setStart] = useState(pathOf(initial.startHere));
  const startHere = startHereIn(start);
  const [saved, setSaved] = useState(initial);
  const [attachments, setAttachments] = useState({ ja: SETTLED, en: SETTLED });
  /** 初期の文面に戻した回数。戻すたびに、初期の文面を入れて欄を作り直す */
  const [resets, setResets] = useState({ ja: 0, en: 0 });
  const waiting = (l: Locale) => !attachmentsSettled(attachments[l]);

  const read = (data: FormData): { settings: SiteGuideMarkdown } | { error: string } => {
    const unsettled = locales.find(waiting);
    if (unsettled !== undefined) {
      setLocale(unsettled);
      return { error: t(attachments[unsettled].uploading > 0 ? 'uploading' : 'uploadFailed') };
    }
    if (startHere === undefined) return { error: t('startInvalid') };
    const { data: settings, error } = siteGuideInput.safeParse({
      ja: data.get('ja'),
      en: data.get('en'),
      startHere,
    });
    if (settings) return { settings };
    const empty = error.issues[0]?.path[0] === 'en' ? 'en' : 'ja';
    setLocale(empty);
    return { error: t('empty', { label: t(`body.${empty}`) }) };
  };

  /** 変換できずに断られたわけ。ノートの公開の文（ノートを分ける）は、1 つしかない案内に当てはまらない */
  const failureText: ApiErrorMessage = (error, fallback) =>
    isDefinedError(error) && (error as ORPCError<string, unknown>).code === 'BODY_TOO_COMPLEX'
      ? t('tooComplex')
      : errorMessage(error, fallback);

  const changed =
    startHere === undefined ||
    keyOf({ ...texts, startHere }) !== keyOf(saved) ||
    locales.some(waiting);
  useDraftLeave(changed, t('leave'));
  return (
    <SettingsFrame<SiteGuideMarkdown, SiteGuideSettings>
      initial={initial}
      update={async (input) => {
        const guide = await browserApi.admin.siteGuide.update(input);
        setSaved(guide);
        return guide;
      }}
      onConflict={setSaved}
      keyOf={keyOf}
      read={read}
      failureText={failureText}
      wide
      describe={(latest) => [
        ...locales.map((l) => ({ label: t(`body.${l}`), value: latest[l] })),
        {
          label: t('start'),
          value:
            latest.startHereTitle === null
              ? pathOf(latest.startHere) || t('startNone')
              : displayTitle(latest.startHereTitle),
        },
      ]}
      confirm={t('confirm')}
    >
      {(edited) => (
        <>
          {changed && <UnsavedMark />}
          <Tabs value={locale} onValueChange={(next) => next !== null && setLocale(next)}>
            <TabsList aria-label={t('language')}>
              {locales.map((l) => (
                <TabsTab key={l} value={l}>
                  {t(`name.${l}`)}
                </TabsTab>
              ))}
            </TabsList>
          </Tabs>
          {locales.map((l) => (
            // アップロード中の欄や書きかけの履歴をなくさないよう、出していない言語の欄も残す
            <div key={l} hidden={l !== locale}>
              <input type="hidden" name={l} value={texts[l]} />
              <GuideBody
                key={resets[l]}
                label={t(`body.${l}`)}
                markdown={texts[l]}
                hidden={l !== locale}
                writer={writer}
                uploading={attachments[l].uploading}
                onChange={(text) => {
                  setTexts((now) => ({ ...now, [l]: text }));
                  edited();
                }}
                onUploadsChange={(next) => setAttachments((now) => ({ ...now, [l]: next }))}
              />
            </div>
          ))}
          <div>
            <Button
              type="button"
              disabled={waiting(locale) || texts[locale] === initial.defaults[locale]}
              onClick={() => {
                setTexts((now) => ({ ...now, [locale]: initial.defaults[locale] }));
                setResets((now) => ({ ...now, [locale]: now[locale] + 1 }));
                edited();
              }}
            >
              <UndoIcon />
              {t('reset')}
            </Button>
          </div>
          <p className={`${hint} m-0`}>{t('resetGuide')}</p>
          <RowItem
            label={t('start')}
            help={t('startHelp')}
            guide={
              startHere &&
              pathOf(startHere) === pathOf(saved.startHere) &&
              (saved.startHereTitle === null ? (
                t('startMissing')
              ) : (
                <Link href={pathOf(saved.startHere)} className={textLink}>
                  {displayTitle(saved.startHereTitle)}
                </Link>
              ))
            }
          >
            <Input
              name="startHere"
              value={start}
              onValueChange={setStart}
              placeholder={t('startExample')}
            />
          </RowItem>
        </>
      )}
    </SettingsFrame>
  );
}

/** 1 つの言語の本文の欄。ノートと同じエディターとプレビューで書く */
function GuideBody({
  label,
  markdown,
  hidden,
  writer,
  uploading,
  onChange,
  onUploadsChange,
}: {
  label: string;
  markdown: string;
  hidden: boolean;
  writer: Writer;
  uploading: number;
  onChange: (text: string) => void;
  onUploadsChange: (attachments: WaitingAttachments) => void;
}) {
  const editorArea = useRef<HTMLDivElement>(null);
  // もう一方の言語のプレビューと、見出しや脚注の id を重ねない
  const previewIdPrefix = `guide-preview-${useId().replace(/[^A-Za-z0-9]/g, '')}-`;
  return (
    <NoteBody
      label={label}
      previewIdPrefix={previewIdPrefix}
      publicLinks
      userId={writer.userId}
      markdown={markdown}
      editorArea={editorArea}
      uploading={uploading}
      sideBySide={false}
    >
      <div ref={editorArea} className="contents">
        <MarkdownEditor
          ref={null}
          writer={writer.userId}
          fileMaxMib={writer.fileMaxMib}
          label={label}
          initialDoc={markdown}
          mode={writer.editorMode}
          hidden={hidden}
          readOnly={false}
          onChange={onChange}
          onUploadsChange={onUploadsChange}
        />
      </div>
    </NoteBody>
  );
}
