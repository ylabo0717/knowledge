import type { NoteOwner } from '@knowledge/core';
import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { describeSearchIndex } from './contract.js';
import { PostgresSearchIndex } from './postgres.js';
import { describeSemanticIndex } from './semantic-contract.js';
import { PostgresSemanticIndex } from './semantic-postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  /** ノートの持ち主にするユーザーを作る。持ち主のユーザー名での絞り込みは users を引く */
  async function insertOwner(): Promise<NoteOwner> {
    const id = uuidV7Ids.newId();
    const handle = `user-${id}`;
    await testDb.db.insert(schema.users).values({
      id,
      email: `${handle}@example.com`,
      handle,
      displayName: 'テスト 太郎',
    });
    return { id, handle, displayName: 'テスト 太郎', disabled: false };
  }

  describeSearchIndex('postgres', async () => ({
    index: new PostgresSearchIndex(testDb.db),
    owner: await insertOwner(),
    other: await insertOwner(),
  }));

  describeSemanticIndex('postgres', async () => ({
    index: new PostgresSemanticIndex(testDb.db),
    documents: new PostgresSearchIndex(testDb.db),
    owner: await insertOwner(),
    other: await insertOwner(),
    dimensions: schema.EMBEDDING_DIMENSIONS,
  }));
});
