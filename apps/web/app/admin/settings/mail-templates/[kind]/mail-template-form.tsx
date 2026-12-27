'use client';

import { locale as localeSchema, mailTextsInput } from '@knowledge/contract';
import { isDefinedError, type ORPCError } from '@orpc/client';
import { type Locale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../../../../../components/ui/button';
import { Field, FieldLabel } from '../../../../../components/ui/field';
import { EyeIcon, UndoIcon } from '../../../../../components/ui/icons';
import { Input } from '../../../../../components/ui/input';
import { Textarea } from '../../../../../components/ui/textarea';
import {
  browserApi,
  type MailTemplate,
  type MailTemplateProblem,
  type MailTexts,
} from '../../../../../lib/api';
import { type ApiErrorMessage, useApiErrorMessage } from '../../../../../lib/api-error-message';
import { UnsavedMark } from '../../../../../lib/unsaved-mark';
import { useConfirmLeave } from '../../../../../lib/use-confirm-leave';
import { Failure } from '../../../../failure-message';
import { card, hint } from '../../../../styles';
import { SettingsFrame } from '../../settings-frame';

const locales = localeSchema.options;

/** 欄を読んだ文面か、直し方 */
type Written = { settings: MailTexts } | { error: string };

const keyOf = ({ ja, en }: MailTexts) => JSON.stringify([ja.subject, ja.text, en.subject, en.text]);

/** 文面の中での書き方 */
const placeholder = (name: string) => `{{${name}}}`;

/** 文面の書き方が正しくなくて断られたのなら、その誤り */
const problemOf = (error: unknown): MailTemplateProblem | null =>
  isDefinedError(error) && (error as ORPCError<string, unknown>).code === 'MAIL_TEMPLATE_INVALID'
    ? (error as ORPCError<string, MailTemplateProblem>).data
    : null;

/** メール 1 種類の文面のフォーム。日本語と英語をまとめて保存する */
export function MailTemplateForm({ initial }: { initial: MailTemplate }) {
  const t = useTranslations('MailTemplates');
  const errorMessage = useApiErrorMessage();
  /** 初期の文面に戻した回数。戻すたびに、初期の文面を入れて欄を作り直す */
  const [resets, setResets] = useState(0);
  const [saved, setSaved] = useState(keyOf(initial));
  const [written, setWritten] = useState<string | null>(keyOf(initial));
  const changed = written !== saved;
  useConfirmLeave(() => (changed ? t('leave') : null));
  const texts = resets === 0 ? initial : initial.defaults;

  const read = (data: FormData): Written => {
    const written = (locale: Locale) => ({
      subject: String(data.get(`${locale}.subject`) ?? ''),
      text: String(data.get(`${locale}.text`) ?? ''),
    });
    const { data: settings, error } = mailTextsInput.safeParse({
      ja: written('ja'),
      en: written('en'),
    });
    if (settings) return { settings };
    const issue = error.issues[0];
    const locale = issue?.path[0] === 'en' ? 'en' : 'ja';
    const field = issue?.path[1] === 'text' ? 'text' : 'subject';
    return {
      error: t(issue?.code === 'too_big' ? 'tooLong' : 'empty', {
        field: t(`field.${locale}.${field}`),
      }),
    };
  };

  /** 断られたわけが文面の書き方なら、どこの何を直すかを書く */
  const failureText: ApiErrorMessage = (error, fallback) => {
    const problem = problemOf(error);
    if (problem === null) return errorMessage(error, fallback);
    const { locale, reason, name } = problem;
    return t(`invalid.${reason}`, {
      subject: t(`field.${locale}.subject`),
      text: t(`field.${locale}.text`),
      name: placeholder(name),
    });
  };

  return (
    <SettingsFrame<MailTexts, MailTemplate>
      initial={initial}
      update={async ({ ja, en, base }) => {
        const latest = await browserApi.admin.mailTemplates.update({
          kind: initial.kind,
          ja,
          en,
          base,
        });
        setSaved(keyOf(latest));
        return latest;
      }}
      keyOf={keyOf}
      read={read}
      failureText={failureText}
      wide
      describe={(latest) =>
        locales.flatMap((locale) => [
          { label: t(`field.${locale}.subject`), value: latest[locale].subject },
          { label: t(`field.${locale}.text`), value: latest[locale].text },
        ])
      }
      confirm={t('confirm', { kind: t(`kind.${initial.kind}.name`) })}
    >
      {(edited) => (
        <>
          {initial.textVariables.length > 0 && <Variables template={initial} />}
          {changed && <UnsavedMark />}
          <div
            className="contents"
            onInput={(event) => {
              const form = event.currentTarget.closest('form');
              if (!form) return;
              const result = read(new FormData(form));
              setWritten('settings' in result ? keyOf(result.settings) : null);
            }}
          >
            {locales.map((locale) => (
              <TextFields key={`${locale}${resets}`} locale={locale} initial={texts[locale]} />
            ))}
          </div>
          <div>
            <Button
              type="button"
              onClick={() => {
                setResets((n) => n + 1);
                setWritten(keyOf(initial.defaults));
                edited();
              }}
            >
              <UndoIcon />
              {t('reset')}
            </Button>
          </div>
          <p className={`${hint} m-0`}>{t('resetGuide')}</p>
          <Preview
            read={read}
            load={(texts) =>
              browserApi.admin.mailTemplates.preview({ ...texts, kind: initial.kind })
            }
            failureText={failureText}
          />
        </>
      )}
    </SettingsFrame>
  );
}

/** 文面で使える {{名前}} と、その説明 */
function Variables({ template }: { template: MailTemplate }) {
  const t = useTranslations('MailTemplates');
  const tVariable = useTranslations('MailTemplates.variable');
  return (
    <section aria-labelledby="variables">
      <h2 id="variables" className="mt-0">
        {t('variables')}
      </h2>
      <p className={`${hint} m-0`}>{t('variablesGuide')}</p>
      <dl className="m-0 mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-4">
        {template.textVariables.map((name) => (
          <div key={name} className="contents">
            <dt>
              <code>{placeholder(name)}</code>
            </dt>
            <dd className={`${hint} m-0`}>
              {[
                tVariable(name as Parameters<typeof tVariable>[0]),
                !template.subjectVariables.includes(name) && t('textOnly'),
                template.requiredVariables.includes(name) && t('required'),
              ]
                .filter((text) => text !== false)
                .map((text) => (
                  <span key={text} className="mr-2 inline-block">
                    {text}
                  </span>
                ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** 件名と本文の欄 */
function TextFields({ locale, initial }: { locale: Locale; initial: MailTexts['ja'] }) {
  const t = useTranslations('MailTemplates');
  return (
    <>
      <Field>
        <FieldLabel>{t(`field.${locale}.subject`)}</FieldLabel>
        <Input
          name={`${locale}.subject`}
          lang={locale}
          defaultValue={initial.subject}
          autoComplete="off"
        />
      </Field>
      <Field>
        <FieldLabel>{t(`field.${locale}.text`)}</FieldLabel>
        <Textarea name={`${locale}.text`} lang={locale} rows={12} defaultValue={initial.text} />
      </Field>
    </>
  );
}

/** 押したときに書いてある文面へ、見本の値を入れて見せる */
function Preview({
  read,
  load,
  failureText,
}: {
  read: (data: FormData) => Written;
  load: (texts: MailTexts) => Promise<MailTexts>;
  failureText: ApiErrorMessage;
}) {
  const t = useTranslations('MailTemplates');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mail, setMail] = useState<MailTexts | null>(null);

  async function preview(form: HTMLFormElement) {
    setError(null);
    const written = read(new FormData(form));
    if ('error' in written) {
      setMail(null);
      setError(written.error);
      return;
    }
    setPending(true);
    try {
      setMail(await load(written.settings));
    } catch (failure) {
      setMail(null);
      setError(failureText(failure, t('previewFailed')));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <div>
        <Button
          type="button"
          disabled={pending}
          onClick={(event) => {
            const form = event.currentTarget.closest('form');
            if (form) void preview(form);
          }}
        >
          <EyeIcon />
          {t('preview')}
        </Button>
      </div>
      {error && <Failure className="m-0">{error}</Failure>}
      {mail && (
        <section aria-labelledby="preview" className="grid grid-cols-1 gap-3">
          <h2 id="preview" className="m-0">
            {t('previewTitle')}
          </h2>
          <p role="status" className={`${hint} m-0`}>
            {t('previewGuide')}
          </p>
          {locales.map((locale) => (
            <div key={locale} lang={locale} className={card}>
              <p className="wrap-anywhere m-0 font-semibold">{mail[locale].subject}</p>
              <p className="wrap-anywhere mt-2 mb-0 whitespace-pre-wrap">{mail[locale].text}</p>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
