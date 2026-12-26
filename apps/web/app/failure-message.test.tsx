import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import { FailureMessage } from './failure-message';

const shown = (message: string) =>
  renderToStaticMarkup(
    <WithMessages>
      <FailureMessage>{message}</FailureMessage>
    </WithMessages>,
  );

it('ログインが切れたか、本人確認が要るための失敗にだけ、書きかけの入力を残したままログインし直せるよう、別のタブで開くログインの画面へのリンクを添える', () => {
  const expired = wordsIn('ApiErrors')('UNAUTHORIZED');
  const link =
    '<a href="/login" target="_blank" class="underline underline-offset-3 whitespace-nowrap" rel="noopener">ログインの画面を開く</a>';
  expect(shown(expired)).toBe(`${expired} ${link}`);
  // 自動保存の失敗のように、ほかの文に続けたとき
  const saveFailed = `${expired}最後に保存できたのは 12:34 です。`;
  expect(shown(saveFailed)).toBe(`${saveFailed} ${link}`);
  const unconfirmed = wordsIn('ApiErrors')('RECENT_LOGIN_REQUIRED');
  expect(shown(unconfirmed)).toBe(
    `${unconfirmed} ${link.replace('"/login"', '"/login?confirm=1"')}`,
  );
  expect(shown('いいねできませんでした。')).toBe('いいねできませんでした。');
});
