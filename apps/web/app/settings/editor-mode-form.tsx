'use client';

import { safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Radio, RadioGroup } from '../../components/ui/radio';
import { browserApi, type EditorMode } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { editorModes } from '../../lib/editor-mode';
import { savedChoice } from '../../lib/saved-choice';
import { Failure } from '../failure-message';
import { hint } from '../styles';
import { SettingRow } from './setting-row';

/**
 * 設定のエディタの表示方式。選ぶとその場で保存し、次に書く画面を開いたときから効く。
 * initial は自分の選択で、選んでいなければ全体設定の既定値（lib/editor-mode.ts の editorModeOf）
 */
export function EditorModeForm({ initial }: { initial: EditorMode }) {
  const t = useTranslations('EditorMode');
  const errorMessage = useApiErrorMessage();
  const [mode, setMode] = useState(initial);
  const [status, setStatus] = useState<
    { kind: 'saved' } | { kind: 'failed'; message: string } | null
  >(null);
  /** 選んだ表示方式を保存する（PATCH /me）。失敗したらサーバーが受け取った表示方式を返す */
  const [saveMode] = useState(() =>
    savedChoice(initial, (editorMode: EditorMode) => safe(browserApi.me.update({ editorMode }))),
  );

  async function choose(next: EditorMode) {
    setMode(next);
    setStatus(null);
    const result = await saveMode(next);
    // あとから選び直していれば、その結果を待つ
    if (result === undefined) return;
    if (result.ok) {
      setStatus({ kind: 'saved' });
      return;
    }
    // 同じ値を選び直して保存し直せるよう、選択をサーバーが受け取った値に戻す
    setMode(result.revertTo);
    setStatus({
      kind: 'failed',
      message: errorMessage(result.error, t('failed')),
    });
  }

  return (
    <SettingRow id="editor-mode" label={t('title')} help={t('guide')}>
      <RadioGroup
        aria-labelledby="editor-mode"
        className="flex flex-wrap gap-x-6 gap-y-1.5"
        value={mode}
        onValueChange={(next) => next !== null && choose(next)}
      >
        {editorModes.map((value) => (
          <Radio key={value} value={value} className="flex items-center gap-1">
            {t(`mode.${value}`)}
          </Radio>
        ))}
      </RadioGroup>
      <p aria-live="polite" className={`${hint} mt-1.5 mb-0 empty:hidden`}>
        {status?.kind === 'saved' && t('saved')}
      </p>
      {status?.kind === 'failed' && <Failure className="mt-1.5 mb-0">{status.message}</Failure>}
    </SettingRow>
  );
}
