/**
 * pnpm test:replay （pnpm install 済みで、変更をコミットしておく）
 * 過去の不具合が戻るように、HEAD の一時コピーで製品の行（remove）だけを除くか書き換え（instead）、同じ検査が想定した理由（failure）で落ちるか確かめる。
 * 修正コミットの差分は使わない。今のコードから取り消そうとすると、近くの行が変わるだけで適用できなくなる。
 * 崩れた例があっても残りを最後まで調べ、崩れた例をまとめて示してから失敗する。
 *
 * --changed: 標準入力に渡したファイル（git diff --name-only の結果）に関わる例だけを調べる。このファイルを変えたら全部を調べる。
 * 取り消す箇所は今のコードに書いてあるので、製品を変えると例が崩れる。週次まで待たず、変えた PR で見つけるために使う。
 * --list: 調べる例の名前だけを出す
 */
import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const cases = [
  {
    workspace: 'packages/core',
    pr: 121,
    file: 'src/domain/search.ts',
    test: 'src/domain/search.test.ts',
    title: 'ファイル名だけの一致も、公開中の版の再照合と結果に含める',
    remove: ['  composed(filename).toLowerCase(),'],
    failure: /^AssertionError: expected false to be true /,
  },
  {
    workspace: 'packages/adapters',
    pr: 131,
    file: 'src/notes/memory.ts',
    test: 'src/memory.test.ts',
    title: '指定した ID と持ち主と閲覧権限で絞ってからページを切る。空の ID 一覧には何も返さない',
    remove: ['          (q.noteIds === undefined || q.noteIds.includes(note.id)) &&'],
    failure: /^AssertionError: expected .* to deeply equal \{ notes: \[\], next: null \}/,
  },
  {
    workspace: 'apps/web',
    pr: 209,
    file: 'lib/link-previews.ts',
    test: 'lib/body-cards.test.ts',
    title: '読み直した時点で開けないリンクを箇所ごとに示し、戻ったら印を外す',
    remove: [
      '    output +=',
      "      open && before.endsWith('</a>')",
      '        ? before.slice(0, open.index) + before.slice(open.index + open[0].length, -4)',
      '        : before;',
    ],
    instead: '    output += before;',
    failure: /^AssertionError: expected .* not to contain '\/notes\/'/,
  },
  {
    workspace: 'apps/web',
    pr: 243,
    file: 'app/notes/[id]/edit/left-draft.tsx',
    test: 'app/notes/[id]/edit/left-draft.test.tsx',
    title: 'ほかの人に替わったら、残した原稿の題とコピー操作も隠す',
    remove: ['  if (notice) return notice;'],
    failure: /^AssertionError: expected .* not to contain '手順書'/,
  },
  {
    workspace: 'apps/web',
    pr: 280,
    file: 'app/notes/note-editor.tsx',
    test: 'app/notes/new-note-return.oracle.test.tsx',
    title: '「書く」を押す→書く、離れて「戻る」（応答は離れている間、元の画面は捨てられる）',
    remove: ['  useEffect(() => markNewNote(session));'],
    failure:
      /^OracleViolation: new-note-return violated at checkpoint "見に来た画面" \(law: 戻った原稿\)/,
  },
  {
    workspace: 'packages/adapters',
    pr: 304,
    file: 'src/notes/memory.ts',
    test: 'src/memory.test.ts',
    title: '未使用の確認後に保存された原稿・コメント・案内の添付を、古い候補一覧で消さない',
    remove: [
      '    for (const file of attachmentIdsIn(u.body)) this.users.storageCleanups.unusedSince.delete(file);',
    ],
    // 未使用の 1 件に加えて、更新した原稿の添付も消える。
    failure: /^AssertionError: expected 2 to be 1 /,
  },
  {
    workspace: 'packages/adapters',
    pr: 304,
    file: 'src/notes/memory.ts',
    test: 'src/memory.test.ts',
    title: '未使用の確認後に保存された原稿・コメント・案内の添付を、古い候補一覧で消さない',
    remove: [
      '    for (const file of attachmentIdsIn(c.body)) this.users.storageCleanups.unusedSince.delete(file);',
    ],
    // 未使用の 1 件に加えて、新しく作った原稿の添付も消える。
    failure: /^AssertionError: expected 2 to be 1 /,
  },
  {
    workspace: 'packages/core',
    pr: 365,
    file: 'src/usecases/books.ts',
    test: 'src/usecases/books.oracle.test.ts',
    title: '本人・private・確認後',
    remove: ["  if (book.version !== version) return { kind: 'conflict' };"],
    failure:
      /^OracleViolation: book-confirmed-delete violated at checkpoint "削除後" \(law: 結果と本\)/,
  },
  {
    workspace: 'apps/web',
    pr: 366,
    file: 'app/me/download-notes.tsx',
    test: 'app/me/download-notes.test.tsx',
    title: '全件は一覧を読まず、選んだときは続きのページでも選択を保って ID を渡す',
    remove: ['              <input type="hidden" name="version" value={version} />'],
    // 選んだ2件の ID だけを送り、どちらの版も送らない。mode の後ろにある項目が 4 個から 2 個に減る。
    failure:
      /^AssertionError: expected \[ \[ 'mode', 'selected' \], …\(2\) \] to deeply equal \[ \[ 'mode', 'selected' \], …\(4\) \]/,
  },
  {
    workspace: 'apps/web',
    pr: 367,
    file: 'lib/book-membership.ts',
    test: 'lib/book-membership.test.ts',
    title: '送る間にほかの画面が並びを変えていたら、その並びに送り直さない',
    remove: ["    if (isDefinedError(error) && error.code === 'CONFLICT') return 'changed';"],
    instead:
      "    if (isDefinedError(error) && error.code === 'CONFLICT') return setInBook(api, { bookId, noteId, writer, version: version + 1, revision, confirmedHeading }, included);",
    failure: /^AssertionError: expected \{ version: 3, noteCount: 3 \} to be 'changed' /,
  },
  {
    workspace: 'apps/web',
    pr: 368,
    file: 'app/books/book-form.tsx',
    test: 'app/books/book-form.test.tsx',
    title: '保存を待つ間に離れ、保存できたあとに戻ってきたら、続けて編集できる',
    remove: ['          {!pending && ('],
    instead: '          {(',
    failure: /^AssertionError: expected <a href="\/books\/book-1" .*<\/a> to be undefined/,
  },
  {
    workspace: 'apps/web',
    pr: 369,
    file: 'app/notes/[id]/successor-picker.tsx',
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '候補が変わったら最新の題と抜粋を示し、選び直すまで保存しない',
    remove: ['          error: saved.preview'],
    instead: '          error: false',
    failure: /^AssertionError: expected '選んだノートが更新された.* to contain '別地域'/,
  },
  {
    workspace: 'apps/web',
    pr: 370,
    file: 'lib/body-quote.ts',
    test: 'lib/body-quote.test.ts',
    title: '前後32文字ずつも同じなら、選んだB工区の単価だけに戻る',
    // A 工区の単価は 44 文字目から、選んだ B 工区の単価は 138 文字目から（先頭を 0 とする）。
    remove: [
      '    return sameRevision && text.startsWith(exact, start) && matches(start) ? start : null;',
    ],
    instead: '    return sameRevision ? text.indexOf(exact) : null;',
    failure: /^AssertionError: expected 44 to be 138 /,
  },
  {
    workspace: 'apps/web',
    pr: 371,
    file: 'lib/search-display.ts',
    test: 'lib/search-display.test.ts',
    title: 'ブックマーク内の「162,000」が0件なら桁区切りなしで再検索できる（all）',
    remove: ['  amountRetry,'],
    failure:
      /^AssertionError: expected .* to deep equally contain \{ label: '桁区切りを外して「162000」で検索'/,
  },
  {
    workspace: 'apps/web',
    pr: 372,
    file: 'app/attachments/[id]/pdf-viewer.tsx',
    test: 'app/attachments/[id]/viewer.test.tsx',
    title: '本文で指定したページは前に読んだページより優先する',
    remove: [
      '  let last = match ? pages.indexOf(match) + 1 : initialPdfPage(location.hash, saved, pages.length);',
    ],
    instead: '  let last = saved ?? initialPdfPage(location.hash, saved, pages.length);',
    failure:
      /^AssertionError: expected <section id="pdf-page-2" .* to be <section id="pdf-page-5" /,
  },
  {
    workspace: 'apps/web',
    pr: 374,
    file: 'lib/own-templates.ts',
    test: 'lib/own-templates.test.ts',
    title: '公開時にコードの見本をリンクや被リンクの通知先に変えない',
    remove: [
      "  const text = lines.slice(lines.findIndex(hasText), lines.findLastIndex(hasText) + 1).join('\\n');",
    ],
    instead: '  const text = withLf(body).trim();',
    failure:
      /^AssertionError: expected '<p><a href="\/notes\/target".* to be '<div class="code-block"><pre><code>/,
  },
  {
    workspace: 'apps/web',
    pr: 384,
    file: 'app/notes/publish-dialog.tsx',
    test: 'app/notes/publish-dialog.test.tsx',
    title: '同名のリンク先を調べる間は公開を送らず、結果を知らせてから確定できる',
    remove: ["    check.kind === 'ready' &&"],
    failure:
      /^AssertionError: expected \[ \{ type: 'publish', …\(3\) \} \] to have a length of \+0 but got 1/,
  },
  {
    workspace: 'apps/web',
    pr: 383,
    file: 'app/me/notes/own-notes.tsx',
    test: 'app/me/notes/own-notes.test.tsx',
    title: '自分の下書きは開く前に共同編集者の名前が分かる',
    remove: [
      '        {shared && <span className="wrap-anywhere block text-meta font-semibold">{shared}</span>}',
    ],
    failure: /^AssertionError: expected '.*' to contain '佐藤さんと下書きを共有中'/,
  },
  {
    workspace: 'apps/web',
    pr: 382,
    file: 'lib/own-templates.ts',
    test: 'lib/own-templates.test.ts',
    title: '書き出しを表示できないときも、未公開の変更が入ることを知らせる',
    remove: ['          note.publishedRevision !== null && note.hasUnpublishedChanges'],
    instead: '          false',
    failure: /^AssertionError: expected '下書きを挿入 .*' to be '下書きを挿入（未公開の変更あり）/,
  },
  {
    workspace: 'apps/web',
    pr: 389,
    file: 'lib/own-templates.ts',
    test: 'lib/own-templates.test.ts',
    title: 'ひな形107件のうち101件目を題で探す。絞り込む前は最初の100件だけを読む',
    remove: ['    } while (trigger.query && cursor && options.length < LIMIT);'],
    instead: '    } while (false);',
    failure: /^AssertionError: expected null to deeply equal \[ 'ひな形：離島見積' \]/,
  },
  {
    workspace: 'apps/web',
    pr: 386,
    file: 'app/notes/photo-dialog.tsx',
    test: 'app/notes/photo-dialog.test.tsx',
    title: '原寸で確認する間は指を動かしても描き足さず、戻ってから編集できる',
    remove: ['              disabled={saving || inspect}'],
    instead: '              disabled={saving}',
    failure: /^AssertionError: expected 2 to be 1/,
  },
  {
    workspace: 'apps/web',
    pr: 388,
    file: 'lib/book-membership.ts',
    test: 'app/notes/[id]/add-to-book.test.tsx',
    title: '公開本の末尾にある見出しを確認するまでは追加しない',
    remove: ['    if (last && last.title !== confirmedHeading) return { heading: last.title };'],
    failure: /^AssertionError: expected .* to contain '次回未確定'/,
  },
  {
    workspace: 'apps/web',
    pr: 385,
    file: 'app/me/download-notes.tsx',
    test: 'app/me/download-notes.test.tsx',
    title: '同じ原稿を開き直した後に、閉じた確認の本文が届いても表示しない',
    remove: ['    setPreview((current) => resolvePreview(current, request, data));'],
    instead: '    setPreview({ ...request, text: data?.markdown ?? null });',
    failure: /^AssertionError: expected .* to contain '本文を確認できませんでした'/,
  },
  {
    workspace: 'apps/web',
    pr: 387,
    file: 'app/notes/[id]/side-reactions.tsx',
    test: 'app/notes/[id]/note-reactions.test.tsx',
    title: 'ノートのリンクには、開いていたコメントや見出しを含めない',
    remove: ['            onClick={() => setLast(undefined)}'],
    instead: '            onClick={() => navigator.clipboard.writeText(window.location.href)}',
    failure:
      /^AssertionError: expected "vi\.fn\(\)" to not be called at all, but actually been called 1 times/,
  },
  {
    workspace: 'apps/web',
    pr: 392,
    file: 'app/notes/[id]/outdated-message.tsx',
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '循環した案内をたどるリンクは出さず、持ち主は案内を外せる',
    remove: ['  const showLink = successor && !successor.stop;'],
    instead: '  const showLink = successor;',
    failure: /^AssertionError: expected '\/notes\/n-2' to be undefined/,
  },
  {
    workspace: 'apps/web',
    pr: 394,
    file: 'app/notes/[id]/successor-picker.tsx',
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '同じ題と著者の後継候補を番号と抜粋で選び、本文を開くだけでは保存しない',
    remove: [
      "            <SelectionLink note={candidate} title={numberedTitle(candidate, displayTitle)} />{' '}",
    ],
    instead: "            {numberedTitle(candidate, displayTitle)}{' '}",
    failure: /^AssertionError: expected undefined to be '\/notes\/n-3\/revisions\/5\?view=full'/,
  },
  {
    workspace: 'apps/web',
    pr: 393,
    file: 'app/notes/[id]/add-to-book.tsx',
    test: 'app/notes/[id]/add-to-book.oracle.test.tsx',
    title: '曜日・順・区切りなし・入れる',
    remove: ['          position={duplicates.has(shownTitle(book.title)) ? index + 1 : null}'],
    instead: '          position={null}',
    failure: /^OracleViolation: same-title-books violated at checkpoint "本" \(law: 区別と送信先\)/,
  },
  {
    workspace: 'apps/web',
    pr: 403,
    file: 'app/books/book-form.tsx',
    test: 'app/books/book-form.test.tsx',
    title: '別の画面が先に改題しても、保存しようとした紹介文、見出し、章の順をコピーできる',
    remove: ['      setError({ backup: bookBackup(title, description, labels) });'],
    instead: "      setError(t('unsettled'));",
    failure: /^AssertionError: expected .* to contain '保存していません'/,
  },
  {
    workspace: 'apps/web',
    pr: 395,
    file: 'app/books/[id]/page.tsx',
    test: 'app/books/[id]/book-pages.test.tsx',
    title: '読めないノートの件数と編集上の位置は本の持ち主だけに示す',
    remove: ['      <MissingChapters book={book} />'],
    failure: /^AssertionError: expected .* to contain '4 件中 2 件のノートを読めません'/,
  },
  {
    workspace: 'apps/web',
    pr: 398,
    file: 'app/notes/[id]/quote-comment.tsx',
    test: 'app/notes/[id]/quote-comment.test.tsx',
    title: '同じ版で本文へ移れるときも、引用の横に節と列、版へのリンクを示す',
    remove: ['            {source?.headers.length ? ('],
    instead: '            {false ? (',
    failure: /^AssertionError: expected [\s\S]* to contain '案 A'/,
  },
  {
    workspace: 'apps/web',
    pr: 397,
    file: 'app/note-item.tsx',
    test: 'app/home-note-item.test.tsx',
    title: '改題後の初回掲載は当時の題と現在のタイトルを分け、各版の変更点へ進める',
    remove: ["                {t('listedTitle', { title: words.displayTitle(listedTitle) })}"],
    failure: /^AssertionError: expected .* to contain 'フィードに載ったときのタイトル「介護休暇」'/,
  },
  {
    workspace: 'packages/core',
    pr: 399,
    file: 'src/usecases/bookmarks.ts',
    test: 'src/usecases/bookmarks.test.ts',
    title: '同名の見積3件のうち改訂した1件だけに、ブックマークした版との差分を示す',
    remove: ['      savedRevision: note.revision,'],
    failure: /^AssertionError: expected \[\] to deeply equal \[ \[ 'b', 1, 3 \] \]/,
  },
  {
    workspace: 'apps/web',
    pr: 400,
    file: 'app/home-note-item.tsx',
    test: 'app/home-note-item.test.tsx',
    title: '既読の規程はこの端末で読んだ版より新しいときだけ更新を示す',
    remove: ['        revision != null && ('],
    instead: '        false && (',
    failure: /^AssertionError: expected .*(?<! not) to contain 'この端末で読んだ後に更新'/,
  },
  {
    workspace: 'apps/web',
    pr: 408,
    file: 'app/notes/photo-dialog.tsx',
    test: 'app/notes/photo-dialog.test.tsx',
    title: 'ぼかしを選んだら描き始める前に注意を示す',
    remove: ["            {(tool === 'blur' || edits.some((e) => e.tool === 'blur')) && ("],
    instead: "            {edits.some((e) => e.tool === 'blur') && (",
    failure: /^AssertionError: expected '.*' to contain 'ぼかしがかかるのは、編集した画像だけです'/,
  },
  {
    workspace: 'apps/web',
    pr: 413,
    file: 'lib/own-notes.ts',
    test: 'lib/shared-draft.oracle.test.ts',
    title: 'all/2028-02-29',
    remove: ['    ...(dailyDate && { dailyDate }),'],
    failure: /^OracleViolation: daily-list violated at checkpoint "一覧" \(law: 日付と検索条件\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 418,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/daily-restore.oracle.test.ts',
    title: '2028-02-29/2028-02-29/true/true/false/false',
    remove: ['        restoreDailyDate: dailyDate,'],
    failure:
      /^OracleViolation: daily-restore violated at checkpoint "復元" \(law: 結果と登録日\)\./,
  },
  {
    workspace: 'apps/web',
    pr: 412,
    file: 'app/notes/[id]/page.tsx',
    test: 'app/failed-sections.test.tsx',
    title: '投稿後の改訂は投稿と同じ分でも更新日時を示す（00:00:47）',
    remove: ['            {republished(note) && ('],
    instead: '            {updated !== posted && (',
    failure:
      /^AssertionError: expected \[ '2026-12-01T00:00:00\.000Z' \] to deeply equal \[ '2026-12-01T00:00:00\.000Z',/,
  },
  {
    workspace: 'apps/web',
    pr: 417,
    file: 'app/notes/[id]/outdated-message.tsx',
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '追補とその先の現行候補を別々に開ける',
    remove: ['      {showLink && successor.current && ('],
    instead: '      {false && (',
    failure: /^AssertionError: expected undefined to be '新年度'/,
  },
  {
    workspace: 'apps/web',
    pr: 420,
    file: 'app/saved-searches.tsx',
    test: 'app/saved-searches.test.tsx',
    title: 'コピーする前にリンクを開く人の保存範囲を説明する（ブックマーク内=true）',
    remove: [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: 製品のコードをそのまま書き写した行
      "      {conditions.scope === 'bookmarks' && <p className={`m-0 ${hint}`}>{t('personalScope')}</p>}",
    ],
    failure: /^AssertionError: expected false to be true/,
  },
  {
    workspace: 'apps/web',
    pr: 424,
    file: 'app/me/notes/own-notes.tsx',
    test: 'app/me/notes/own-notes.test.tsx',
    title: '所有分の検索が0件のときだけ、同じ言葉で共同編集に移る。所有分がない場合も案内する',
    remove: ["          {sharedSearch !== null && <>{t('searchedOwn')} </>}"],
    failure: /^AssertionError: expected '.*' to contain '自分が持ち主のノートだけを検索しました'/,
  },
  {
    workspace: 'apps/web',
    pr: 409,
    file: 'app/books/[id]/page.tsx',
    test: 'app/books/[id]/book-pages.test.tsx',
    title: 'ノートだけを改訂した場合、本の情報とノートの更新日時を分けて示す',
    remove: ["          {t('noteUpdated')} <RelativeTime iso={note.updatedAt} />"],
    instead: '          <RelativeTime iso={note.updatedAt} />',
    failure: /^AssertionError: expected '.*' to contain 'ノートの更新'/,
  },
  {
    workspace: 'apps/web',
    pr: 423,
    file: 'lib/own-templates.ts',
    test: 'lib/own-templates.oracle.test.ts',
    title: '同じ下書き・4',
    remove: ['        if (!draft.markdown.trim()) {'],
    instead: '        if (false) {',
    failure:
      /^OracleViolation: template-selection violated at checkpoint "選択後" \(law: 原稿の保護\)\./,
  },
  {
    workspace: 'apps/api',
    pr: 411,
    file: 'src/own-zip.ts',
    test: 'src/own-zip.test.ts',
    title: '同名の原稿が並んでも同梱したIDからだけ該当する README を開ける',
    remove: ['  const index = noteIndex(documents, count);'],
    instead: '  const index = null;',
    failure: /^AssertionError: expected undefined to be defined/,
  },
  {
    workspace: 'apps/web',
    pr: 410,
    file: 'app/body-html.tsx',
    test: 'app/body-html.test.tsx',
    title: 'プレビューでもコピーの対象を図の順番で選べる',
    remove: [
      '        copy.setAttribute(',
      "          'aria-label',",
      "          t('copyFigure', { number: index + 1, action: copy.textContent ?? '' }),",
      '        );',
    ],
    failure:
      /^AssertionError: expected \[ null, null, null \] to deeply equal \[ 'Copy image for figure 1',/,
  },
  {
    workspace: 'apps/web',
    pr: 414,
    file: 'app/slides.tsx',
    test: 'app/body-html.test.tsx',
    title: 'PageDown と PageUp は資料の中でだけ使い、ボタンのスペースは横取りしない',
    remove: ['    const step = pdfPageStep(event);'],
    instead: '    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key] ?? 0;',
    failure: /^AssertionError: expected false to be true/,
  },
  {
    workspace: 'apps/web',
    pr: 415,
    file: 'app/video.tsx',
    test: 'app/body-html.test.tsx',
    title: '次の動画を再生すると先の動画だけを止める。遅れて届いた再生通知では止めない',
    remove: ["    video.addEventListener('play', pauseOthers);"],
    failure: /^AssertionError: expected false to be true/,
  },
  {
    workspace: 'apps/web',
    pr: 421,
    remove: [
      '      {dailyDate && (',
      '        <DailyChoice',
      '          opened={dailyDate}',
      '          state={state}',
      '          editing={composing || pendingTag}',
      '          attachments={attachments}',
      '        />',
      '      )}',
    ],
    file: 'app/notes/note-editor.tsx',
    test: 'app/notes/note-editor.test.tsx',
    title: '日付をまたいだ空のメモでは開いた日付を選んで確認を閉じられる',
    failure: /^AssertionError: 開いた日のメモを選ぶボタン: expected undefined to be defined/,
  },
  {
    workspace: 'apps/web',
    pr: 425,
    file: 'app/note-item.tsx',
    test: 'app/note-item.test.tsx',
    title: 'ブックマークでは同じ題でもリンクの名前と書き出しから会社と金額を区別できる',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: 製品のコードをそのまま書き写した行
    remove: ['                <span className="sr-only">{` #${note.number}`}</span>'],
    instead: '                null',
    failure: /^AssertionError: expected '見積' to contain '見積 #21'/,
  },
  {
    workspace: 'packages/core',
    pr: 427,
    file: 'src/usecases/bookmarks.ts',
    test: 'src/usecases/bookmarks.test.ts',
    title: '元の本を読める間だけ再開できる。別の本から再送しても保存先は変わらない',
    remove: ['    if (book) item.resumeBook = book;'],
    failure: /^AssertionError: expected undefined to deeply equal \{ id: 'book1', title: '実習' \}/,
  },
  {
    workspace: 'apps/web',
    pr: 422,
    file: 'app/me/download-notes.tsx',
    test: 'app/me/download-notes.test.tsx',
    title: '検索を切り替えても選択中の原稿と確認した版を保ち、検索結果にない原稿も外せる',
    remove: ['      setNotes(new Map());'],
    instead: '      setChosen(new Map());',
    failure:
      /^AssertionError: expected \[ \[ 'mode', 'selected' \], …\(2\) \] to deeply equal \[ \[ 'mode', 'selected' \], …\(4\) \]/,
  },
  {
    workspace: 'apps/web',
    pr: 439,
    file: 'app/attachments/[id]/page.tsx',
    test: 'app/attachments/[id]/page.test.tsx',
    title: '元のノートを読めなくなった場合や掲載をやめた場合も添付だけは開ける',
    remove: [
      '  const back = await returnNote(file.id, source, async (noteId) => {',
      "    const note = await api.notes.get({ id: noteId, format: 'markdown' });",
      '    return note.markdown;',
      '  });',
    ],
    instead: '  const back = source;',
    failure: /^AssertionError: expected <a .* to be null/,
  },
  {
    workspace: 'apps/web',
    pr: 440,
    file: 'app/slides.tsx',
    test: 'app/body-html.test.tsx',
    title: '同じ表示名の資料を並べても、描き終えた5ページ目を選んだ枠から共有できる',
    remove: [
      '            {link && <SlideLink link={link} number={number} drawn={drawn} failed={failed} />}',
    ],
    failure: /^Error: 「このページのリンクをコピー」がない/,
  },
  {
    workspace: 'apps/web',
    pr: 441,
    file: 'app/search/page.tsx',
    test: 'app/failed-sections.test.tsx',
    title: '全角数字で0件なら、絞り込みを保って半角にした件数を選ぶ前に示す',
    remove: ['              {retry.showsCount && retry.count}'],
    failure:
      /^AssertionError: expected '半角の「162000」で検索' to be '半角の「162000」で検索（ノート 2 件）'/,
  },
  {
    workspace: 'apps/web',
    pr: 454,
    file: 'app/notes/[id]/successor-picker.tsx',
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '差し替えが競合したら候補を保ち、最新の案内を確認してから保存する',
    remove: ["      case 'replaced':"],
    failure: /^AssertionError: expected '' to contain '確認'/,
  },
  {
    workspace: 'apps/web',
    pr: 452,
    file: 'lib/own-templates.ts',
    test: 'lib/own-templates.test.ts',
    title: '候補を表示した後に別件の文に変わり、ひな形から外れたら今の題と書き出しと編集先が分かる',
    remove: ['            selected.id,'],
    failure: /^AssertionError: expected "vi\.fn\(\)" to be called with arguments: .*t-1/,
  },
  {
    workspace: 'apps/web',
    pr: 453,
    file: 'app/notes/[id]/quote-comment.tsx',
    test: 'app/notes/[id]/quote-comment.test.tsx',
    title: '同文の2つ目を引用後、末尾に段落を足しただけなら後の節へ戻る',
    remove: [
      '              prior && quote.start !== undefined && findQuote(prior, quote) !== null',
    ],
    instead: '              false',
    failure: /^AssertionError: expected <body>.* to be <p><\/p>/,
  },
  {
    workspace: 'apps/web',
    pr: 462,
    file: 'lib/own-templates.ts',
    test: 'lib/own-templates.test.ts',
    title: '同じ入力でひな形を選び直すと、先の応答が先着しても後のひな形だけを入れる',
    remove: [
      '        if (!current()) return;',
      '        const { state } = view;',
      '        // 同じ文字を打ち直しても、選んだ時点の本文とは別の原稿として扱う。',
      '        if (state.doc !== doc || state.readOnly) {',
    ],
    instead: '        const { state } = view;\n        if (state.readOnly) {',
    failure: /^AssertionError: expected '最初の議事録«»' to be '\/議事«»'/,
  },
  {
    workspace: 'apps/web',
    pr: 464,
    file: 'app/trash/trash-list.tsx',
    test: 'app/trash/trash-list.test.tsx',
    title: '一覧の再取得で同じノートが移し直されたら、前の確認も復元済みの扱いも引き継がない',
    remove: ['              key={entryKey(note)}'],
    instead: '              key={note.id}',
    failure: /^AssertionError: expected <button .*<\/button> to be undefined/,
  },
  {
    workspace: 'packages/core',
    pr: 464,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/daily-restore.oracle.test.ts',
    title: '2028-02-29//true/true/false/true',
    remove: [
      '    if (current.trashGeneration !== trashGeneration)',
      "      return { kind: 'target_changed', trashChanged: true };",
    ],
    failure:
      /^OracleViolation: daily-restore violated at checkpoint "復元" \(law: 結果と登録日\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 471,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/trash.oracle.test.ts',
    title: '/false/true',
    remove: ['      !publishedRevisionChanged(current, seen) &&'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 471,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/trash.oracle.test.ts',
    title: '/true/false',
    remove: ['      current.version === seen.version &&'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'apps/web',
    pr: 466,
    file: 'app/notes/[id]/outdated-button.tsx',
    test: 'app/notes/[id]/outdated-button.test.tsx',
    title: '印を消すときは、読み込んだ案内先を送る。競合しても印は残す',
    remove: ['        expectedSuccessorId: outdated ? successorId : undefined,'],
    failure:
      /^AssertionError: expected "vi\.fn\(\)" to be called with arguments:[\s\S]*-\s+"expectedSuccessorId": "previous"/,
  },
  {
    workspace: 'apps/web',
    pr: 466,
    file: 'app/notes/publish-dialog.tsx',
    test: 'app/notes/publish-dialog.oracle.test.tsx',
    title: 'あり解除',
    remove: [
      '        ? { clearOutdated: true, expectedSuccessorId: base.publication.successorId }',
    ],
    instead: '        ? { clearOutdated: true }',
    failure:
      /^OracleViolation: publish-outdated violated at checkpoint "公開" \(law: 解除する案内先\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 464,
    file: 'src/notes/memory.ts',
    test: 'src/memory.test.ts',
    title: '同じ時刻に戻してまた移しても、初回の確認では完全削除できない',
    remove: [
      '    if (target?.ownerId === ownerId && target.trash && target.trashGeneration !== trashGeneration)',
      "      return 'conflict';",
    ],
    failure: /^AssertionError: expected true to be 'conflict'/,
  },
  {
    workspace: 'packages/adapters',
    pr: 490,
    file: 'src/comments/memory.ts',
    test: 'src/comments/memory.oracle.test.ts',
    title: 'A,初稿/false/edit',
    remove: ['    if (row.version !== baseVersion) {'],
    instead: '    if (false) {',
    failure:
      /^OracleViolation: comment-version violated at checkpoint "確認" \(law: 操作の結果と残る本文と版\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 490,
    file: 'src/comments/memory.ts',
    test: 'src/comments/memory.oracle.test.ts',
    title: 'A,初稿/false/delete',
    remove: ["    if (row.version !== baseVersion) return 'changed';"],
    failure:
      /^OracleViolation: comment-version violated at checkpoint "確認" \(law: 操作の結果と残る本文と版\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 487,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/revision-restore.oracle.test.ts',
    title: '1/false/false',
    remove: [
      '  return overwriteDraft(deps, viewer, id, target, (current) => current.version === expectedVersion);',
    ],
    instead: '  return overwriteDraft(deps, viewer, id, target, () => true);',
    failure:
      /^OracleViolation: revision-restore-confirmed violated at checkpoint "復元" \(law: 結果と書き込み\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/復元',
    remove: ['    note.trashGeneration,'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/範囲',
    remove: ['    note.visibility,'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/読者',
    remove: ['    people(note.readers),'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/共同編集者',
    remove: ['    people(note.coEditors),'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 500,
    file: 'src/usecases/notes.ts',
    test: 'src/usecases/take-over.oracle.test.ts',
    title: '2/false/true',
    remove: [
      '    if (current.sessionGeneration !== sessionGeneration) {',
      '      changed = true;',
      '      return null;',
      '    }',
    ],
    failure:
      /^OracleViolation: take-over-confirmed violated at checkpoint "交代" \(law: 引き継ぎと履歴\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 486,
    file: 'src/users/memory.ts',
    test: 'src/users/profile.oracle.test.ts',
    title: 'sent/other/other/other/both',
    remove: [
      '    if (',
      '      changes.baseIntroduction &&',
      '      !matches(changes.baseIntroduction) &&',
      '      !matches(changes.introduction)',
      '    )',
      '      return null;',
    ],
    failure: /^OracleViolation: profile-base violated at checkpoint "保存" \(law: 更新した項目\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 486,
    file: 'src/users/memory.ts',
    test: 'src/users/profile.oracle.test.ts',
    title: 'other/sent/sent/sent/both',
    remove: [
      '    if (',
      '      changes.baseDisplayName !== undefined &&',
      '      changes.baseDisplayName !== row.displayName &&',
      '      changes.displayName !== row.displayName',
      '    )',
      '      return null;',
    ],
    failure: /^OracleViolation: profile-base violated at checkpoint "保存" \(law: 更新した項目\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 491,
    file: 'src/usecases/picked-notes.ts',
    test: 'src/usecases/picked-notes.oracle.test.ts',
    title: '同時追加・保存直前',
    remove: ['      basePickedNoteIds: user.pickedNoteIds,'],
    failure:
      /^OracleViolation: picked-notes-confirmed violated at checkpoint "選択" \(law: 結果と保存順\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 493,
    file: 'src/users/memory.ts',
    test: 'src/users/avatar.oracle.test.ts',
    title: 'old/other/next',
    remove: ["    if (row.avatarId !== expected) return 'conflict';"],
    failure: /^OracleViolation: avatar-base violated at checkpoint "結果" \(law: 画像と予約\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 493,
    file: 'src/users/memory.ts',
    test: 'src/users/avatar.oracle.test.ts',
    title: 'old/other/none',
    remove: ["    if (row.avatarId !== expected) return 'conflict';"],
    failure: /^OracleViolation: avatar-base violated at checkpoint "結果" \(law: 画像と予約\)\./,
  },
];

const root = resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });

async function run(dir, { workspace, test, title, failure }, reverted) {
  const report = join(dir, reverted ? 'before.json' : 'after.json');
  rmSync(report, { force: true });
  const vitest = spawn(
    join(root, 'node_modules/.bin/vitest'),
    [
      'run',
      test,
      '-t',
      `(?:^| )${RegExp.escape(title)}$`,
      '--reporter=json',
      `--outputFile=${report}`,
    ],
    { cwd: join(dir, workspace), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  for (const stream of [vitest.stdout, vitest.stderr])
    stream.setEncoding('utf8').on('data', (text) => {
      output += text;
    });
  const [status, signal] = await once(vitest, 'close');
  if (signal) throw new Error(`Vitest が ${signal} で停止しました`);
  const data = JSON.parse(readFileSync(report, 'utf8'));
  const tests = data.testResults
    .flatMap((suite) => suite.assertionResults)
    .filter((item) => item.status !== 'pending' && item.status !== 'skipped');
  assert.deepEqual(
    tests.map((item) => item.title),
    [title],
  );
  const [message = '修正を取り消しても検査が通りました'] = tests[0].failureMessages;
  assert.equal(tests[0].status, reverted ? 'failed' : 'passed', message);
  assert.equal(status, reverted ? 1 : 0, output);
  if (reverted) assert.match(message, failure);
}

// 今のコードの指定した行だけを、取り除くか書き換える。
function undo(dir, { workspace, file, remove, instead }) {
  const path = join(dir, workspace, file);
  const source = readFileSync(path, 'utf8');
  const section = `\n${remove.join('\n')}\n`;
  assert.equal(
    source.split(section).length,
    2,
    `${file} に、取り消す行が一か所だけあるように remove を直してください\n${remove.join('\n')}`,
  );
  writeFileSync(
    path,
    source.replace(section, () => (instead ? `\n${instead}\n` : '\n')),
  );
}

async function replay(entry, head) {
  const { workspace } = entry;
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-replay-'));
  try {
    const archive = git('archive', head, workspace, 'vitest.shared.ts', 'tsconfig.base.json');
    execFileSync('tar', ['-xf', '-'], { cwd: dir, input: archive });
    for (const path of ['node_modules', `${workspace}/node_modules`]) {
      symlinkSync(join(root, path), join(dir, path), 'dir');
    }
    await run(dir, entry, false);
    undo(dir, entry);
    await run(dir, entry, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const { values } = parseArgs({
  // pnpm は -- をそのまま渡す
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: { changed: { type: 'boolean' }, list: { type: 'boolean' } },
});
let chosen = cases;
if (values.changed) {
  const changed = new Set(readFileSync(0, 'utf8').split('\n'));
  if (!changed.has('scripts/replay-regressions.mjs'))
    chosen = cases.filter(({ workspace, file, test }) =>
      [file, test].some((path) => changed.has(`${workspace}/${path}`)),
    );
}
// 1 つの検査で、修正の別の行を 1 つずつ取り消す例があるので、取り消す行も添えて見分ける
const name = ({ pr, title, remove }) => `#${pr} ${title}（${remove[0].trim()}）`;

if (values.list) {
  for (const entry of chosen) console.log(name(entry));
} else {
  const head = git('rev-parse', 'HEAD').toString().trim();
  console.log(`検査するコミット ${head}（${chosen.length} 例）`);
  const broken = [];
  const waiting = chosen.values();
  // 1 例ごとに Vitest を 2 回以上起動する。4 CPU のランナーで、3 例ずつ並べる
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (const entry of waiting) {
        try {
          await replay(entry, head);
          console.log(`検出 ${name(entry)}`);
        } catch (error) {
          broken.push(entry);
          console.error(`失敗 ${name(entry)}\n${error.message}\n`);
        }
      }
    }),
  );
  console.log(`現行で成功し、修正を取り消すと不具合を検出: ${chosen.length - broken.length} 例`);
  if (broken.length > 0) {
    console.error(`再現できなかった例: ${broken.length} 例\n${broken.map(name).join('\n')}`);
    process.exitCode = 1;
  }
}
