'use client';

import { safe } from '@orpc/client';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { buttonClass, press } from '../components/ui/button';
import {
  BookmarkIcon,
  BookOpenIcon,
  HelpIcon,
  InfoIcon,
  LogOutIcon,
  MenuIcon,
  NotebookIcon,
  PriceTagIcon,
  SettingsIcon,
  ShieldIcon,
  SparklesIcon,
  TrashIcon,
  UserIcon,
} from '../components/ui/icons';
import {
  Menu,
  MenuActionItem,
  MenuContent,
  MenuLinkItem,
  MenuNote,
  MenuSeparator,
  MenuTrigger,
} from '../components/ui/menu';
import { forgetClosedAnnouncement } from '../lib/announcement';
import { browserApi, type DraftItem } from '../lib/api';
import { HELP_PATH } from '../lib/help';
import { rememberLocale } from '../lib/locale';
import { onMeChanged } from '../lib/me-changed';
import { newestRead } from '../lib/newest-read';
import { settlePendingSaves } from '../lib/pending-saves';
import { forgetReading } from '../lib/reading-marks';
import { leaveUnasked } from '../lib/unsaved-mark';
import { useNoteWords } from '../lib/use-note-words';
import { CornerAlert } from './corner-alert';
import { DraftSummary } from './draft-meta';
import { UserAvatar } from './user-avatar';

/** メニューに並べる下書きの数。残りは「自分のノート」（/me/notes）で読む */
const RECENT_DRAFTS = 3;

type Drafts = { kind: 'loading' } | { kind: 'shown'; drafts: DraftItem[] } | { kind: 'failed' };

/** メニューのボタンに出す自分。取れなければ（ログインしていない、届かない）3 本線のボタンにする */
type Me =
  | { kind: 'loading' }
  | {
      kind: 'shown';
      user: { id: string; displayName: string; disabled: boolean; role: 'member' | 'admin' };
      /** 設定の画面で替えた回数。画像の URL に付けて、前の画像を使わずに取り直させる */
      version?: number;
    }
  | { kind: 'failed' };

/** アイコンのボタン。枠を付けず、ポインターを載せたときと開いているときだけ輪で囲む */
const avatarTrigger = `inline-grid size-9 shrink-0 cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 ${press} hover:ring-2 hover:ring-border-strong aria-expanded:ring-2 aria-expanded:ring-border-strong`;

const bar = 'block rounded-tag bg-dim-bg motion-safe:animate-pulse';
const label = 'm-0 px-3 pt-2 pb-1 text-label font-bold text-muted';

/**
 * ヘッダーの「書く」の左のメニュー。最近の下書き・自分のページ・AI とのつなぎ方・設定・ログアウトをまとめ、ヘッダーにはロゴ・検索・通知・このメニュー・「書く」だけを残す。
 * ボタンは自分のアイコンにして、だれでログインしているかも見せる。だれかを取るまでは同じ大きさの淡い丸を置き、取れても並びをずらさない。
 * 最近の下書きは自分の下書き（GET /me/drafts）を下書きを更新した新しい順に 3 件出し、選ぶと書く画面へ移る。
 * ポインターを載せたときとフォーカスしたときに先に読み始め、開くたびに必ず読み直す。
 * 読み直しが返るまでは、先に読んだもの（なければ前に読んだもの）を出しておく
 */
export function AccountMenu() {
  const t = useTranslations('AccountMenu');
  const { authorName } = useNoteWords();
  const [drafts, setDrafts] = useState<Drafts>({ kind: 'loading' });
  const [load] = useState(() =>
    newestRead(
      () => browserApi.me.drafts({ limit: RECENT_DRAFTS }),
      (page) => setDrafts({ kind: 'shown', drafts: page.drafts }),
      () => setDrafts({ kind: 'failed' }),
    ),
  );
  const logout = useLogout();
  const me = useMe();

  return (
    <>
      <Menu
        onOpenChange={(open) => {
          if (open) load();
        }}
      >
        <MenuTrigger
          // アイコンは読み上げで飛ばすので、だれでログインしているかを名前で添える
          aria-label={me.kind === 'shown' ? t('menuOf', { user: authorName(me.user) }) : t('menu')}
          className={
            me.kind === 'failed'
              ? `${buttonClass('default', 'icon')} aria-expanded:border-border-strong`
              : avatarTrigger
          }
          onPointerEnter={load}
          onFocus={load}
        >
          {me.kind === 'loading' && (
            <span aria-hidden="true" className="size-9 rounded-full bg-dim-bg" />
          )}
          {me.kind === 'shown' && <UserAvatar user={me.user} size="medium" version={me.version} />}
          {me.kind === 'failed' && <MenuIcon />}
        </MenuTrigger>
        <MenuContent align="end" sideOffset={8}>
          <p aria-hidden="true" className={label}>
            {t('recentDrafts')}
          </p>
          {drafts.kind === 'loading' && (
            <MenuNote label={t('loadingDrafts')}>
              <span aria-hidden="true" className="grid gap-1.5 py-0.5">
                <span className={`${bar} h-4 w-2/3`} />
                <span className={`${bar} h-3 w-1/3`} />
              </span>
            </MenuNote>
          )}
          {drafts.kind === 'failed' && <MenuNote>{t('draftsFailed')}</MenuNote>}
          {drafts.kind === 'shown' && drafts.drafts.length === 0 && (
            <MenuNote>{t('noDrafts')}</MenuNote>
          )}
          {drafts.kind === 'shown' &&
            drafts.drafts.map((draft) => (
              <MenuLinkItem key={draft.id} href={`/notes/${encodeURIComponent(draft.id)}/edit`}>
                <DraftSummary draft={draft} />
              </MenuLinkItem>
            ))}
          <MenuSeparator />
          <MenuLinkItem href="/me/notes" icon={<NotebookIcon />}>
            {t('myNotes')}
          </MenuLinkItem>
          <MenuLinkItem href="/me" icon={<UserIcon />}>
            {t('myPage')}
          </MenuLinkItem>
          <MenuLinkItem href="/bookmarks" icon={<BookmarkIcon />}>
            {t('bookmarks')}
          </MenuLinkItem>
          <MenuLinkItem href="/books" icon={<BookOpenIcon />}>
            {t('books')}
          </MenuLinkItem>
          <MenuLinkItem href="/tags" icon={<PriceTagIcon />}>
            {t('tags')}
          </MenuLinkItem>
          <MenuLinkItem href="/trash" icon={<TrashIcon />}>
            {t('trash')}
          </MenuLinkItem>
          <MenuSeparator />
          <MenuLinkItem href="/settings/tokens" icon={<SparklesIcon />}>
            {t('connectAi')}
          </MenuLinkItem>
          <MenuLinkItem href="/settings" icon={<SettingsIcon />}>
            {t('settings')}
          </MenuLinkItem>
          {me.kind === 'shown' && me.user.role === 'admin' && (
            <MenuLinkItem href="/admin" icon={<ShieldIcon />}>
              {t('admin')}
            </MenuLinkItem>
          )}
          <MenuLinkItem href="/about" icon={<InfoIcon />}>
            {t('about')}
          </MenuLinkItem>
          <MenuLinkItem href={HELP_PATH} icon={<HelpIcon />}>
            {t('help')}
          </MenuLinkItem>
          <MenuSeparator />
          {/* AI エージェントに押させる理由がなく、押すと人のセッションが切れるので、WebMCP には出さない */}
          <MenuActionItem
            onSelect={logout.run}
            disabled={logout.pending}
            hiddenFromAgents
            icon={<LogOutIcon />}
          >
            {t('logOut')}
          </MenuActionItem>
        </MenuContent>
      </Menu>
      {/* メニューは選ぶと閉じるので、ログアウトできなかったわけは画面の右下に出す */}
      {logout.error !== null && (
        <CornerAlert onDismiss={logout.dismiss}>{logout.error}</CornerAlert>
      )}
    </>
  );
}

/**
 * 自分（GET /me）を取る。ヘッダーはページを移っても残るので、読み込み直すまでは、
 * 設定の画面で表示名かアイコンを変えたとき（lib/me-changed.ts）だけ取り直し、アイコンの画像も取り直させる。
 * 本人が選んだ言語がこの画面と違えば（ほかの端末で変えた）Cookie に写し、次に読み込む画面から効かせる。
 * 書いている途中のことがあるので、いまの画面は読み込み直さない
 */
function useMe(): Me {
  const locale = useLocale();
  const [me, setMe] = useState<Me>({ kind: 'loading' });
  useEffect(() => {
    let active = true;
    let version: number | undefined;
    const read = () =>
      browserApi.me.get().then(
        (user) => {
          if (!active) return;
          setMe({ kind: 'shown', user, version });
          if (user.locale !== null && user.locale !== locale) rememberLocale(user.locale);
        },
        () => {
          // 取り直しに失敗しても、出ている自分はそのまま残す（変えたのは表示名と画像だけで、だれかは変わらない）
          if (active) setMe((prev) => (prev.kind === 'shown' ? prev : { kind: 'failed' }));
        },
      );
    read();
    const stop = onMeChanged(() => {
      version = (version ?? 0) + 1;
      read();
    });
    return () => {
      active = false;
      stop();
    };
  }, [locale]);
  return me;
}

/**
 * ログアウト。書く画面の保存が済むのを待ってから、セッションを消してログインのページへ移る。
 * この端末に残した読み位置・フィードの確認位置・保存した検索（lib/reading-marks.ts の forgetReading）も消す。
 * 前の人の画面が残らないよう、ページごと読み込み直し、履歴も置き換える
 */
function useLogout() {
  const t = useTranslations('AccountMenu');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setPending(true);
    setError(null);
    if (!(await settlePendingSaves())) {
      setPending(false);
      setError(t('logOutUnsaved'));
      return;
    }
    // ログインしていなくても 204 が返るので、失敗は届かなかったときだけ
    const result = await safe(browserApi.auth.logout());
    if (result.error === null) {
      // この端末に残した読み位置・保存した検索も消す（共有の端末で、次の人に前の人の読んだものと検索語を残さない）
      try {
        forgetReading(window.localStorage);
      } catch {
        // localStorage を使えなければ、もともと残っていない
      }
      forgetClosedAnnouncement();
      leaveUnasked();
      window.location.replace('/login');
      return;
    }
    setPending(false);
    setError(t('logOutFailed'));
  }

  return { run, pending, error, dismiss: () => setError(null) };
}
