import type { Metadata } from 'next';
import Link from 'next/link';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { type ReactNode, Suspense } from 'react';
import '@fontsource-variable/noto-sans-jp';
// 公開時に KaTeX で描いた数式の見た目と字（本文の .katex）。版は pnpm-workspace.yaml の catalog で rehype-katex の KaTeX と揃える
import 'katex/dist/katex.min.css';
import { AgentTools } from '../components/ui/agent-tools';
import { NotebookIcon, PenIcon } from '../components/ui/icons';
import { ClientMessages } from '../i18n/client-messages';
import { AccountMenu } from './account-menu';
import { BodyCopy } from './body-copy';
import { CornerNotices } from './corner-notices';
import icon from './icon.svg';
import { RereadAfterWriting } from './reread-after-writing';
import './globals.css';
import { HeaderSearch } from './header-search';
import { NewNoteLink } from './new-note-link';
import { NotificationBell } from './notification-bell';
import { SkipToNotes } from './skip-to-notes';
import { linkButton } from './styles';
import { NoteLinkUsage } from './usage-recorders';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Layout');
  return {
    title: { default: 'knowledge', template: '%s | knowledge' },
    description: t('description'),
  };
}

// どの画面も、中身がすぐ届くなら読み込み中の形を出さずに待つ（skeleton-when-slow.tsx）。移る前の画面を短く残すのは意図したこと
export const instant = false;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('Layout');
  return (
    <html lang={await getLocale()}>
      {/* 残した原稿の知らせが浮かんでいる間は、その高さだけ下を空け、画面の下のボタンを知らせの上まで送れるようにする */}
      <body className="pb-(--corner-height) print:pb-0">
        <NextIntlClientProvider messages={{}}>
          {/* どの画面のブラウザーの部品でも使う文言 */}
          <ClientMessages
            names={[
              'Common',
              'ApiErrors',
              'NoteWords',
              'AccountMenu',
              'HeaderSearch',
              'Notifications',
              'SettledMove',
              'WaitingForSaves',
              'LeftEditors',
              'SiteAnnouncement',
              'Bookmark',
              'BodyCopy',
              'AgentTools',
              'ErrorPage',
            ]}
          >
            {/* 読み進めても上に残す（狭い画面では本文の場所を空けるため残さない）。半透明にして、下を流れる中身をぼかして見せる */}
            <header className="bg-canvas/85 backdrop-blur-md sm:sticky sm:top-0 sm:z-10 print:hidden">
              <Suspense>
                <SkipToNotes label={t('skipNotes')} />
              </Suspense>
              {/*
                高さは、この下に残す行（NoteBody）の位置に使う。ロゴ・自分のノート・検索・通知・メニュー・「書く」だけを 1 行に並べる。ほかのページはメニューにまとめる。
                幅は読む画面に合わせ、ロゴの左端を記事の面の左端にそろえる（globals.css の --page-width）。
                ブラウザーの設定で文字を 2 倍ほどにしたスマホ（文字に対する幅が 13.5rem 未満）では 1 行に収まらないので、ロゴとほかの 4 つを 2 行に分ける。
                NoteBody の行を残すのは広い画面だけなので、このときは高さを決めない
              */}
              <div className="mx-auto flex h-17.5 max-w-(--page-width) items-center gap-2 px-4 max-[18rem]:gap-1 max-[18rem]:px-2 max-[13.5rem]:h-auto max-[13.5rem]:flex-wrap max-[13.5rem]:justify-end max-[13.5rem]:py-2 sm:gap-3">
                <div className="mr-auto flex items-center gap-2 max-[13.5rem]:w-full sm:gap-3">
                  <Link
                    href="/"
                    className="inline-flex items-center gap-2 font-bold text-fg text-lead no-underline hover:no-underline"
                  >
                    {/* タブのアイコンと同じファイル。絵を変えたら、ここから描き出した favicon.ico と apple-icon.png も作り直す */}
                    {/* biome-ignore lint/performance/noImgElement: 小さな SVG で、next/image で縮める意味がない */}
                    <img src={icon.src} alt="" className="size-8" />
                    {/* 幅 400px 未満では 5 つを 1 行に収めるため、名前は読み上げだけにして印だけを見せる */}
                    <span className="max-[25rem]:sr-only">knowledge</span>
                  </Link>
                  {/* みんなの記事（ロゴ）と自分のノートを行き来する入口。狭い画面では 1 行に収まらないので、メニューの「自分のノート」から開く */}
                  <Link
                    href="/me/notes"
                    className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-bold text-muted whitespace-nowrap no-underline transition-colors hover:bg-bg hover:text-fg hover:no-underline max-sm:hidden"
                  >
                    <NotebookIcon />
                    {t('myNotes')}
                  </Link>
                </div>
                {/* 記事・本・タグ・人を探して直接開く。広い画面では入力欄に見えるボタンを名前の隣に広げ、狭い画面では虫眼鏡にする。Ctrl+K・Command+K でも開く */}
                <HeaderSearch />
                {/* 自分のノートへの反応に、どの画面からでも気づけるようにする */}
                <NotificationBell />
                {/* 自分のアイコンのメニュー。自分への通知の隣に置く */}
                <AccountMenu />
                {/*
                  どの画面からでも 1 回で書き始められるよう、主な操作として右端に置く。
                  ブラウザーの設定で文字を 1.5 倍ほどにしたスマホ（文字に対する幅が 18rem 未満）では、
                  1 行に収めるため、文字は読み上げだけにしてペンの印だけを見せる
                */}
                <NewNoteLink
                  className={`${linkButton('primary', 'small')} shrink-0 whitespace-nowrap max-[18rem]:size-9 max-[18rem]:p-0`}
                >
                  <PenIcon />
                  <span className="max-[18rem]:sr-only">{t('write')}</span>
                </NewNoteLink>
              </div>
            </header>
            {children}
            <AgentTools />
            <RereadAfterWriting />
            <BodyCopy />
            <CornerNotices />
            <NoteLinkUsage />
          </ClientMessages>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
