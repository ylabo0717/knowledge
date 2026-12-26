import type { AuditEntry } from '@knowledge/core';
import { uuidV7Ids } from '../ids/uuidv7.js';

/** 監査ログの 1 行。各モジュールが、自分の変更と同じトランザクションで書く */
export const auditRow = ({ at, ...audit }: AuditEntry) => ({
  id: uuidV7Ids.newId(),
  ...audit,
  createdAt: at,
});
