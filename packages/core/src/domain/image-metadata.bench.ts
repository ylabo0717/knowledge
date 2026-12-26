import { test } from 'vitest';
import { stripImageMetadata } from './image-metadata.js';

/**
 * 小さなセグメントを並べた 20 MiB の JPEG からメタデータを除く速さ。1 秒ほどで終わるのが目安
 * （セグメントごとに出力をつなぎ直すと、2 乗の時間がかかる）。CI では走らせず、`pnpm --filter @knowledge/core bench` で測る
 */
const jpegOf = (unit: Uint8Array) => {
  const input = new Uint8Array(20 * 1024 * 1024);
  input.set([0xff, 0xd8]);
  let at = 2;
  for (; at + unit.length <= input.length - 2; at += unit.length) input.set(unit, at);
  input.set([0xff, 0xd9], at);
  return input.subarray(0, at + 2);
};

test('stripImageMetadata: 小さなセグメントが大量に並んだ 20 MiB の JPEG', async ({ bench }) => {
  const keptOnly = jpegOf(Uint8Array.of(0xff, 0xdb, 0, 2));
  const alternating = jpegOf(Uint8Array.of(0xff, 0xdb, 0, 2, 0xff, 0xfe, 0, 2));
  await bench.compare(
    bench('残すものだけ', () => {
      stripImageMetadata(keptOnly, 'image/jpeg');
    }),
    bench('残すものと除くものが交互に', () => {
      stripImageMetadata(alternating, 'image/jpeg');
    }),
  );
});
