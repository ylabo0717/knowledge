'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Field, FieldLabel } from '../../components/ui/field';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '../../components/ui/popover';
import { Select } from '../../components/ui/select';
import type { Size } from '../../lib/figure-zoom';
import { formatBytes } from '../../lib/file-cards';
import { FORMATS, type Output, type OutputType, outputTypes, SCALES } from '../../lib/image-output';
import { saveFile } from '../../lib/save-file';

interface Panel {
  output: Output;
  onChange: (output: Output) => void;
  /** 書き出すときの縦横 */
  size: Size;
  /** このブラウザーが書き出せる形式 */
  writable: readonly OutputType[];
  /** いまの編集と設定で画像を作る。できなければ null。編集か設定が変わると、別の関数に替わる */
  make: () => Promise<File | null>;
}

/** 書き出す大きさと形式を選び、できあがりの縦横と容量を見てから、コピーするかファイルに保存する */
export function OutputSettings({ onOpen, ...panel }: Panel & { onOpen: () => void }) {
  const t = useTranslations('BodyEditor.photo.output');
  const { size, output } = panel;
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <Popover onOpenChange={(open) => open && onOpen()}>
        <PopoverTrigger>{t('open')}</PopoverTrigger>
        <PopoverContent data-agent-hidden="">
          <PopoverTitle>{t('open')}</PopoverTitle>
          <OutputPanel {...panel} />
        </PopoverContent>
      </Popover>
      <span className="text-meta text-muted">
        {t('summary', { ...size, type: FORMATS[output.type].label })}
      </span>
    </div>
  );
}

/** 開いている間だけ作るので、閉じているときに容量を調べる手間はかからない */
function OutputPanel({ output, onChange, size, writable, make }: Panel) {
  const t = useTranslations('BodyEditor.photo.output');
  /** いまの設定で作ってみた画像。作っている間は undefined、作れなければ null */
  const [made, setMade] = useState<File | null>();
  const [notice, setNotice] = useState<'copied' | 'copyFailed' | null>(null);
  const { scale, type } = output;
  const { about, forNotes } = FORMATS[type];
  // 選び直したときのほか、開いたまま Ctrl+Z で編集を戻したときも作り直す
  useEffect(() => {
    let current = true;
    setMade(undefined);
    setNotice(null);
    void make().then((blob) => current && setMade(blob));
    return () => {
      current = false;
    };
  }, [make]);

  // 安全でない接続（http）では、クリップボードを使えない
  const copyable =
    typeof ClipboardItem !== 'undefined' &&
    navigator.clipboard !== undefined &&
    (type === 'image/png' || (ClipboardItem.supports?.(type) ?? false));

  async function copy(blob: Blob) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);
      setNotice('copied');
    } catch {
      setNotice('copyFailed');
    }
  }

  return (
    <>
      <Field>
        <FieldLabel>{t('scale')}</FieldLabel>
        <Select
          items={SCALES.map((value) => ({ value, label: `${value}%` }))}
          value={scale}
          onValueChange={(scale) => onChange({ ...output, scale })}
        />
      </Field>
      <Field>
        <FieldLabel>{t('type')}</FieldLabel>
        <Select
          items={outputTypes.map((value) => {
            const disabled = !writable.includes(value);
            const type = FORMATS[value].label;
            return { value, disabled, label: disabled ? t('unsupported', { type }) : type };
          })}
          value={type}
          onValueChange={(type) => onChange({ ...output, type })}
        />
      </Field>
      <p role="status" className="m-0 break-keep font-semibold">
        {t('size', { ...size })}
        {' ・ '}
        {made === undefined && t('estimating')}
        {made === null && t('failed')}
        {made && t('estimate', { bytes: formatBytes(made.size) })}
      </p>
      <p className="m-0 text-meta text-muted">
        {t(`about.${about}`)}
        {!copyable && t('notCopyable')}
        {!forNotes && t('notForNotes')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="small" disabled={!made || !copyable} onClick={() => made && void copy(made)}>
          {t('copy')}
        </Button>
        <Button size="small" disabled={!made} onClick={() => made && saveFile(made)}>
          {t('download')}
        </Button>
        <span role="status" className="text-meta text-muted">
          {notice && t(notice)}
        </span>
      </div>
    </>
  );
}
