import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import confirmations from '../../api/src/confirmation-tests.json';
import { apiCallsIn, sources } from '../lib/testing/api-calls';

const SETTINGS_FORM = [
  'app/admin/settings/settings-form.test.tsx',
  'ほかの画面が先に変えていたら、書いたものを残して最新の設定を見せ、もう一度保存すると、見せた設定をもとに上書きする',
] as const;
const REFUSED_ROW = [
  'app/admin/disable-button.test.tsx',
  '「%s」を断られて、行が一覧から消えても、だれのことかとわけを一覧の上に出す',
] as const;
const OWN_CHOICE = {
  why: '確かめる値を送らず、自分の 1 項目だけを最後に選んだ値にするので、食い違わない',
};

/**
 * API は、確かめたときから対象が変わっていれば 409 で断る（apps/api/src/confirmation-tests.json の操作）。断られたあとの画面で、
 * 古い値を送り続けて何度押しても断られる、自分の前の保存をほかの画面の変更と取り違える、という間違いがくり返された。
 * ここに並べるのは、その操作を呼ぶファイルと、断られたあとを確かめるテスト（ファイルとテスト名）か、食い違わない理由。
 * 呼ぶ操作を足したら、次の 3 つを決めてテストを書き、ここに足す。
 * - 書いたものを残して、いまの内容を見せるか、読み直してもらうか
 * - もう一度押したときに、何をもとに送るか
 * - 自分の前の保存のあとに断られたら（応答だけが届かなかった、応答を待つ間にもう一度押した）、どう見せるか
 * browserApi をまるごと渡しているファイルは、どれを呼ぶか分からないので見つけられない。テストの中身が足りるかは、人が見る
 */
const AFTER_CONFLICT: Record<
  string,
  Record<string, readonly [string, string] | { why: string }>
> = {
  'app/admin/disable-button.tsx': {
    'admin.users': REFUSED_ROW,
  },
  'app/admin/revoke-access-button.tsx': {
    'admin.users.revokeAccess': {
      why: '何度しても同じ結果になり、確かめる値を送らないので、食い違わない',
    },
  },
  'app/admin/role-button.tsx': {
    'admin.users.update': REFUSED_ROW,
  },
  'app/admin/settings/about/site-guide-form.tsx': {
    'admin.siteGuide.update': [
      'app/admin/settings/about/site-guide-form.test.tsx',
      'ほかの管理者が先に変えていれば、最新の案内を見せ、書いたものは残す',
    ],
  },
  'app/admin/settings/announcement/announcement-form.tsx': {
    'admin.announcement.update': [
      'app/admin/settings/announcement/announcement-form.test.tsx',
      'ほかの画面で期限を外したら、競合後は終了の案内を消し、入力中の文は残す',
    ],
  },
  'app/admin/settings/login/login-settings-form.tsx': {
    'admin.loginSettings.update': [
      'app/admin/settings/login/login-settings-form.test.tsx',
      'ほかの管理者が先に変えていたら、保存せずに最新の設定を見せる',
    ],
  },
  'app/admin/settings/mail-templates/[kind]/mail-template-form.tsx': {
    'admin.mailTemplates.update': [
      'app/admin/settings/mail-templates/[kind]/mail-template-form.test.tsx',
      'ほかの画面が先に変えていたら、最新の文面を見せる',
    ],
  },
  // 次の 4 つの欄は、同じ部品（settings-frame.tsx）が保存する
  'app/admin/settings/mail/mail-settings-form.tsx': {
    'admin.mailSettings.update': SETTINGS_FORM,
  },
  'app/admin/settings/semantic-search/semantic-search-settings-form.tsx': {
    'admin.semanticSearchSettings.update': SETTINGS_FORM,
  },
  'app/admin/settings/settings-form.tsx': {
    'admin.settings.update': SETTINGS_FORM,
  },
  'app/admin/settings/sso/sso-settings-form.tsx': {
    'admin.ssoSettings.update': SETTINGS_FORM,
  },
  'app/admin/settings/usage-records/usage-records-form.tsx': {
    'admin.usageRecords.update': [
      'app/admin/settings/usage-records/usage-records-form.test.tsx',
      'ほかの管理者が先に変えていたら、保存せずに最新の設定を見せる',
    ],
  },
  'app/admin/transfer-notes-button.tsx': {
    'admin.users.transferNotes': [
      'app/admin/transfer-notes-button.test.tsx',
      '件数が変わったら止めて、前の応答がないときだけ監査ログに案内する（応答なし %s）',
    ],
  },
  'app/admin/webhooks/rotate-secret-button.tsx': {
    'admin.webhooks.rotateSecret': {
      why: '確かめる値を送らず、押すたびに新しい値に替わるので、食い違わない',
    },
  },
  'app/bookmarks/bookmark-review.tsx': {
    'notes.reviewBookmark': {
      why: '409 ではなく reviewed: false が返る。bookmark-review.oracle.test.tsx がすべての組み合わせを確かめる',
    },
  },
  'app/books/[id]/delete-book-button.tsx': {
    'books.delete': [
      'app/books/[id]/delete-book-button.test.tsx',
      '確認した版が古ければページを離れず再読み込みを促す',
    ],
  },
  'app/books/book-form.tsx': {
    books: [
      'app/books/book-form.test.tsx',
      '別の画面が先に改題しても、保存しようとした紹介文、見出し、章の順をコピーできる',
    ],
  },
  'app/me/notes/tasks/note-tasks.tsx': {
    'notes.update': [
      'app/me/notes/tasks/note-tasks.test.tsx',
      '一覧を開いたあとに本文が変わっていたら、何も書かずに一覧を読み直す',
    ],
  },
  'app/notes/[id]/add-to-book.tsx': {
    books: [
      'lib/book-membership.test.ts',
      '送る間にほかの画面が並びを変えていたら、その並びに送り直さない',
    ],
  },
  'app/notes/[id]/comments.tsx': {
    'comments.delete': [
      'app/notes/[id]/comments.test.tsx',
      '削除を確かめたときと版が違うときは最新の本文を表示し、確かめ直してから消す',
    ],
    'comments.update': [
      'app/notes/[id]/comments.test.tsx',
      '編集している間にほかの画面が書き直していれば、保存せずに最新の内容を見せ、もう一度押すと上書きする',
    ],
  },
  'app/notes/[id]/outdated-button.tsx': {
    'notes.changeStatus': [
      'app/notes/[id]/published-actions.test.tsx',
      '解除が競合したら案内を読み直し、押し直したときだけ新しい相手を送る',
    ],
  },
  'app/notes/[id]/pick-note-button.tsx': {
    'me.pickNotes': [
      'app/notes/[id]/pick-note-button.test.tsx',
      '読み直したあとに並びが変われば、確認した順に送っても変更済みにしない',
    ],
  },
  'app/notes/[id]/revisions/[number]/restore-button.tsx': {
    'revisions.restore': [
      'app/notes/[id]/revisions/[number]/restore-button.test.tsx',
      '下書きが変わったら、古い版を再送せずに確認を促す',
    ],
  },
  'app/notes/[id]/successor-picker.tsx': {
    notes: [
      'app/notes/[id]/outdated-notice.test.tsx',
      '差し替えが競合したら候補を保ち、最新の案内を確認してから保存する',
    ],
  },
  'app/notes/[id]/suggest-edit.tsx': {
    'readerSuggestions.create': [
      'app/notes/[id]/quote-comment.test.tsx',
      '修正を提案している間に公開し直されていたら、書いたものを残して本文を読み直し、もう一度押すと最新の版へ送る',
    ],
  },
  'app/notes/[id]/trash-button.tsx': {
    'notes.trash': [
      'app/notes/[id]/trash-button.test.tsx',
      '別の画面で更新されたら、移さずに再読み込みを案内する',
    ],
  },
  'app/notes/[id]/visibility-control.tsx': {
    notes: [
      'app/notes/[id]/visibility-control.test.tsx',
      'ほかの画面で公開範囲か人が変わっていて断られたら、選んだものを捨てて、いまの状態を出す',
    ],
    'notes.changeVisibility': [
      'app/notes/[id]/visibility-control.test.tsx',
      'ほかの画面で公開範囲か人が変わっていて断られたら、選んだものを捨てて、いまの状態を出す',
    ],
  },
  'app/notes/note-editor.tsx': {
    'notes.changeDraftRelations': [
      'lib/save-events.test.ts',
      'ほかで書かれていれば返ったいまの下書きを渡し、届いたか分からなければ失敗にする',
    ],
    'notes.publish': [
      'lib/autosave.test.ts',
      'ほかの画面で公開先が変わって止められたら（409）、手元の入力を残し、確かめた公開先といまの公開先を出す。自動保存は続ける',
    ],
    'notes.takeOver': [
      'app/notes/being-edited.test.tsx',
      '引き継ぐ前に交代していれば、交代後の人を表示して確認し直す',
    ],
    'notes.update': [
      'app/notes/left-editor.test.tsx',
      '「最新の内容を読み込む」は、押したときに読み直した内容を入れて、保存済みにする',
    ],
    'suggestions.apply': [
      'app/notes/note-suggestions.test.tsx',
      'ほかの画面が先に書いていて反映を断られたら、わけを見せ、元に戻してもほかの画面が書いた文を消さない',
    ],
  },
  'app/notes/note-review.tsx': {
    'reviews.start': [
      'app/notes/note-review.test.tsx',
      'ほかの画面で先に変わっていたら頼まず、最新の下書きに合わせて、もう一度押すとその版で頼む',
    ],
  },
  'app/requests/[id]/request-actions.tsx': {
    'operationRequests.approve': [
      'app/requests/[id]/request-actions.test.tsx',
      '対象が変わっていたら、わけを出して読み直し、新しい印で実行し直せる',
    ],
  },
  'app/settings/avatar-form.tsx': {
    'me.avatar.delete': [
      'app/settings/avatar-form.test.tsx',
      '別画面で画像が変わったら、削除済みにせず再確認を案内する',
    ],
    'me.avatar.set': [
      'app/settings/avatar-form.test.tsx',
      '置換の競合では表示中の画像を残し再確認を案内する',
    ],
  },
  'app/settings/display-name-form.tsx': {
    'me.update': [
      'app/welcome/welcome-form.test.tsx',
      'ほかの画面で先に変えていたら、読み直すよう知らせて移らず、もう一度押しても、ほかの画面の変更を上書きしない',
    ],
  },
  'app/settings/editor-mode-form.tsx': {
    'me.update': OWN_CHOICE,
  },
  'app/settings/language-form.tsx': {
    'me.update': OWN_CHOICE,
  },
  'app/settings/mail-form.tsx': {
    'me.update': OWN_CHOICE,
  },
  'app/settings/profile-form.tsx': {
    'me.update': [
      'app/settings/profile-form.test.tsx',
      'ほかの画面で先に変えていたら、読み直すよう知らせ、書いた文字を残す',
    ],
  },
  'app/settings/tokens/[tokenId]/revert/revert-writes.tsx': {
    'me.tokens.revert': [
      'app/settings/tokens/[tokenId]/revert/revert-writes.test.tsx',
      '別のタブで先に戻した場合、読み直して候補がなくなっても理由を残す',
    ],
  },
  'app/trash/trash-list.tsx': {
    'notes.purge': [
      'app/trash/trash-list.test.tsx',
      '%sが移し直しと重なったら、一覧を読み直すよう促す',
    ],
    'notes.restore': [
      'app/trash/trash-list.test.tsx',
      '%sが移し直しと重なったら、一覧を読み直すよう促す',
    ],
  },
  'lib/comment-sender.ts': {
    'comments.update': [
      'lib/comment-sender.test.ts',
      '応答だけが届かなかったあとに書き足したら、自分の前の保存をほかの画面の編集とは言わず、それをもとに書き直す',
    ],
  },
  'lib/save-events.ts': {
    'notes.changeDraftRelations': [
      'lib/save-events.test.ts',
      'ほかで書かれていれば返ったいまの下書きを渡し、届いたか分からなければ失敗にする',
    ],
    'notes.publish': [
      'lib/autosave.test.ts',
      'ほかの画面で公開先が変わって止められたら（409）、手元の入力を残し、確かめた公開先といまの公開先を出す。自動保存は続ける',
    ],
    'notes.update': [
      'lib/save-events.test.ts',
      '成功なら返った下書きを渡し（送った内容と比べるのは状態遷移）、409 ならいまの下書きを食い違いとして渡す',
    ],
    'suggestions.apply': [
      'app/notes/note-suggestions.test.tsx',
      'ほかの画面が先に書いていて反映を断られたら、わけを見せ、元に戻してもほかの画面が書いた文を消さない',
    ],
  },
  'lib/site-guide-seen.ts': {
    'me.update': OWN_CHOICE,
  },
};

it('確かめてから変える操作を呼ぶ画面はすべて、断られたあとの振る舞いを決めてある', () => {
  const callers = sources.flatMap(({ path, source }) => {
    const calls = apiCallsIn(source).flatMap(({ name, route }) =>
      (route ? `${route.method} ${route.path}` in confirmations : name !== 'browserApi')
        ? [name]
        : [],
    );
    return calls.length === 0 ? [] : [[path, calls]];
  });
  const decided = Object.entries(AFTER_CONFLICT).map(([path, calls]) => [path, Object.keys(calls)]);
  expect(
    Object.fromEntries(callers),
    '確かめてから変える操作の呼び出しを変えたら、断られたあとのテストを書き、app/conflicts.test.ts の AFTER_CONFLICT に足す',
  ).toEqual(Object.fromEntries(decided));
});

it('断られたあとを確かめるテストがある', () => {
  const missing = Object.values(AFTER_CONFLICT)
    .flatMap((calls) => Object.values(calls))
    .flatMap((after) => ('why' in after ? [] : [after]))
    .filter(([file, title]) => !readFileSync(file, 'utf8').includes(title));
  expect(missing).toEqual([]);
});
