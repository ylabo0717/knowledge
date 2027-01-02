/**
 * node scripts/replay-regressions.mjs （pnpm install 済みで、下記の修正とその親を含む履歴が必要）
 * HEAD の検査を一時ディレクトリで実行し、製品の修正だけを取り消すと同じ検査が想定した理由で落ちるか確かめる。
 */
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cases = [
  {
    workspace: 'packages/core',
    pr: 121,
    undoFirst: [381],
    fix: '3dfa47c3178b087e47c9a6c976082bcd49c9bf70',
    files: ['src/domain/search.ts'],
    test: 'src/domain/search.test.ts',
    title: 'ファイル名だけの一致も、公開中の版の再照合と結果に含める',
    failure: /^AssertionError: expected false to be true /,
  },
  {
    workspace: 'packages/adapters',
    pr: 131,
    fix: '7c5d6766d6a0a2f99ffba061b0d60701e20a586b',
    files: ['src/notes/memory.ts'],
    test: 'src/memory.test.ts',
    title: '指定した ID と持ち主と閲覧権限で絞ってからページを切る。空の ID 一覧には何も返さない',
    failure: /^AssertionError: expected .* to deeply equal \{ notes: \[\], next: null \}/,
  },
  {
    workspace: 'apps/web',
    pr: 209,
    fix: '5cfcd3a1dd69b47499b9ddce4c8d69ebee6ce1c2',
    files: ['lib/link-previews.ts'],
    test: 'lib/body-cards.test.ts',
    title: '読み直した時点で開けないリンクを箇所ごとに示し、戻ったら印を外す',
    failure: /^AssertionError: expected .* not to contain '\/notes\/'/,
  },
  {
    workspace: 'apps/web',
    pr: 243,
    undoFirst: [495, 467],
    fix: 'fe22226672b8333813279549e5fcf115c508884e',
    files: ['app/notes/[id]/edit/left-draft.tsx'],
    test: 'app/notes/[id]/edit/left-draft.test.tsx',
    title: 'ほかの人に替わったら、残した原稿の題とコピー操作も隠す',
    failure: /^AssertionError: expected .* not to contain '手順書'/,
  },
  {
    workspace: 'apps/web',
    pr: 280,
    fix: 'b866b3276d8682877e808ca2dfb2c9b9bf8f530f',
    files: ['app/notes/note-editor.tsx', 'lib/editor-session.ts'],
    test: 'app/notes/new-note-return.oracle.test.tsx',
    title: '「書く」を押す→書く、離れて「戻る」（応答は離れている間、元の画面は捨てられる）',
    failure:
      /^OracleViolation: new-note-return violated at checkpoint "見に来た画面" \(law: 戻った原稿\)/,
  },
  {
    workspace: 'packages/adapters',
    pr: 304,
    fix: '23555b0fb40f311f374f7d7f6e423ce3145135c4',
    files: ['src/notes/memory.ts'],
    test: 'src/memory.test.ts',
    title: '未使用の確認後に保存された原稿・コメント・案内の添付を、古い候補一覧で消さない',
    // 原稿の修正だけを戻すと、未使用の 1 件に加えて作成時と更新時の添付も消える。
    failure: /^AssertionError: expected 3 to be 1 /,
  },
  {
    workspace: 'packages/core',
    pr: 365,
    fix: 'e467992d3f47f87acebd824d55aa3eca5bd4bea8',
    files: ['src/usecases/books.ts'],
    test: 'src/usecases/books.oracle.test.ts',
    title: '本人・private・確認後',
    failure:
      /^OracleViolation: book-confirmed-delete violated at checkpoint "削除後" \(law: 結果と本\)/,
  },
  {
    workspace: 'apps/web',
    pr: 366,
    undoFirst: [495, 422, 385],
    fix: 'e24648542046446549506627c1f94f691d4b0396',
    files: ['app/me/download-notes.tsx'],
    test: 'app/me/download-notes.test.tsx',
    title: '全件は一覧を読まず、選んだときは続きのページでも選択を保って ID を渡す',
    // 選んだ2件の ID だけを送り、どちらの版も送らない。mode の後ろにある項目が 4 個から 2 個に減る。
    failure:
      /^AssertionError: expected \[ \[ 'mode', 'selected' \], …\(2\) \] to deeply equal \[ \[ 'mode', 'selected' \], …\(4\) \]/,
  },
  {
    workspace: 'apps/web',
    pr: 367,
    undoFirst: [393, 388],
    fix: '302e19e6dc70cb78d7a4bc6bfe5bd1352b719f52',
    files: ['lib/book-membership.ts'],
    test: 'lib/book-membership.test.ts',
    title: '送る間にほかの画面が並びを変えていたら、その並びに送り直さない',
    failure: /^AssertionError: expected 'done' to be 'changed' /,
  },
  {
    workspace: 'apps/web',
    pr: 368,
    undoFirst: [495],
    fix: '9ec12cd788acaf7870e4d6532cd1e5ac00c8d971',
    files: ['app/books/book-form.tsx', 'components/ui/icons.tsx'],
    test: 'app/books/book-form.test.tsx',
    title: '保存を待つ間に離れ、保存できたあとに戻ってきたら、続けて編集できる',
    failure: /^AssertionError: expected <a href="\/books\/book-1" .*<\/a> to be undefined/,
  },
  {
    workspace: 'apps/web',
    pr: 369,
    undoFirst: [495, 454, 394],
    fix: '22a6b762abb4317f95181c6ae219529bb42cbe41',
    files: ['app/notes/[id]/successor-picker.tsx'],
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '候補が変わったら最新の題と抜粋を示し、選び直すまで保存しない',
    failure: /^AssertionError: expected 'リンク先が変わった.* to contain '別地域'/,
  },
  {
    workspace: 'apps/web',
    pr: 370,
    undoFirst: [453],
    fix: 'c4c09019f875eca74bcf36531582831e59c64d60',
    files: ['lib/body-quote.ts'],
    test: 'lib/body-quote.test.ts',
    title: '前後32文字ずつも同じなら、選んだB工区の単価だけに戻る',
    // A 工区の単価は 44 文字目から、選んだ B 工区の単価は 138 文字目から（先頭を 0 とする）。
    failure: /^AssertionError: expected 44 to be 138 /,
  },
  {
    workspace: 'apps/web',
    pr: 371,
    undoFirst: [441],
    fix: '250a519ce6213e27a2795b77183cceecc69ffa98',
    files: ['lib/search-display.ts'],
    test: 'lib/search-display.test.ts',
    title: 'ブックマーク内の「162,000」が0件なら桁区切りなしで再検索できる（all）',
    failure:
      /^AssertionError: expected .* to deep equally contain \{ label: '桁区切りを外して「162000」で検索'/,
  },
  {
    workspace: 'apps/web',
    pr: 372,
    fix: 'fd0dc4635cb7af97a3834a84f3244f203bfcc1d9',
    files: ['app/attachments/[id]/pdf-viewer.tsx'],
    test: 'app/attachments/[id]/viewer.test.tsx',
    title: '本文で指定したページは前に読んだページより優先する',
    failure:
      /^AssertionError: expected <section id="pdf-page-2" .* to be <section id="pdf-page-5" /,
  },
  {
    workspace: 'apps/web',
    pr: 374,
    undoFirst: [462, 452, 423, 389, 382],
    fix: '4788f6b7a2ad5998637c6ffec718c2ae5e3fbb82',
    files: ['lib/own-templates.ts'],
    test: 'lib/own-templates.test.ts',
    title: '公開時にコードの見本をリンクや被リンクの通知先に変えない',
    failure:
      /^AssertionError: expected '<p><a href="\/notes\/target".* to be '<div class="code-block"><pre><code>/,
  },
  {
    workspace: 'apps/web',
    pr: 384,
    undoFirst: [495],
    fix: '1bfa29acfa3d12d85af2c7dbf966bc90f7f5bf46',
    files: ['app/notes/publish-dialog.tsx', 'components/ui/icons.tsx'],
    test: 'app/notes/publish-dialog.test.tsx',
    title: '同名のリンク先を調べる間は公開を送らず、結果を知らせてから確定できる',
    failure:
      /^AssertionError: expected \[ \{ type: 'publish', …\(3\) \} \] to have a length of \+0 but got 1/,
  },
  {
    workspace: 'apps/web',
    pr: 383,
    undoFirst: [467, 413],
    fix: '9698ff0a1bfcb9e92594e33a316cafbfe44ea6f2',
    files: ['app/me/notes/own-notes.tsx'],
    test: 'app/me/notes/own-notes.test.tsx',
    title: '自分の下書きは開く前に共同編集者の名前が分かる',
    failure:
      /^AssertionError: expected '定例来年の予算を決める11月26日' to contain '佐藤さんと下書きを共有中'/,
  },
  {
    workspace: 'apps/web',
    pr: 382,
    undoFirst: [462, 452, 423, 389],
    fix: '699f17d30f5c2917cd42dc33da7b4e8dd25f61a0',
    files: ['lib/own-templates.ts'],
    test: 'lib/own-templates.test.ts',
    title: '書き出しを表示できないときも、未公開の変更が入ることを知らせる',
    failure:
      /^AssertionError: expected 'BodyEditor\.template\.mine' to be '下書きを挿入（未公開の変更あり）/,
  },
  {
    workspace: 'apps/web',
    pr: 389,
    undoFirst: [462, 452, 423],
    fix: '19e59011adcb6e7865b4276d48ec53f9461b1632',
    files: ['lib/own-templates.ts'],
    test: 'lib/own-templates.test.ts',
    title: 'ひな形107件のうち101件目を題で探す。絞り込む前は最初の100件だけを読む',
    failure: /^AssertionError: expected null to deeply equal \[ 'ひな形：離島見積' \]/,
  },
  {
    workspace: 'apps/web',
    pr: 386,
    fix: '022d19daf2e2f2904c317ceb1b5025431c1a5b45',
    files: ['app/notes/photo-dialog.tsx'],
    test: 'app/notes/photo-dialog.test.tsx',
    title: '原寸で確認する間は指を動かしても描き足さず、戻ってから編集できる',
    removeAdded: ['              disabled={saving || inspect}'],
    instead: '              disabled={saving}',
    failure: /^AssertionError: expected 2 to be 1/,
  },
  {
    workspace: 'apps/web',
    pr: 388,
    undoFirst: [393],
    fix: '0deea8c819b59c3b600f81a6534d1959afb91b42',
    files: ['lib/book-membership.ts'],
    test: 'app/notes/[id]/add-to-book.test.tsx',
    title: '公開本の末尾にある見出しを確認するまでは追加しない',
    failure: /^AssertionError: expected .* to contain '次回未確定'/,
  },
  {
    workspace: 'apps/web',
    pr: 385,
    undoFirst: [495, 422],
    fix: '3b31276ae8fb955e8d2d2d807c050afd5491df34',
    files: ['app/me/download-notes.tsx'],
    test: 'app/me/download-notes.test.tsx',
    title: '同じ原稿を開き直した後に、閉じた確認の本文が届いても表示しない',
    failure: /^Error: 本文を確認/,
  },
  {
    workspace: 'apps/web',
    pr: 387,
    undoFirst: [440, 427],
    fix: '7872f02cb57d0bace3fa66d7f4fae77d53e1cadd',
    files: ['app/notes/[id]/comment-link.tsx', 'app/notes/[id]/side-reactions.tsx'],
    test: 'app/notes/[id]/note-reactions.test.tsx',
    title: 'ノートのリンクには、開いていたコメントや見出しを含めない',
    failure:
      /^AssertionError: expected "vi\.fn\(\)" to not be called at all, but actually been called 1 times/,
  },
  {
    workspace: 'apps/web',
    pr: 392,
    undoFirst: [417],
    fix: 'b3ca5e5b6d76359cce2551a34e4b57c878c429e0',
    files: ['app/notes/[id]/outdated-message.tsx'],
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '循環した案内をたどるリンクは出さず、持ち主は案内を外せる',
    failure: /^AssertionError: expected '\/notes\/n-2' to be undefined/,
  },
  {
    workspace: 'apps/web',
    pr: 394,
    undoFirst: [495, 454],
    fix: 'e83792dbcdb6ea085b1367951256d63f63c8d8e2',
    files: ['app/notes/[id]/successor-picker.tsx'],
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '同じ題と著者の後継候補を番号と抜粋で選び、本文を開くだけでは保存しない',
    failure: /^AssertionError: expected undefined to be '\/notes\/n-3\/revisions\/5\?view=full'/,
  },
  {
    workspace: 'apps/web',
    pr: 393,
    fix: '2f3c4358b4476ba833e52ddf87cfae633f9815b6',
    files: ['app/notes/[id]/add-to-book.tsx'],
    test: 'app/notes/[id]/add-to-book.oracle.test.tsx',
    title: '曜日・順・区切りなし・入れる',
    failure: /^OracleViolation: same-title-books violated at checkpoint "本" \(law: 区別と送信先\)/,
  },
  {
    workspace: 'apps/web',
    pr: 403,
    undoFirst: [495, 394],
    fix: '097c12263e432fc5e1d59c31775c2b7a65160143',
    files: ['app/books/book-form.tsx', 'components/ui/icons.tsx'],
    test: 'app/books/book-form.test.tsx',
    title: '別の画面が先に改題しても、保存しようとした紹介文、見出し、章の順をコピーできる',
    failure: /^AssertionError: expected .* to contain '保存していません'/,
  },
  {
    workspace: 'apps/web',
    pr: 395,
    undoFirst: [467],
    fix: 'ace9c9cb1f2036656b4bb9512b3dc39f0a48e8a6',
    files: ['app/books/[id]/page.tsx'],
    test: 'app/books/[id]/book-pages.test.tsx',
    title: '読めないノートの件数と編集上の位置は本の持ち主だけに示す',
    failure: /^AssertionError: expected .* to contain '4 件中 2 件のノートを読めません'/,
  },
  {
    workspace: 'apps/web',
    pr: 398,
    undoFirst: [453, 442, 440],
    fix: 'a4abc6abace69ac005063d7cd81d506ab8c35d3f',
    files: [
      'app/notes/[id]/comment-link.tsx',
      'app/notes/[id]/comments.tsx',
      'app/notes/[id]/quote-comment.tsx',
      'lib/body-quote.ts',
    ],
    test: 'app/notes/[id]/quote-comment.test.tsx',
    title: '同じ版で本文へ移れるときも、引用の横に節と列、版へのリンクを示す',
    failure: /^AssertionError: expected [\s\S]* to contain '案 A'/,
  },
  {
    workspace: 'apps/web',
    pr: 397,
    undoFirst: [427, 425],
    fix: '2a011bb3d0a5c814a3ff2a87630db88f0be9dec5',
    files: ['app/note-item.tsx'],
    test: 'app/home-note-item.test.tsx',
    title: '改題後の初回掲載は当時の題と現在のタイトルを分け、各版の変更点へ進める',
    failure: /^AssertionError: expected .* to contain 'フィードに載ったときのタイトル「介護休暇」'/,
  },
  {
    workspace: 'packages/core',
    pr: 399,
    undoFirst: [427, 425],
    fix: 'a5e7942e0a121142753a482ffe556120ea918715',
    files: ['src/usecases/bookmarks.ts'],
    test: 'src/usecases/bookmarks.test.ts',
    title: '同名の見積3件のうち改訂した1件だけに、ブックマークした版との差分を示す',
    failure: /^AssertionError: expected \[\] to deeply equal \[ \[ 'b', 1, 3 \] \]/,
  },
  {
    workspace: 'apps/web',
    pr: 400,
    fix: '021a11949896bfe84fdade33e412018085b287ae',
    files: ['app/home-note-item.tsx'],
    test: 'app/home-note-item.test.tsx',
    title: '既読の規程はこの端末で読んだ版より新しいときだけ更新を示す',
    failure: /^AssertionError: expected .*(?<! not) to contain 'この端末で読んだ後に更新'/,
  },
  {
    workspace: 'apps/web',
    pr: 408,
    fix: 'baedb23e7f8c83b2260d0e7e23844fd01fa24989',
    files: ['app/notes/photo-dialog.tsx'],
    test: 'app/notes/photo-dialog.test.tsx',
    title: 'ぼかしを選んだら描き始める前に注意を示す',
    renamed: [['mosaic', 'blur']],
    failure: /^AssertionError: expected '.*' to contain 'ぼかしがかかるのは、編集した画像だけです'/,
  },
  {
    workspace: 'apps/web',
    pr: 413,
    fix: '46e9b779115766f8d36f896cb791dcbd02f48d09',
    files: ['lib/own-notes.ts'],
    test: 'lib/shared-draft.oracle.test.ts',
    title: 'all/2028-02-29',
    failure: /^OracleViolation: daily-list violated at checkpoint "一覧" \(law: 日付と検索条件\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 418,
    fix: '290ac37017b443d757165e1a82a807648123d3ee',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/daily-restore.oracle.test.ts',
    title: '2028-02-29/2028-02-29/true/true/false/false',
    removeAdded: ['        restoreDailyDate: dailyDate,'],
    failure:
      /^OracleViolation: daily-restore violated at checkpoint "復元" \(law: 結果と登録日\)\./,
  },
  {
    workspace: 'apps/web',
    pr: 412,
    fix: '5b22dc5a971115f65e4cfe8ad2980c5e97048499',
    files: ['app/notes/[id]/page.tsx'],
    test: 'app/failed-sections.test.tsx',
    title: '投稿後の改訂は投稿と同じ分でも更新日時を示す（00:00:47）',
    failure:
      /^AssertionError: expected \[ '2026-12-01T00:00:00\.000Z' \] to deeply equal \[ '2026-12-01T00:00:00\.000Z',/,
  },
  {
    workspace: 'apps/web',
    pr: 417,
    fix: '4fb0104a35dfd70d45840b778a536ff05c4898cc',
    files: ['app/notes/[id]/outdated-message.tsx'],
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '追補とその先の現行候補を別々に開ける',
    failure: /^AssertionError: expected undefined to be '新年度'/,
  },
  {
    workspace: 'apps/web',
    pr: 420,
    fix: '60902ce0011bf9bad7c613789d35d9bc06aadf52',
    files: ['app/saved-searches.tsx'],
    test: 'app/saved-searches.test.tsx',
    title: 'コピーする前にリンクを開く人の保存範囲を説明する（ブックマーク内=true）',
    failure: /^AssertionError: expected false to be true/,
  },
  {
    workspace: 'apps/web',
    pr: 424,
    undoFirst: [467],
    fix: 'fabf47bc354a00e091e02d4701cb3b0e68d96c95',
    files: ['app/me/notes/own-notes.tsx'],
    test: 'app/me/notes/own-notes.test.tsx',
    title: '所有分の検索が0件のときだけ、同じ言葉で共同編集に移る。所有分がない場合も案内する',
    failure: /^AssertionError: expected '.*' to contain '自分が持ち主のノートだけを検索しました'/,
  },
  {
    workspace: 'apps/web',
    pr: 409,
    fix: 'a064520f7fa125640b48ec6eeddbcaab76c2bb19',
    files: ['app/books/[id]/page.tsx'],
    test: 'app/books/[id]/book-pages.test.tsx',
    title: 'ノートだけを改訂した場合、本の情報とノートの更新日時を分けて示す',
    failure: /^AssertionError: expected '.*' to contain 'ノートの更新'/,
  },
  {
    workspace: 'apps/web',
    pr: 423,
    undoFirst: [462, 452],
    fix: '6336dfb1eb8a90d70e61bc67fd030ed4e2edca31',
    files: ['lib/own-templates.ts'],
    test: 'lib/own-templates.oracle.test.ts',
    title: '同じ下書き・4',
    failure:
      /^OracleViolation: template-selection violated at checkpoint "選択後" \(law: 原稿の保護\)\./,
  },
  {
    workspace: 'apps/api',
    pr: 411,
    undoFirst: [438],
    fix: 'dce317eadeea4a064f895616e886581e5191f093',
    files: ['src/own-zip.ts'],
    test: 'src/own-zip.test.ts',
    title: '同名の原稿が並んでも同梱したIDからだけ該当する README を開ける',
    failure: /^AssertionError: expected undefined to be defined/,
  },
  {
    workspace: 'apps/web',
    pr: 410,
    fix: 'ec49c558e7e5928bd107018d10c5382f49495da3',
    files: ['app/body-html.tsx'],
    test: 'app/body-html.test.tsx',
    title: 'プレビューでもコピーの対象を図の順番で選べる',
    failure:
      /^AssertionError: expected \[ null, null, null \] to deeply equal \[ 'Copy image for figure 1',/,
  },
  {
    workspace: 'apps/web',
    pr: 414,
    undoFirst: [495, 467, 440],
    fix: 'dcb54a06f9a6510af92bd21fec3e6c9835f86e7b',
    files: ['app/slides.tsx', 'components/ui/icons.tsx'],
    test: 'app/body-html.test.tsx',
    title: 'PageDown と PageUp は資料の中でだけ使い、ボタンのスペースは横取りしない',
    failure: /^AssertionError: expected false to be true/,
  },
  {
    workspace: 'apps/web',
    pr: 415,
    fix: 'f5934a70b94b62a6246dd6093047831ec8166815',
    files: ['app/video.tsx'],
    test: 'app/body-html.test.tsx',
    title: '次の動画を再生すると先の動画だけを止める。遅れて届いた再生通知では止めない',
    failure: /^AssertionError: expected false to be true/,
  },
  {
    workspace: 'apps/web',
    pr: 421,
    // 共有設定への変更を巻き戻さず、#421 で追加した日付の選択だけを外す。
    removeAdded: [
      '      {dailyDate && (',
      '        <DailyChoice',
      '          opened={dailyDate}',
      '          state={state}',
      '          editing={composing || pendingTag}',
      '          attachments={attachments}',
      '        />',
      '      )}',
    ],
    fix: 'ed6326a249ed956100355d1ceed074f132be2458',
    files: ['app/notes/note-editor.tsx'],
    test: 'app/notes/note-editor.test.tsx',
    title: '日付をまたいだ空のメモでは開いた日付を選んで確認を閉じられる',
    failure: /^AssertionError: 開いた日のメモを選ぶボタン: expected undefined to be defined/,
  },
  {
    workspace: 'apps/web',
    pr: 425,
    undoFirst: [427],
    fix: 'e6f29c1bf8bce0a1588b60ebb5a8bfde716646ab',
    files: ['app/note-item.tsx'],
    test: 'app/note-item.test.tsx',
    title: 'ブックマークでは同じ題でもリンクの名前と書き出しから会社と金額を区別できる',
    failure: /^AssertionError: expected '見積' to contain '見積 #21'/,
  },
  {
    workspace: 'packages/core',
    pr: 427,
    fix: '4c77076f3d48cece69ee2e185c32dc4f2d28a28c',
    files: ['src/usecases/bookmarks.ts'],
    test: 'src/usecases/bookmarks.test.ts',
    title: '元の本を読める間だけ再開できる。別の本から再送しても保存先は変わらない',
    failure: /^AssertionError: expected undefined to deeply equal \{ id: 'book1', title: '実習' \}/,
  },
  {
    workspace: 'apps/web',
    pr: 422,
    undoFirst: [495],
    fix: 'a50cdef1f3c92a68337b79a11dad546c64b5ed8f',
    files: ['app/me/download-notes.tsx'],
    test: 'app/me/download-notes.test.tsx',
    title: '検索を切り替えても選択中の原稿と確認した版を保ち、検索結果にない原稿も外せる',
    failure: /^Error: ノートの絞り込みがない/,
  },
  {
    workspace: 'apps/web',
    pr: 439,
    undoFirst: [467],
    fix: '1b5b924811b541cd71ae8ad64e2055822808153f',
    files: ['app/attachments/[id]/page.tsx'],
    test: 'app/attachments/[id]/page.test.tsx',
    title: '元のノートを読めなくなった場合や掲載をやめた場合も添付だけは開ける',
    failure: /^AssertionError: expected <a .* to be null/,
  },
  {
    workspace: 'apps/web',
    pr: 440,
    undoFirst: [495, 467],
    fix: '1420c26b5df2061791b2820307df87ef36d324b8',
    files: ['app/slides.tsx', 'components/ui/icons.tsx'],
    test: 'app/body-html.test.tsx',
    title: '同じ表示名の資料を並べても、描き終えた5ページ目を選んだ枠から共有できる',
    failure: /^Error: 「このページのリンクをコピー」がない/,
  },
  {
    workspace: 'apps/web',
    pr: 441,
    fix: '303566c79a67efd1d0817c53906d3164ef76a177',
    files: ['app/search/page.tsx'],
    test: 'app/failed-sections.test.tsx',
    title: '全角数字で0件なら、絞り込みを保って半角にした件数を選ぶ前に示す',
    failure:
      /^AssertionError: expected '半角の「162000」で検索' to be '半角の「162000」で検索（ノート 2 件）'/,
  },
  {
    workspace: 'apps/web',
    pr: 454,
    fix: 'a6466a68104dc6d639c1752d713ae0a1686c9592',
    files: ['app/notes/[id]/successor-picker.tsx'],
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '差し替えが競合したら候補を保ち、最新の案内を確認してから保存する',
    failure: /^AssertionError: expected '' to contain '確認'/,
  },
  {
    workspace: 'apps/web',
    pr: 452,
    undoFirst: [462],
    fix: '546cfb1677014c768b2bf45b0208b89121179188',
    files: ['lib/own-templates.ts'],
    test: 'lib/own-templates.test.ts',
    title: '候補を表示した後に別件の文に変わり、ひな形から外れたら今の題と書き出しと編集先が分かる',
    failure: /^AssertionError: expected "vi\.fn\(\)" to be called with arguments: .*t-1/,
  },
  {
    workspace: 'apps/web',
    pr: 453,
    fix: '9b6d82820fc6a928d9e311e62cf719f6f32a8ec0',
    files: ['app/notes/[id]/quote-comment.tsx'],
    test: 'app/notes/[id]/quote-comment.test.tsx',
    title: '同文の2つ目を引用後、末尾に段落を足しただけなら後の節へ戻る',
    failure: /^AssertionError: expected <body>.* to be <p><\/p>/,
  },
  {
    workspace: 'apps/web',
    pr: 462,
    fix: '0a1c36dca12f94effd9a044e05182567c83bd30f',
    files: ['lib/own-templates.ts'],
    test: 'lib/own-templates.test.ts',
    title: '同じ入力でひな形を選び直すと、先の応答が先着しても後のひな形だけを入れる',
    failure: /^AssertionError: expected '最初の議事録«»' to be '\/議事«»'/,
  },
  {
    workspace: 'apps/web',
    pr: 464,
    fix: '46a039b8df41236da569f4afe8666cbe6d5c469f',
    undoFirst: [504],
    files: ['app/trash/trash-list.tsx'],
    test: 'app/trash/trash-list.test.tsx',
    title: '一覧の再取得で同じノートが移し直されたら、前の確認も復元済みの扱いも引き継がない',
    failure: /^AssertionError: expected <button .*<\/button> to be undefined/,
  },
  {
    workspace: 'packages/core',
    pr: 464,
    fix: '46a039b8df41236da569f4afe8666cbe6d5c469f',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/daily-restore.oracle.test.ts',
    title: '2028-02-29//true/true/false/true',
    removeAdded: [
      '    if (current.trashGeneration !== trashGeneration)',
      "      return { kind: 'target_changed', trashChanged: true };",
    ],
    failure:
      /^OracleViolation: daily-restore violated at checkpoint "復元" \(law: 結果と登録日\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 471,
    fix: '1941c9a59eadc82508dd65f800a5747ad77fde83',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/trash.oracle.test.ts',
    title: '/false/true',
    removeCondition: '!publishedRevisionChanged(current, seen)',
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 471,
    fix: '1941c9a59eadc82508dd65f800a5747ad77fde83',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/trash.oracle.test.ts',
    title: '/true/false',
    removeCondition: 'current.version === seen.version',
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'apps/web',
    pr: 466,
    fix: '064d312d69ad674a0ca3625104aab8b35d2e00c7',
    files: ['app/notes/[id]/outdated-button.tsx'],
    test: 'app/notes/[id]/outdated-button.test.tsx',
    title: '印を消すときは、読み込んだ案内先を送る。競合しても印は残す',
    failure:
      /^AssertionError: expected "vi\.fn\(\)" to be called with arguments:[\s\S]*-\s+"expectedSuccessorId": "previous"/,
  },
  {
    workspace: 'apps/web',
    pr: 466,
    fix: '064d312d69ad674a0ca3625104aab8b35d2e00c7',
    files: ['app/notes/publish-dialog.tsx'],
    test: 'app/notes/publish-dialog.oracle.test.tsx',
    title: 'あり解除',
    failure:
      /^OracleViolation: publish-outdated violated at checkpoint "公開" \(law: 解除する案内先\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 464,
    fix: '46a039b8df41236da569f4afe8666cbe6d5c469f',
    files: ['src/notes/memory.ts'],
    test: 'src/memory.test.ts',
    title: '同じ時刻に戻してまた移しても、初回の確認では完全削除できない',
    removeAdded: [
      '    if (target?.ownerId === ownerId && target.trash && target.trashGeneration !== trashGeneration)',
      "      return 'conflict';",
    ],
    failure: /^AssertionError: expected true to be 'conflict'/,
  },
  {
    workspace: 'packages/adapters',
    pr: 490,
    fix: 'a93123f1c676ba2892e6a7abf0c8588d62a07ff1',
    files: ['src/comments/memory.ts'],
    test: 'src/comments/memory.oracle.test.ts',
    title: 'A,初稿/false/edit',
    removeAdded: ['    if (row.version !== baseVersion) {'],
    instead: '    if (false) {',
    failure:
      /^OracleViolation: comment-version violated at checkpoint "確認" \(law: 操作の結果と残る本文と版\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 490,
    fix: 'a93123f1c676ba2892e6a7abf0c8588d62a07ff1',
    files: ['src/comments/memory.ts'],
    test: 'src/comments/memory.oracle.test.ts',
    title: 'A,初稿/false/delete',
    removeAdded: ["    if (row.version !== baseVersion) return 'changed';"],
    failure:
      /^OracleViolation: comment-version violated at checkpoint "確認" \(law: 操作の結果と残る本文と版\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 487,
    fix: 'a75304814aa412273925ec711159f8179d0afc9e',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/revision-restore.oracle.test.ts',
    title: '1/false/false',
    removeAdded: [
      '  return overwriteDraft(deps, viewer, id, target, (current) => current.version === expectedVersion);',
    ],
    instead: '  return overwriteDraft(deps, viewer, id, target, () => true);',
    failure:
      /^OracleViolation: revision-restore-confirmed violated at checkpoint "復元" \(law: 結果と書き込み\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    fix: 'ba6c352801cf34e695f1efe123b57cb05258a0e6',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/復元',
    removeAdded: ['    note.trashGeneration,'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    fix: 'ba6c352801cf34e695f1efe123b57cb05258a0e6',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/範囲',
    removeAdded: ['    note.visibility,'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    fix: 'ba6c352801cf34e695f1efe123b57cb05258a0e6',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/読者',
    removeAdded: ['    people(note.readers),'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 489,
    fix: 'ba6c352801cf34e695f1efe123b57cb05258a0e6',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/trash.oracle.test.ts',
    title: '1/false/false/共同編集者',
    removeAdded: ['    people(note.coEditors),'],
    failure:
      /^OracleViolation: trash-confirmed violated at checkpoint "移動" \(law: 結果と移動\)\./,
  },
  {
    workspace: 'packages/core',
    pr: 500,
    fix: 'ff91b21ff3be1c5a6adecd5e30dd6139d707a796',
    files: ['src/usecases/notes.ts'],
    test: 'src/usecases/take-over.oracle.test.ts',
    title: '2/false/true',
    removeAdded: [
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
    fix: 'e1728ced9edde915a3315760a97b86ae388165e4',
    files: ['src/users/memory.ts'],
    test: 'src/users/profile.oracle.test.ts',
    title: 'sent/other/other/other/both',
    removeAdded: [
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
    fix: 'e1728ced9edde915a3315760a97b86ae388165e4',
    files: ['src/users/memory.ts'],
    test: 'src/users/profile.oracle.test.ts',
    title: 'other/sent/sent/sent/both',
    removeAdded: [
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
    fix: '3ff0b9fa01861d7689f3236478a29f5a7ad979de',
    files: ['src/usecases/picked-notes.ts'],
    test: 'src/usecases/picked-notes.oracle.test.ts',
    title: '同時追加・保存直前',
    removeAdded: ['      basePickedNoteIds: user.pickedNoteIds,'],
    failure:
      /^OracleViolation: picked-notes-confirmed violated at checkpoint "選択" \(law: 結果と保存順\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 493,
    fix: '18994422a3ade3ea9445640cda7757770e5bb3ac',
    files: ['src/users/memory.ts'],
    test: 'src/users/avatar.oracle.test.ts',
    title: 'old/other/next',
    removeAdded: ["    if (row.avatarId !== expected) return 'conflict';"],
    failure: /^OracleViolation: avatar-base violated at checkpoint "結果" \(law: 画像と予約\)\./,
  },
  {
    workspace: 'packages/adapters',
    pr: 493,
    fix: '18994422a3ade3ea9445640cda7757770e5bb3ac',
    files: ['src/users/memory.ts'],
    test: 'src/users/avatar.oracle.test.ts',
    title: 'old/other/none',
    removeAdded: ["    if (row.avatarId !== expected) return 'conflict';"],
    failure: /^OracleViolation: avatar-base violated at checkpoint "結果" \(law: 画像と予約\)\./,
  },
];

// 再現例に含まれない後続修正も、取り消す対象は各例で指定したファイルに限る。
const fixes = new Map();
for (const { pr, fix } of cases) {
  if (fixes.has(pr)) assert.equal(fixes.get(pr), fix, `#${pr} の修正コミットが一致しません`);
  fixes.set(pr, fix);
}
// SaveIcon と RefreshIcon を使っていた画面では、#495 で削除したアイコンの定義も一緒に戻す。
fixes.set(495, '512e742593a647711f104faa5c6085960b5925ee');
fixes.set(504, '778bcdda435e5a995497c7bfc58e0f0299240cab');
fixes.set(381, '470d60499b988278d26a97fb4088d3f02eeba8b8');
fixes.set(438, 'd2c9d153b66f66bae8ef677c39cec23075d974e4');
fixes.set(442, 'c7117f359b187da0fee35ae1fa28b63cece15353');
fixes.set(467, '43d253e6c43bf17c54101c6553e140bc3b39c649');

const root = resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
const head = git('rev-parse', 'HEAD').toString().trim();

function run(dir, { workspace, test, title, failure }, reverted) {
  const report = join(dir, reverted ? 'before.json' : 'after.json');
  rmSync(report, { force: true });
  const result = spawnSync(
    join(root, 'node_modules/.bin/vitest'),
    [
      'run',
      test,
      '-t',
      `(?:^| )${RegExp.escape(title)}$`,
      '--reporter=json',
      `--outputFile=${report}`,
    ],
    { cwd: join(dir, workspace), encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Vitest が ${result.signal} で停止しました`);
  const data = JSON.parse(readFileSync(report, 'utf8'));
  const tests = data.testResults
    .flatMap((suite) => suite.assertionResults)
    .filter((item) => item.status !== 'pending' && item.status !== 'skipped');
  assert.deepEqual(
    tests.map((item) => item.title),
    [title],
  );
  assert.equal(tests[0].status, reverted ? 'failed' : 'passed', tests[0].failureMessages[0]);
  assert.equal(result.status, reverted ? 1 : 0, result.stderr + result.stdout);
  if (reverted) assert.match(tests[0].failureMessages[0], failure);
}

// 同じ製品ファイルの後続修正だけを先に取り消す。検査ファイルは常に HEAD のまま。
function undo(
  dir,
  { workspace, files, removeAdded, instead, removeCondition, renamed = [], fix: target },
  fix,
) {
  const parent = git('rev-parse', `${fix}^`).toString().trim();
  console.log(`取り消す修正 ${parent} → ${fix}`);
  const diff = git(
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-color',
    '--default-prefix',
    fix,
    parent,
    '--',
    ...files.map((file) => `${workspace}/${file}`),
  ).toString();
  // 修正のあとで名前だけが変わった所は、取り消す差分を今の名前に読み替える。
  const patch = renamed.reduce((text, [before, after]) => text.replaceAll(before, after), diff);
  // 引数の追加まで戻すと、今の呼び出しでは別の理由で落ちる。指定した追加行だけを戻す。
  if (fix === target && (removeAdded || removeCondition)) {
    assert.equal(files.length, 1);
    const file = join(dir, workspace, files[0]);
    const source = readFileSync(file, 'utf8');
    // #471 の二つの比較は、新しい照合を加えたときに別々の行になった。
    // 当時の追加行にも存在する比較だけを一つ外し、ほかの条件は残す。
    let section;
    if (removeCondition) {
      const added = patch
        .split('\n')
        .filter((line) => line.startsWith('-') && line.includes(removeCondition));
      assert.equal(added.length, 1, `${fix} に追加された条件を特定できません`);
      section = `\n      ${removeCondition} &&\n`;
    } else {
      const reversed = removeAdded.map((line) => `-${line}`).join('\n');
      assert.ok(patch.includes(`\n${reversed}\n`), `指定した行は ${fix} の追加行ではありません`);
      section = `\n${removeAdded.join('\n')}\n`;
    }
    assert.equal(source.split(section).length, 2, `${file} で取り消す箇所を特定できません`);
    console.log('取り消す追加行', removeCondition ?? removeAdded);
    // 条件が一行の一部なら、構文と呼び出しを残して照合だけを無効にする。
    writeFileSync(
      file,
      source.replace(section, () => (instead ? `\n${instead}\n` : '\n')),
    );
    return;
  }
  execFileSync('git', ['apply', '--no-index'], { cwd: dir, input: patch });
}

console.log(`検査するコミット ${head}`);
for (const entry of cases) {
  const { workspace, fix, pr, title } = entry;
  const archive = git('archive', head, workspace, 'vitest.shared.ts', 'tsconfig.base.json');
  console.log(`#${pr} ${title}`);
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-replay-'));
  try {
    execFileSync('tar', ['-xf', '-'], { cwd: dir, input: archive });
    for (const path of ['node_modules', `${workspace}/node_modules`]) {
      symlinkSync(join(root, path), join(dir, path), 'dir');
    }
    run(dir, entry, false);
    for (const later of entry.undoFirst ?? []) {
      const next = fixes.get(later);
      assert.ok(next && next !== fix, `先に取り消す修正 #${later} を確認してください`);
      undo(dir, entry, next);
      run(dir, entry, false);
    }
    undo(dir, entry, fix);
    run(dir, entry, true);
    console.log('現行で成功、修正を取り消すと不具合を検出');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
