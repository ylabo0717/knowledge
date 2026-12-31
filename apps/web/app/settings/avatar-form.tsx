'use client';

import { ORPCError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button, buttonClass } from '../../components/ui/button';
import { ImageIcon, TrashIcon } from '../../components/ui/icons';
import { browserApi } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import { AVATAR_SIZE, centerSquare } from '../../lib/avatar';
import { focusStays } from '../../lib/focus-stays';
import { announceMeChanged } from '../../lib/me-changed';
import { Failure } from '../failure-message';
import { hint } from '../styles';
import { UserAvatar } from '../user-avatar';

/** 選んだ画像の真ん中の正方形を AVATAR_SIZE ピクセル四方に縮め、PNG にする */
async function squared(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const { x, y, size } = centerSquare(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  canvas.getContext('2d')?.drawImage(bitmap, x, y, size, size, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
  if (blob === null) throw new Error('画像を作成できませんでした');
  return new File([blob], 'avatar.png', { type: 'image/png' });
}

/**
 * 設定の画面のアイコン。画像を選ぶと真ん中を正方形に切り抜いて上げ、外すと頭文字のアイコンに戻す
 */
export function AvatarForm({ me }: { me: { id: string; displayName: string; disabled: boolean } }) {
  const t = useTranslations('Avatar');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const inputId = useId();
  const tCommon = useTranslations('Common');
  const [version, setVersion] = useState(0);
  const [image, setImage] = useState<{ tag: string; src: string | null } | null>(null);
  /** 画像を上げているか。上げていない人には外すボタンを出さない */
  const [hasImage, setHasImage] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<
    | 'loadFailed'
    | 'damaged'
    | 'unreadable'
    | 'conflict'
    | { cause: unknown; fallback: 'deleteFailed' | 'failed' }
    | null
  >(null);
  const asMe = { context: { writer: me.id } };

  // 表示していない画像の ETag を送らないよう、画像と ETag を同じ応答から取る。
  useEffect(() => {
    const controller = new AbortController();
    let src: string | undefined;
    async function load() {
      const response = await fetch(`/avatars/${me.id}?v=${version}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (controller.signal.aborted) return;
      if (response.status === 404) {
        setImage({ tag: '"none"', src: null });
        return;
      }
      const tag = response.headers.get('etag');
      if (!response.ok || !tag) throw new Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      src = URL.createObjectURL(blob);
      setImage({ tag, src });
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setError('loadFailed');
    });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [me.id, version]);

  /** action を呼んで、失敗すれば知らせて false を返す。成功すれば変更をほかの画面に知らせる */
  async function run(
    action: () => Promise<unknown>,
    failure: 'deleteFailed' | 'failed',
  ): Promise<boolean> {
    setBusy(true);
    setError(null);
    const result = await safe(action());
    setBusy(false);
    if (result.error !== null) {
      setError(
        result.error instanceof ORPCError && result.error.code === 'CONFLICT'
          ? 'conflict'
          : { cause: result.error, fallback: failure },
      );
      return false;
    }
    setHasImage(false);
    announceMeChanged();
    router.refresh();
    return true;
  }

  async function remove() {
    const stays = focusStays();
    if (
      !(await run(
        () => browserApi.me.avatar.delete({ headers: { 'if-match': image?.tag } }, asMe),
        'deleteFailed',
      ))
    )
      return;
    // 押したボタンは消えるので、フォーカスを隣の「画像を選ぶ」へ移す。押せない欄には移らないので、先に押せる状態を画面に反映する
    flushSync(() => {
      setBusy(false);
      setImage({ tag: '"none"', src: null });
    });
    if (stays()) chooser.current?.focus();
  }

  async function upload(file: File) {
    setBusy(true);
    let square: File;
    try {
      square = await squared(file);
    } catch {
      setBusy(false);
      setError('unreadable');
      return;
    }
    if (
      await run(
        () =>
          browserApi.me.avatar.set(
            { headers: { 'if-match': image?.tag }, body: { file: square } },
            asMe,
          ),
        'failed',
      )
    ) {
      setImage(null);
      setVersion((v) => v + 1);
    }
  }

  return (
    <section aria-labelledby="avatar">
      <h3 id="avatar">{t('title')}</h3>
      <div className="flex flex-wrap items-center gap-4" data-agent-confirm={t('agent')}>
        <UserAvatar
          user={me}
          size="large"
          source={image?.src ?? null}
          onImageShown={() => setHasImage(true)}
          onImageFailed={() => {
            setError('damaged');
            setHasImage(true);
          }}
        />
        <label
          htmlFor={inputId}
          className={`${buttonClass()} has-focus-visible:outline-2 has-focus-visible:outline-offset-2`}
        >
          <ImageIcon />
          {t('choose')}
          <input
            ref={chooser}
            id={inputId}
            className="sr-only"
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            disabled={busy || !image || (image.src !== null && !hasImage)}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file !== undefined) void upload(file);
            }}
          />
        </label>
        {hasImage && (
          <Button type="button" tone="danger" disabled={busy} onClick={() => void remove()}>
            <TrashIcon />
            {t('delete')}
          </Button>
        )}
      </div>
      <p className={hint}>{t('guide')}</p>
      {error !== null && (
        <Failure>
          {error === 'conflict'
            ? tCommon('changedElsewhere')
            : typeof error === 'string'
              ? t(error)
              : errorMessage(error.cause, t(error.fallback))}
        </Failure>
      )}
    </section>
  );
}
