import { avatarInitial, avatarTone } from '../lib/avatar';

import { useNoteWords } from '../lib/use-note-words';
import { AvatarImage } from './avatar-image';

/** 色の番号ごとのクラス。Tailwind がクラスを見つけられるよう、組み立てずにそのまま書く */
const TONE_CLASSES: Record<number, string> = {
  1: 'bg-avatar-1-bg text-avatar-1-fg',
  2: 'bg-avatar-2-bg text-avatar-2-fg',
  3: 'bg-avatar-3-bg text-avatar-3-fg',
  4: 'bg-avatar-4-bg text-avatar-4-fg',
  5: 'bg-avatar-5-bg text-avatar-5-fg',
};

const SIZES = {
  small: 'size-5 text-label',
  /** ヘッダーのメニューのボタン。ほかのアイコンだけのボタンと同じ大きさ */
  medium: 'size-9 text-body',
  large: 'size-12 text-lead',
} as const;

/**
 * 人のアイコン。名前の頭文字を、人ごとに決まる色の丸に出し、本人が画像を上げていればその上に重ねる。
 * 名前はいつも隣に書くので、読み上げでは飛ばす。無効になった人（退職者）は色も画像も出さない。
 * version を変えると、ブラウザーに残る前の画像を使わずに取り直す（替えた直後の本人の画面）。画像を出せたら onImageShown を呼ぶ
 */
export function UserAvatar({
  user,
  size = 'small',
  version,
  source,
  onImageFailed,
  onImageShown,
}: {
  user: { id: string; displayName: string; disabled: boolean };
  size?: keyof typeof SIZES;
  version?: number;
  /** 設定では比較に使う ETag と一緒に取った画像を渡す。null は画像なし */
  source?: string | null;
  onImageFailed?: () => void;
  onImageShown?: () => void;
}) {
  const { authorName } = useNoteWords();
  const tone = user.disabled ? 'bg-dim-bg text-muted' : TONE_CLASSES[avatarTone(user.id)];
  return (
    <span
      aria-hidden="true"
      className={`relative inline-grid shrink-0 select-none place-items-center overflow-hidden rounded-full font-bold leading-none ${SIZES[size]} ${tone}`}
    >
      {avatarInitial(authorName(user))}
      {!user.disabled && source !== null && (
        <AvatarImage
          key={source ?? version}
          src={source ?? `/avatars/${user.id}${version === undefined ? '' : `?v=${version}`}`}
          onShown={onImageShown}
          onFailed={onImageFailed}
        />
      )}
    </span>
  );
}
