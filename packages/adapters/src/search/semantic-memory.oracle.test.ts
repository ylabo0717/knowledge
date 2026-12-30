import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryUserRepository } from '../users/memory.js';
import { MemorySearchIndex } from './memory.js';
import { MemorySemanticIndex } from './semantic-memory.js';

const sources = ['題', 'ファイル名', '近い節', '遠い節', 'なし'] as const;
const histories = sources.flatMap((source) =>
  [false, true].flatMap((filtered) => [false, true].map((timed) => ({ source, filtered, timed }))),
);

oracleProperty({
  id: 'semantic-attachment-answer',
  owns: ['src/search/semantic-memory.ts#MemorySemanticIndex.attachmentHits'],
  law: {
    statement: '日付と答えの条件をどちらも満たす添付の節のうち、近い方を選ぶ。',
    authority: '#253 の節ごとの絞り込みと #252 の日時条件の併用',
    limits: '添付は 1 件で 2 節。PostgreSQL は共通テストで確認する。',
  },
  histories,
  label: ({ source, filtered, timed }) => `${source} 答え${filtered} 日付${timed}`,
  model: ({ source, filtered, timed }) => {
    const both = !filtered || source === '題' || source === 'ファイル名';
    if (!timed && (both || source === '近い節')) return ['近い'];
    if (both || source === '遠い節') return ['遠い'];
    return [];
  },
  driver: async ({ source, filtered, timed }, observe) => {
    const users = new MemoryUserRepository();
    const ownerId = users.insert({ handle: 'user' });
    const documents = new MemorySearchIndex(users);
    const index = new MemorySemanticIndex(documents);
    const mark = (where: string) => (source === where ? '上限' : '');
    const near = `近い 2023年 ${mark('近い節')}`;
    const far = `遠い 2024年 ${mark('遠い節')}`;
    try {
      await documents.upsert({
        noteId: 'a',
        ownerId,
        title: `表${mark('題')}`,
        body: '',
        headings: [],
        attachmentIds: ['f'],
        visibility: 'public',
        readerIds: [],
        tagKeys: [],
        updatedAt: new Date(0),
        revision: 1,
        aiGenerated: false,
        outdated: false,
      });
      await documents.upsertAttachment({
        attachmentId: 'f',
        filename: `表${mark('ファイル名')}.pdf`,
        text: near + far,
      });
      await index.beginGeneration(
        {
          id: 'g',
          model: { name: 'test', revision: '1', dimensions: 2 },
          inputFormat: 1,
          chunking: 1,
        },
        new Date(0),
      );
      await index.replaceAttachment('f', 'g', [
        { index: 0, embedding: [1, 0], excerpt: near },
        { index: 1, embedding: [0.8, 0.6], excerpt: far },
      ]);
      const hits = await index.search({
        readableBy: ownerId,
        vector: [1, 0],
        generation: 'g',
        minSimilarity: 0.5,
        limit: 1,
        withAttachments: true,
        times: timed ? [{ unit: 'year', values: [2024] }] : [],
        ...(filtered ? { supportsAnswer: (section: string) => section.includes('上限') } : {}),
      });
      observe(
        '節',
        hits.map((hit) => ('attachment' in hit ? hit.attachment.text.slice(0, 2) : '本文')),
      );
    } catch (error) {
      observe('節', String(error));
    }
  },
  check: (_, trace, expected) => differs('節', '選択', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '日付に合わない節を返す',
      history: { enumerated: 1 },
      law: '選択',
      corrupt: () => [{ checkpoint: '節', value: ['近い'] }],
    },
  ],
});
