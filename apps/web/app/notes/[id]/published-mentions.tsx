import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { Button } from '../../../components/ui/button';
import { browserApi, type NoteDraft } from '../../../lib/api';
import { type Audience, unreadableMentions } from '../../../lib/audience';
import { type Check, useCheck } from '../../../lib/use-check';
import { alert, hint } from '../../styles';
import { UnreadableMentions } from '../unreadable-mentions';

type People = NoteDraft['readers'];

/** 公開中の版の本文で呼んだ人（持ち主を除く）。読む人に見えているのは公開中の版なので、下書きの本文は使わない */
async function publishedMentions(id: string) {
  const { markdown = '' } = await browserApi.notes.get({ id, format: 'markdown' });
  return { value: (await browserApi.preview({ markdown, sourceId: id })).mentions };
}

/**
 * 読める人か共同編集者を選ぶ間（picking）、公開中の版の本文で呼んだ人を調べる。人を減らすと、呼んだ人が読めなくなることがある。
 * 調べなくてよいとき（公開していない、「指定した人だけ」でない）は undefined
 */
export function usePublishedMentions({
  id,
  publishedRevision,
  visibility,
  picking,
}: {
  id: string;
  publishedRevision: number | null;
  visibility: Audience['visibility'];
  picking: boolean;
}): Check<People> | undefined {
  const checking = picking && publishedRevision !== null && visibility === 'restricted';
  // biome-ignore lint/correctness/useExhaustiveDependencies: 公開し直したら、新しい版で呼んだ人を確かめ直す
  const read = useMemo(
    () => (checking ? () => publishedMentions(id) : null),
    [checking, id, publishedRevision],
  );
  return useCheck(read);
}

/** 調べた人のうち、audience と coEditors では読めない人を出す。選ぶ前から読めない人も、気づけるように出す */
export function PublishedMentions({
  mentions,
  audience,
  coEditors,
  busy,
  onAdd,
}: {
  mentions: Check<People> | undefined;
  audience: Audience;
  coEditors: People;
  busy: boolean;
  /** 共同編集者の面では足せないので渡さない。代わりに、足せる所を案内する */
  onAdd?: (person: People[number]) => void;
}) {
  const t = useTranslations('PeoplePicker.mentions');
  if (mentions?.kind === 'pending') {
    return (
      <p role="status" className={`m-0 ${hint}`}>
        {t('checking')}
      </p>
    );
  }
  if (mentions?.kind === 'failed') {
    return (
      <div role="alert" className={alert}>
        <p className="mt-0 mb-2">{t('failed')}</p>
        <Button onClick={mentions.retry}>{t('retry')}</Button>
      </div>
    );
  }
  if (!mentions) return;
  return (
    <UnreadableMentions
      people={unreadableMentions(mentions.value, { ...audience, coEditors })}
      busy={busy}
      {...(onAdd ? { onAdd } : { guide: t('addFromVisibility') })}
    />
  );
}
