import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { webhookFailureText, webhookState } from './webhook-display';

describe('Webhook の送り先の表示', () => {
  it('続けて失敗していれば失敗、1 度も届いていなければ未送信、ほかは届いている', () => {
    const deliveredAt = '2026-12-15T01:00:00.000Z';
    expect(webhookState({ attempts: 0, lastDeliveredAt: null })).toBe('unsent');
    expect(webhookState({ attempts: 0, lastDeliveredAt: deliveredAt })).toBe('delivered');
    expect(webhookState({ attempts: 1, lastDeliveredAt: null })).toBe('failing');
    expect(webhookState({ attempts: 1, lastDeliveredAt: deliveredAt })).toBe('failing');
  });

  it('失敗の分類を、画面の言語の説明にする', () => {
    const ja = wordsIn('Webhooks');
    expect(webhookFailureText('HTTP_500', ja)).toBe('応答が HTTP 500');
    expect(webhookFailureText('TIMEOUT', ja)).toBe('時間内に応答なし');
    expect(webhookFailureText('CONNECTION_FAILED', ja)).toBe('接続できない');
    expect(webhookFailureText('ADDRESS_NOT_ALLOWED', ja)).toBe('送信が許可されていないアドレス');
    expect(webhookFailureText('HOST_NOT_ALLOWED', ja)).toBe(
      'サーバーの設定で許可されていないホスト',
    );
    expect(webhookFailureText('SECRET_UNREADABLE', ja)).toBe(
      '署名の値を読み出せないため、交換が必要',
    );
    expect(webhookFailureText('HTTP_404', wordsIn('Webhooks', 'en'))).toBe('HTTP 404 response');
  });
});
