import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { animatedImage } from './image-animation';

const histories = [];
for (const type of ['image/png', 'image/webp']) {
  for (const extra of [0, 1, 2]) {
    for (const frames of [0, 1, 4]) {
      for (const padding of [0, 1, 2, 17]) {
        for (const decoy of [false, true])
          histories.push({ type, extra, frames, padding, decoy, truncated: false });
      }
    }
    histories.push({ type, extra, frames: 1, padding: 3, decoy: false, truncated: true });
  }
}

oracleProperty({
  id: 'animated-image',
  owns: ['lib/image-animation.ts#animatedImage'],
  law: {
    statement:
      'キャンバスで静止画になる APNG とアニメーション WebP は編集前に止める。画像データ内の同じ文字列では止めない。',
    authority: '#341 N01、image-metadata.test.ts の PNG と WebP のチャンク',
    limits:
      'API が種類を判定した画像のチャンク構造（途中に奇数長のチャンクを0～2個）だけを調べる。画素の復号はブラウザーで確かめる。',
  },
  histories,
  label: (h) => [h.type, h.frames, h.padding, h.decoy, h.extra].join('/'),
  model: (h) => h.frames > 0,
  driver: ({ type, frames, padding, decoy, truncated, extra }, observe) => {
    let result: unknown;
    try {
      const png = type === 'image/png';
      const chunk = (name: string, data: Buffer) => {
        const length = Buffer.alloc(4);
        if (png) length.writeUInt32BE(data.length);
        else length.writeUInt32LE(data.length);
        const tag = Buffer.from(name);
        return Buffer.concat([
          ...(png ? [length, tag] : [tag, length]),
          data,
          Buffer.alloc(png ? 4 : data.length % 2),
        ]);
      };
      const bytes = Buffer.concat([
        Buffer.alloc(png ? 8 : 12),
        chunk(png ? 'IHDR' : 'VP8X', Buffer.alloc(padding)),
        ...[
          chunk(png ? 'sRGB' : 'ICCP', Buffer.alloc(png ? 1 : 3)),
          chunk(png ? 'pHYs' : 'JUNK', Buffer.alloc(9)),
        ].slice(0, extra),
        ...(frames
          ? [
              chunk(png ? 'acTL' : 'ANIM', Buffer.alloc(8)),
              ...Array.from({ length: frames }, () =>
                chunk(png ? 'fcTL' : 'ANMF', Buffer.alloc(20)),
              ),
            ]
          : []),
        chunk(png ? 'IDAT' : 'VP8 ', Buffer.from(decoy ? 'acTLANMFANIM' : 'image')),
      ]);
      // 動きを示すチャンクの先頭だけ届いた場合も、編集できると判断しない。
      const headerEnd = bytes.indexOf(png ? 'acTL' : 'ANIM') + (png ? 4 : 8);
      result = animatedImage(type, truncated ? bytes.subarray(0, headerEnd) : bytes);
    } catch (e) {
      result = { threw: String(e) };
    }
    observe('編集前', result);
  },
  check: (_, trace, expected) =>
    differs('編集前', '静止画化を防ぐ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'WebP の動画を静止画として開く',
      history: { enumerated: 'image/webp/4/1/false/2' },
      law: '静止画化を防ぐ',
      corrupt: () => [{ checkpoint: '編集前', value: false }],
    },
  ],
});
