import { IMAGE_EDITING_MAX_LENGTH } from '@knowledge/contract';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';

const { openImage, readEditing } = vi.hoisted(() => ({ openImage: vi.fn(), readEditing: vi.fn() }));
vi.mock('./image-canvas', () => ({ openImage }));
vi.mock('./api', () => ({ browserApi: { attachments: { editing: readEditing } } }));

import type { ImageEdit } from './image-edit';
import { editingOf, openPhoto } from './photo-source';

const flatUrl = '/files/edited/a.png';
const sourceUrl = '/files/original/a.png';
const saved = { edits: [{ tool: 'rotate' as const }], scale: '50' as const, type: 'image/webp' };
const opened = (name: string) => ({ source: name, type: 'image/png', width: 4, height: 3 });
const failed = { reason: 'load' };

oracleProperty({
  id: 'photo-source',
  owns: ['lib/photo-source.ts#openPhoto'],
  law: {
    statement:
      '自分が編集して保存した画像は、もとの画像と編集を組にして開く。どちらかが届かなければ、編集を重ねずに、見えているとおりの画像を開く。確定していない編集が残っていれば、それを重ねた画像だけを開く。開く画像がなければ、開けないわけを返す。',
    authority:
      'issue #645（保存して開き直しても注釈を 1 つずつ直せる。ぼかす前の画像を、気づかないうちに共有しない）',
    limits:
      '編集の返事 3 通り（ある・ない・読めない）、見えている画像・もとの画像を開けるか、残っている編集を重ねた画像 3 通り（ない・見えている画像・もとの画像）の組み合わせをすべて。',
  },
  histories: ['ある', 'ない', '読めない'].flatMap((editing) =>
    [true, false].flatMap((flat) =>
      [true, false].flatMap((source) =>
        [null, 'edited', 'original'].map((draftOn) => ({ editing, flat, source, draftOn })),
      ),
    ),
  ),
  label: ({ editing, flat, source, draftOn }) =>
    `残っている編集は ${draftOn}・編集は${editing}・見えている画像は${flat ? '開ける' : '開けない'}・もとの画像は${source ? '開ける' : '開けない'}`,
  model: ({ editing, flat, source, draftOn }) => {
    if (draftOn !== 'edited' && editing === 'ある' && source)
      return { image: opened(sourceUrl), sourceId: 'original', saved };
    if (draftOn === 'original') return { reason: 'unreadable' };
    return flat ? { image: opened(flatUrl), sourceId: 'edited', saved: null } : failed;
  },
  driver: async ({ editing, flat, source, draftOn }, observe) => {
    openImage.mockImplementation(async (url: string) =>
      (url === flatUrl ? flat : source) ? opened(url) : failed,
    );
    readEditing.mockImplementation(async ({ id }: { id: string }) => {
      if (editing === '読めない') throw new Error('届かない');
      return { editing: editing === 'ある' && id === 'edited' ? { ...saved, sourceUrl } : null };
    });
    const result = await openPhoto(flatUrl, draftOn, new AbortController().signal).catch(String);
    observe('開いた画像', result);
  },
  check: (_, trace, expected) =>
    differs('開いた画像', '組で開くか、見えているとおりに開く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '見えている画像に、もう一度編集を重ねる',
      history: {
        enumerated:
          '残っている編集は null・編集はある・見えている画像は開ける・もとの画像は開けない',
      },
      law: '組で開くか、見えているとおりに開く',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { image: opened(flatUrl), sourceId: 'edited', saved } })),
    },
    {
      name: '見えている画像に重ねた編集を、ぼかす前の画像に重ねる',
      history: {
        enumerated:
          '残っている編集は edited・編集はある・見えている画像は開ける・もとの画像は開ける',
      },
      law: '組で開くか、見えているとおりに開く',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { image: opened(sourceUrl), sourceId: 'original', saved },
        })),
    },
  ],
});

const output = { scale: '100', type: 'image/png' } as const;
/** 文字を 1 つ置いた編集の、文字を除いた長さ */
const frame = JSON.stringify({
  sourceId: 'original',
  edits: [{ tool: 'text', color: 'red', at: { x: 1, y: 2 }, text: '' }],
  ...output,
}).length;

oracleProperty({
  id: 'photo-editing-length',
  owns: ['lib/photo-source.ts#editingOf'],
  law: {
    statement:
      '編集は、API が受け取る長さまでは中身を変えずに添える。1 文字でも超えたら添えず、画像だけを保存できるようにする。',
    authority: 'issue #645（編集を保存できないときも、画像の保存は妨げない）',
    limits: '上限のちょうど前後と、短い編集。',
  },
  histories: [0, 5, IMAGE_EDITING_MAX_LENGTH - frame, IMAGE_EDITING_MAX_LENGTH - frame + 1],
  label: (length) => `文字が ${length} 字`,
  model: (length) => (length + frame <= IMAGE_EDITING_MAX_LENGTH ? length : null),
  driver: (length, observe) => {
    let result: unknown;
    try {
      const text = 'a'.repeat(length);
      const edits: ImageEdit[] = [{ tool: 'text', color: 'red', at: { x: 1, y: 2 }, text }];
      const made = editingOf('original', edits, output);
      const whole = JSON.stringify({ sourceId: 'original', edits, ...output });
      result = made === undefined ? null : made === whole ? length : '中身が違う';
    } catch (error) {
      result = String(error);
    }
    observe('添えた編集', result);
  },
  check: (_, trace, expected) =>
    differs('添えた編集', '上限までは添える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '超えても添える',
      history: { enumerated: `文字が ${IMAGE_EDITING_MAX_LENGTH - frame + 1} 字` },
      law: '上限までは添える',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 1 })),
    },
  ],
});
