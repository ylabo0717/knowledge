import type { MailSettings } from './api';

/** メールの通信の暗号化の、画面での言葉（MailSettingsForm） */
export const securityLabels = {
  tls: 'securityTls',
  starttls: 'securityStarttls',
  opportunistic: 'securityOpportunistic',
} as const satisfies Record<MailSettings['security'], string>;
