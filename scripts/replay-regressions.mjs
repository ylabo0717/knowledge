/**
 * node scripts/replay-regressions.mjs （pnpm install 済みで、下記の修正とその親を含む履歴が必要）
 * HEAD の検査を一時ディレクトリで実行し、製品の修正だけを取り消すと同じ検査が想定した理由で落ちるか確かめる。
 */
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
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
    undoFirst: [385],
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
    fix: '9ec12cd788acaf7870e4d6532cd1e5ac00c8d971',
    files: ['app/books/book-form.tsx'],
    test: 'app/books/book-form.test.tsx',
    title: '保存を待つ間に離れ、保存できたあとに戻ってきたら、続けて編集できる',
    failure: /^AssertionError: expected <a href="\/books\/book-1" .*<\/a> to be undefined/,
  },
  {
    workspace: 'apps/web',
    pr: 369,
    undoFirst: [394],
    fix: '22a6b762abb4317f95181c6ae219529bb42cbe41',
    files: ['app/notes/[id]/successor-picker.tsx'],
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '候補が変わったら最新の題と抜粋を示し、選び直すまで保存しない',
    failure: /^AssertionError: expected 'リンク先が変わった.* to contain '別地域'/,
  },
  {
    workspace: 'apps/web',
    pr: 370,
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
    undoFirst: [389, 382],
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
    fix: '1bfa29acfa3d12d85af2c7dbf966bc90f7f5bf46',
    files: ['app/notes/publish-dialog.tsx'],
    test: 'app/notes/publish-dialog.test.tsx',
    title: '同名のリンク先を調べる間は公開を送らず、結果を知らせてから確定できる',
    failure:
      /^AssertionError: expected \[ \{ type: 'publish', …\(3\) \} \] to have a length of \+0 but got 1/,
  },
  {
    workspace: 'apps/web',
    pr: 383,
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
    undoFirst: [389],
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
    failure: /^Error: 「原寸で確認」のボタンがない/,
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
    fix: '3b31276ae8fb955e8d2d2d807c050afd5491df34',
    files: ['app/me/download-notes.tsx'],
    test: 'app/me/download-notes.test.tsx',
    title: '同じ原稿を開き直した後に、閉じた確認の本文が届いても表示しない',
    failure: /^Error: 本文を確認/,
  },
  {
    workspace: 'apps/web',
    pr: 387,
    fix: '7872f02cb57d0bace3fa66d7f4fae77d53e1cadd',
    files: ['app/notes/[id]/side-reactions.tsx'],
    test: 'app/notes/[id]/note-reactions.test.tsx',
    title: 'ノートのリンクには、開いていたコメントや見出しを含めない',
    failure:
      /^AssertionError: expected "vi\.fn\(\)" to not be called at all, but actually been called 1 times/,
  },
  {
    workspace: 'apps/web',
    pr: 392,
    fix: 'b3ca5e5b6d76359cce2551a34e4b57c878c429e0',
    files: ['app/notes/[id]/outdated-message.tsx'],
    test: 'app/notes/[id]/outdated-notice.test.tsx',
    title: '循環した案内をたどるリンクは出さず、持ち主は案内を外せる',
    failure: /^AssertionError: expected '\/notes\/n-2' to be undefined/,
  },
  {
    workspace: 'apps/web',
    pr: 394,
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
    undoFirst: [394],
    fix: '097c12263e432fc5e1d59c31775c2b7a65160143',
    files: ['app/books/book-form.tsx'],
    test: 'app/books/book-form.test.tsx',
    title: '別の画面が先に改題しても、保存しようとした紹介文、見出し、章の順をコピーできる',
    failure: /^AssertionError: expected .* to contain '保存していません'/,
  },
  {
    workspace: 'apps/web',
    pr: 395,
    fix: 'ace9c9cb1f2036656b4bb9512b3dc39f0a48e8a6',
    files: ['app/books/[id]/page.tsx'],
    test: 'app/books/[id]/book-pages.test.tsx',
    title: '読めないノートの件数と編集上の位置は本の持ち主だけに示す',
    failure: /^AssertionError: expected .* to contain '4 件中 2 件のノートを読めません'/,
  },
  {
    workspace: 'apps/web',
    pr: 398,
    fix: 'a4abc6abace69ac005063d7cd81d506ab8c35d3f',
    files: ['app/notes/[id]/comments.tsx', 'app/notes/[id]/quote-comment.tsx', 'lib/body-quote.ts'],
    test: 'app/notes/[id]/quote-comment.test.tsx',
    title: '同じ版で本文へ移れるときも、引用の横に節と列、版へのリンクを示す',
    failure: /^AssertionError: expected [\s\S]* to contain '案 A'/,
  },
  {
    workspace: 'apps/web',
    pr: 397,
    fix: '2a011bb3d0a5c814a3ff2a87630db88f0be9dec5',
    files: ['app/note-item.tsx'],
    test: 'app/home-note-item.test.tsx',
    title: '改題後の初回掲載は当時の題と現在のタイトルを分け、各版の変更点へ進める',
    failure: /^AssertionError: expected .* to contain 'フィードに載ったときのタイトル「介護休暇」'/,
  },
  {
    workspace: 'packages/core',
    pr: 399,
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
];

// 再現例に含まれない後続修正も、取り消す対象は各例で指定したファイルに限る。
const fixes = new Map(cases.map(({ pr, fix }) => [pr, fix]));
fixes.set(381, '470d60499b988278d26a97fb4088d3f02eeba8b8');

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
function undo(dir, { workspace, files }, fix) {
  const parent = git('rev-parse', `${fix}^`).toString().trim();
  console.log(`取り消す修正 ${parent} → ${fix}`);
  const patch = git(
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-color',
    '--default-prefix',
    fix,
    parent,
    '--',
    ...files.map((file) => `${workspace}/${file}`),
  );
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
