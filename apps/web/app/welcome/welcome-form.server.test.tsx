// サーバーと同じく document のない環境で描く（jsdom の中では「?」の部品がブラウザーだと判断し、サーバー用に描けない）
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { WelcomeForm } from './welcome-form';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

it('保存処理が動くまでは、表示名を入力・送信できない', () => {
  const html = renderToStaticMarkup(
    <WithMessages>
      <WelcomeForm me={{ id: 'u', displayName: '山田', disabled: false }} next="/" />
    </WithMessages>,
  );
  // 欄をまとめて止める fieldset の中に、表示名の欄と送信のボタンがある
  expect(html).toMatch(
    /<fieldset[^>]* disabled=""[^>]*>(?:(?!<\/fieldset>).)*name="displayName"(?:(?!<\/fieldset>).)*type="submit"/s,
  );
});
