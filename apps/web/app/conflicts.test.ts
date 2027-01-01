import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import confirmations from '../../api/src/confirmation-tests.json';
import { apiCallsIn, sources } from '../lib/testing/api-calls';

const SETTINGS_FORM =
  'app/admin/settings/settings-form.test.tsx「ほかの画面が先に変えていたら、書いたものを残して最新の設定を見せ、もう一度保存すると、見せた設定をもとに上書きする」';
const REFUSED_ROW =
  'app/admin/disable-button.test.tsx「「%s」を断られて、行が一覧から消えても、だれのことかとわけを一覧の上に出す」';
const OWN_CHOICE = '確かめる値を送らず、自分の 1 項目だけを最後に選んだ値にするので、食い違わない';

/**
 * API は、確かめたときから対象が変わっていれば 409 で断る（apps/api/src/confirmation-tests.json の操作）。断られたあとの画面で、
 * 古い値を送り続けて何度押しても断られる、自分の前の保存をほかの画面の変更と取り違える、という間違いがくり返された。
 * ここに並べるのは、その操作を呼ぶファイルと、断られたあとを確かめるテスト（ファイル「テスト名」）か、食い違わない理由。
 * 呼ぶ操作を足したら、次の 3 つを決めてテストを書き、ここに足す。
 * - 書いたものを残して、いまの内容を見せるか、読み直してもらうか
 * - もう一度押したときに、何をもとに送るか
 * - 自分の前の保存のあとに断られたら（応答だけが届かなかった、応答を待つ間にもう一度押した）、どう見せるか
 * browserApi をまるごと渡しているファイルは、どれを呼ぶか分からないので見つけられない。テストの中身が足りるかは、人が見る
 */
const AFTER_CONFLICT: Record<string, { calls: string[]; decided: string }> = {
  'app/admin/disable-button.tsx': { calls: ['admin.users'], decided: REFUSED_ROW },
  'app/admin/revoke-access-button.tsx': {
    calls: ['admin.users.revokeAccess'],
    decided: '何度しても同じ結果になり、確かめる値を送らないので、食い違わない',
  },
  'app/admin/role-button.tsx': { calls: ['admin.users.update'], decided: REFUSED_ROW },
  'app/admin/settings/about/site-guide-form.tsx': {
    calls: ['admin.siteGuide.update'],
    decided:
      'app/admin/settings/about/site-guide-form.test.tsx「ほかの管理者が先に変えていれば、最新の案内を見せ、書いたものは残す」',
  },
  'app/admin/settings/announcement/announcement-form.tsx': {
    calls: ['admin.announcement.update'],
    decided:
      'app/admin/settings/announcement/announcement-form.test.tsx「ほかの画面で期限を外したら、競合後は終了の案内を消し、入力中の文は残す」',
  },
  'app/admin/settings/login/login-settings-form.tsx': {
    calls: ['admin.loginSettings.update'],
    decided:
      'app/admin/settings/login/login-settings-form.test.tsx「ほかの管理者が先に変えていたら、保存せずに最新の設定を見せる」',
  },
  'app/admin/settings/mail-templates/[kind]/mail-template-form.tsx': {
    calls: ['admin.mailTemplates.update'],
    decided:
      'app/admin/settings/mail-templates/[kind]/mail-template-form.test.tsx「ほかの画面が先に変えていたら、最新の文面を見せる」',
  },
  // 次の 4 つの欄は、同じ部品（settings-frame.tsx）が保存する
  'app/admin/settings/mail/mail-settings-form.tsx': {
    calls: ['admin.mailSettings.update'],
    decided: SETTINGS_FORM,
  },
  'app/admin/settings/semantic-search/semantic-search-settings-form.tsx': {
    calls: ['admin.semanticSearchSettings.update'],
    decided: SETTINGS_FORM,
  },
  'app/admin/settings/settings-form.tsx': {
    calls: ['admin.settings.update'],
    decided: SETTINGS_FORM,
  },
  'app/admin/settings/sso/sso-settings-form.tsx': {
    calls: ['admin.ssoSettings.update'],
    decided: SETTINGS_FORM,
  },
  'app/admin/settings/usage-records/usage-records-form.tsx': {
    calls: ['admin.usageRecords.update'],
    decided:
      'app/admin/settings/usage-records/usage-records-form.test.tsx「ほかの管理者が先に変えていたら、保存せずに最新の設定を見せる」',
  },
  'app/admin/transfer-notes-button.tsx': {
    calls: ['admin.users.transferNotes'],
    decided:
      'app/admin/transfer-notes-button.test.tsx「件数が変わったら止めて、前の応答がないときだけ監査ログに案内する（応答なし %s）」',
  },
  'app/admin/webhooks/rotate-secret-button.tsx': {
    calls: ['admin.webhooks.rotateSecret'],
    decided: '確かめる値を送らず、押すたびに新しい値に替わるので、食い違わない',
  },
  'app/bookmarks/bookmark-review.tsx': {
    calls: ['notes.reviewBookmark'],
    decided:
      '409 ではなく reviewed: false が返る。bookmark-review.oracle.test.tsx がすべての組み合わせを確かめる',
  },
  'app/books/[id]/delete-book-button.tsx': {
    calls: ['books.delete'],
    decided:
      'app/books/[id]/delete-book-button.test.tsx「確認した版が古ければページを離れず再読み込みを促す」',
  },
  'app/books/book-form.tsx': {
    calls: ['books'],
    decided:
      'app/books/book-form.test.tsx「別の画面が先に改題しても、保存しようとした紹介文、見出し、章の順をコピーできる」',
  },
  'app/notes/[id]/add-to-book.tsx': {
    calls: ['books'],
    decided:
      'lib/book-membership.test.ts「送る間にほかの画面が並びを変えていたら、その並びに送り直さない」',
  },
  'app/notes/[id]/comments.tsx': {
    calls: ['comments.delete', 'comments.update'],
    decided:
      'app/notes/[id]/comments.test.tsx「編集している間にほかの画面が書き直していれば、保存せずに最新の内容を見せ、もう一度押すと上書きする」',
  },
  'app/notes/[id]/outdated-button.tsx': {
    calls: ['notes.changeStatus'],
    decided:
      'app/notes/[id]/published-actions.test.tsx「解除が競合したら案内を読み直し、押し直したときだけ新しい相手を送る」',
  },
  'app/notes/[id]/pick-note-button.tsx': {
    calls: ['me.pickNotes'],
    decided:
      'app/notes/[id]/pick-note-button.test.tsx「読み直したあとに並びが変われば、確認した順に送っても変更済みにしない」',
  },
  'app/notes/[id]/revisions/[number]/restore-button.tsx': {
    calls: ['revisions.restore'],
    decided:
      'app/notes/[id]/revisions/[number]/restore-button.test.tsx「下書きが変わったら、古い版を再送せずに確認を促す」',
  },
  'app/notes/[id]/successor-picker.tsx': {
    calls: ['notes'],
    decided:
      'app/notes/[id]/outdated-notice.test.tsx「差し替えが競合したら候補を保ち、最新の案内を確認してから保存する」',
  },
  'app/notes/[id]/trash-button.tsx': {
    calls: ['notes.trash'],
    decided:
      'app/notes/[id]/trash-button.test.tsx「別の画面で更新されたら、移さずに再読み込みを案内する」',
  },
  'app/notes/[id]/visibility-control.tsx': {
    calls: ['notes', 'notes.changeVisibility'],
    decided:
      'app/notes/[id]/visibility-control.test.tsx「ほかの画面で公開範囲か人が変わっていて断られたら、選んだものを捨てて、いまの状態を出す」',
  },
  'app/notes/note-editor.tsx': {
    calls: ['notes.changeDraftRelations', 'notes.publish', 'notes.takeOver', 'notes.update'],
    decided:
      'app/notes/left-editor.test.tsx「「最新の内容を読み込む」は、押したときに読み直した内容を入れて、保存済みにする」',
  },
  'app/requests/[id]/request-actions.tsx': {
    calls: ['operationRequests.approve'],
    decided:
      'app/requests/[id]/request-actions.test.tsx「対象が変わっていたら、わけを出して読み直し、新しい印で実行し直せる」',
  },
  'app/settings/avatar-form.tsx': {
    calls: ['me.avatar.delete', 'me.avatar.set'],
    decided:
      'app/settings/avatar-form.test.tsx「別画面で画像が変わったら、削除済みにせず再確認を案内する」',
  },
  'app/settings/display-name-form.tsx': {
    calls: ['me.update'],
    decided:
      'app/welcome/welcome-form.test.tsx「ほかの画面で先に変えていたら、読み直すよう知らせて移らず、もう一度押しても、ほかの画面の変更を上書きしない」',
  },
  'app/settings/editor-mode-form.tsx': { calls: ['me.update'], decided: OWN_CHOICE },
  'app/settings/language-form.tsx': { calls: ['me.update'], decided: OWN_CHOICE },
  'app/settings/mail-form.tsx': { calls: ['me.update'], decided: OWN_CHOICE },
  'app/settings/profile-form.tsx': {
    calls: ['me.update'],
    decided:
      'app/settings/profile-form.test.tsx「ほかの画面で先に変えていたら、読み直すよう知らせ、書いた文字を残す」',
  },
  'app/settings/tokens/[tokenId]/revert/revert-writes.tsx': {
    calls: ['me.tokens.revert'],
    decided:
      'app/settings/tokens/[tokenId]/revert/revert-writes.test.tsx「別のタブで先に戻した場合、読み直して候補がなくなっても理由を残す」',
  },
  'app/trash/trash-list.tsx': {
    calls: ['notes.purge', 'notes.restore'],
    decided: 'app/trash/trash-list.test.tsx「%sが移し直しと重なったら、一覧を読み直すよう促す」',
  },
  'lib/comment-sender.ts': {
    calls: ['comments.update'],
    decided:
      'lib/comment-sender.test.ts「応答だけが届かなかったあとに書き足したら、自分の前の保存をほかの画面の編集とは言わず、それをもとに書き直す」',
  },
  'lib/save-events.ts': {
    calls: ['notes.changeDraftRelations', 'notes.publish', 'notes.update'],
    decided: 'note-editor.tsx が送った結果を渡す',
  },
  'lib/site-guide-seen.ts': { calls: ['me.update'], decided: OWN_CHOICE },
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
  expect(
    Object.fromEntries(callers),
    '確かめてから変える操作の呼び出しを変えたら、断られたあとのテストを書き、app/conflicts.test.ts の AFTER_CONFLICT に足す',
  ).toEqual(
    Object.fromEntries(Object.entries(AFTER_CONFLICT).map(([path, { calls }]) => [path, calls])),
  );
});

it('断られたあとを確かめるテストがある', () => {
  const missing = Object.values(AFTER_CONFLICT).flatMap(({ decided }) => {
    const [, file, title] = /^(\S+\.test\.tsx?)「(.+)」$/.exec(decided) ?? [];
    if (file === undefined || title === undefined) return [];
    return readFileSync(file, 'utf8').includes(title) ? [] : [decided];
  });
  expect(missing).toEqual([]);
});
