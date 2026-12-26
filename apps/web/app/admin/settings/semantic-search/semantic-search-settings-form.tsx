'use client';

import { semanticSearchSettingsInput } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { CheckIcon } from '../../../../components/ui/icons';
import {
  browserApi,
  type ManagedSemanticSearchSettings,
  type SemanticSearchSettings,
} from '../../../../lib/api';
import { hint } from '../../../styles';
import { SettingsField } from '../settings-field';
import { SettingsFrame, SettingsList } from '../settings-frame';
import { TrySettings } from '../try-settings';

const keyOf = ({ url, model, revision, minSimilarity }: SemanticSearchSettings) =>
  JSON.stringify([url, model, revision, minSimilarity]);

/** 意味検索の設定のフォーム。環境変数で決めていれば、値と接続の確認だけを出す */
export function SemanticSearchSettingsForm({
  initial,
}: {
  initial: ManagedSemanticSearchSettings;
}) {
  const t = useTranslations('SemanticSearchSettingsForm');
  const tFrame = useTranslations('SettingsFrame');

  const describe = (settings: SemanticSearchSettings) => [
    { label: t('url'), value: settings.url || t('empty') },
    { label: t('model'), value: settings.model || t('empty') },
    { label: t('revision'), value: settings.revision || t('empty') },
    { label: t('minSimilarity'), value: String(settings.minSimilarity) },
  ];

  if (initial.managedByEnv) {
    return (
      <div className="grid gap-4">
        <SettingsList items={describe(initial)} />
        <p className={`${hint} m-0`}>{tFrame('managedByEnv', { variable: 'EMBEDDING_URL' })}</p>
        <CheckServer guide={t('checkGuideManaged')} managed={initial} />
      </div>
    );
  }

  const read = (data: FormData): { settings: SemanticSearchSettings } | { error: string } => {
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const { data: settings, error } = semanticSearchSettingsInput.safeParse({
      url: text('url'),
      model: text('model'),
      revision: text('revision'),
      // 空の文字を 0 と読まない
      minSimilarity: Number(text('minSimilarity') || Number.NaN),
    });
    if (settings) return { settings };
    const field = error.issues[0]?.path[0];
    return {
      error: t(
        field === 'url' || field === 'model' || field === 'revision' || field === 'minSimilarity'
          ? `invalid.${field}`
          : 'invalid.other',
      ),
    };
  };

  return (
    <SettingsFrame<SemanticSearchSettings, ManagedSemanticSearchSettings>
      initial={initial}
      update={browserApi.admin.semanticSearchSettings.update}
      keyOf={keyOf}
      read={read}
      describe={describe}
      confirm={t('confirm')}
    >
      <SettingsField
        label={t('url')}
        name="url"
        defaultValue={initial.url}
        inputMode="url"
        placeholder="http://tei.example.com:8080"
        guide={t('urlGuide')}
      />
      <SettingsField label={t('model')} name="model" defaultValue={initial.model} />
      <SettingsField
        label={t('revision')}
        name="revision"
        defaultValue={initial.revision}
        guide={t('modelGuide')}
      />
      <SettingsField
        label={t('minSimilarity')}
        name="minSimilarity"
        defaultValue={String(initial.minSimilarity)}
        inputMode="decimal"
        guide={t('minSimilarityGuide')}
      />
      <CheckServer guide={t('checkGuide')} read={read} />
    </SettingsFrame>
  );
}

/** 推論サーバーを使えるかを確かめる */
function CheckServer({
  guide,
  managed,
  read,
}: {
  guide: string;
  /** 環境変数で決めた設定。画面で決めるなら省き、欄に書いたものを使う */
  managed?: SemanticSearchSettings;
  /** 欄に書いてある内容。環境変数で決めていれば省く */
  read?: (data: FormData) => { settings: SemanticSearchSettings } | { error: string };
}) {
  const t = useTranslations('SemanticSearchSettingsForm');
  return (
    <TrySettings<SemanticSearchSettings>
      confirm={t('checkConfirm')}
      guide={guide}
      unavailable={t('checkFailed')}
      read={read}
      run={async (sending) => {
        const { failure } = await browserApi.admin.semanticSearchSettings.check(sending);
        // 待つ間や結果が出たあとに欄を書き換えても、どのサーバーとモデルで確かめた結果か分かるように、名前も出す
        const { url = '', model = '' } = sending.settings ?? managed ?? {};
        if (failure === null) return { succeeded: t('checked', { url, model }) };
        const { reason, actual } = failure;
        if (reason !== 'model_mismatch') return { failed: t(`failure.${reason}`, { url }) };
        return {
          failed: t('failure.model_mismatch', {
            url,
            model: actual?.model ?? t('unknown'),
            revision: actual?.revision ?? t('unknown'),
          }),
        };
      }}
    >
      {(pending) => (
        <>
          <CheckIcon />
          {t(pending ? 'checking' : 'check')}
        </>
      )}
    </TrySettings>
  );
}
