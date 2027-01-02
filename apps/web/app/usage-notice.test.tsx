import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { UsageNotice } from './usage-notice';

const shown = (keepSearchWords: boolean | null, place: 'welcome' | 'about' = 'about') =>
  renderToStaticMarkup(
    <WithMessages>
      <UsageNotice settings={keepSearchWords === null ? null : { keepSearchWords }} place={place} />
    </WithMessages>,
  );

it('リンクを開かなくても、目的・記録するもの・誰に見えるかが分かる', () => {
  const html = shown(true);
  expect(html).toContain('使いにくいところを見つけて直すため');
  expect(html).toContain('検索した言葉などを記録しています');
  expect(html).toContain('管理者が分析に使う AI');
  expect(html).toContain('誰の記録かは渡しません');
  expect(html).toContain('誰の記録かを推測できることがあります');
  expect(html).toContain('href="/usage-records"');
  expect(html).not.toContain('target=');
});

it('検索した言葉を残さない設定なら、言葉を記録するとも、管理者に見えるとも書かない', () => {
  const html = shown(false);
  expect(html).toContain('検索した回数などを記録しています');
  expect(html).not.toContain('言葉');
});

it('入力の途中の画面では、書きかけを残すため、全文を新しいタブで開く', () => {
  expect(shown(true, 'welcome')).toContain('target="_blank"');
});

it('残し方を読み込めなければ、残し方によらないことと、全文へのリンクだけを出す', () => {
  const html = shown(null);
  expect(html).toContain('利用状況を記録しています');
  expect(html).toContain('href="/usage-records"');
  expect(html).not.toContain('言葉');
});
