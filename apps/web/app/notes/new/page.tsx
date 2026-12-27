import { dayInput, NOTE_TITLE_MAX_LENGTH, noteTag } from '@knowledge/contract';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { forPage, serverApi } from '../../../lib/api-server';
import { editorModeOf } from '../../../lib/editor-mode';
import { newNotePath } from '../../../lib/note-display';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { EditorMessages } from '../editor-messages';
import { NoteEditor } from '../note-editor';

type SearchParams = Promise<{
  dailyDate?: string | string[];
  title?: string | string[];
  tag?: string | string[];
}>;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('PageTitles'))('newNote') };
}

/**
 * 書く画面（新しいノート）。ノートは最初の入力で作るので、開いただけでは何も作らない。
 * ?dailyDate= は今日のメモを開いた日。題の初期値にも使う。
 * ?title= があれば題に入れておく（本文の未作成のノートへのリンク [[タイトル]] から来たとき）。題の上限より長ければ入れない。
 * ?tag= があればタグに入れておく（挿入の候補の「自分のひな形を作る」から来たとき）
 */
export default async function NewNotePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main>
      <h1 className="sr-only">{(await getTranslations('PageTitles'))('newNote')}</h1>
      <SkeletonWhenSlow kind="page" content={NewNote({ searchParams })} />
    </main>
  );
}

async function NewNote({ searchParams }: { searchParams: SearchParams }) {
  const { title, tag: givenTag, dailyDate: givenDate } = await searchParams;
  const dailyDate = dayInput.safeParse(givenDate).data;
  // 題にできない長さ（[[…]] には長さの上限がない）なら入れない。入れると保存が検証で断られ続ける
  const initial = typeof title === 'string' && title.length <= NOTE_TITLE_MAX_LENGTH ? title : '';
  const tag = noteTag.safeParse(givenTag).data;
  // 書き始めてからログインを求めると入力が無駄になるので、先に確かめる
  const me = await forPage(
    newNotePath({ title: initial, tag, dailyDate }),
    (await serverApi()).me.get(),
  );
  return (
    <EditorMessages>
      <NoteEditor
        note={null}
        title={dailyDate ?? initial}
        dailyDate={dailyDate}
        tag={tag}
        editorMode={editorModeOf(me)}
        fileMaxMib={me.fileMaxMib}
        userId={me.id}
      />
    </EditorMessages>
  );
}
