import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { LABEL_INK } from '../lib/image-edit';

/**
 * 文字の色と、それを載せる面の色の組を、すべて調べる。
 * 画面の巡回（every-page.spec.ts）は出ている組しか見ないので、まだどの画面にもない組や、重ねたときだけの色はここで確かめる。
 * 色を変えるか足すときは、下の一覧に、載せてよい面と一緒に書く
 */
const css = readFileSync(new URL('./globals.css', import.meta.url), 'utf8');
const raw = new Map(
  [...css.matchAll(/^\s*--([\w-]+):\s*(#[0-9a-f]{6});/gim)].map(([, name, hex]) => [name, hex]),
);
// ほかの色を指すだけの別名（--color-surface）は、指す先で確かめるので数えない
const colors = new Map(
  [...css.matchAll(/^\s*--color-([\w-]+):\s*var\(--(?!color-)([\w-]+)\);/gm)].map(
    ([, name, from]) => [name, raw.get(from)],
  ),
);

/** WCAG の相対輝度 */
const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [light = 0, dark = 0] = [colors.get(a), colors.get(b)]
    .map((hex, index) => {
      if (!hex) throw new Error(`globals.css に色 ${[a, b][index]} がない`);
      return luminance(hex);
    })
    .sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/** 何も意味しない面。どの文字も載る */
const plain = ['bg', 'canvas', 'subtle-bg', 'dim-bg'];
/** 意味のある面。ふつうの文字・補足・リンクのほかは、同じ意味の文字だけを載せる（知らせの中の赤い文字は、知らせも赤くする） */
const meaningful = ['accent-soft', 'notice-bg', 'danger-bg', 'ai-bg', 'added-bg'];
/** 文字の色と、載せてよい面 */
const surfaces: Record<string, string[]> = {
  fg: [...plain, ...meaningful, 'heat-1', 'heat-2', 'heat-3'],
  bg: ['fg'],
  muted: [...plain, ...meaningful],
  accent: [...plain, ...meaningful],
  danger: [...plain, 'danger-bg'],
  added: [...plain, 'added-bg'],
  ai: [...plain, 'ai-bg'],
  'on-primary': ['primary', 'primary-hover', 'danger', 'heat-4'],
  'code-keyword': ['dim-bg'],
  'code-string': ['dim-bg'],
  'code-comment': ['dim-bg'],
  'code-number': ['dim-bg'],
  'code-function': ['dim-bg'],
  'code-variable': ['dim-bg'],
  'avatar-1-fg': ['avatar-1-bg'],
  'avatar-2-fg': ['avatar-2-bg'],
  'avatar-3-fg': ['avatar-3-bg'],
  'avatar-4-fg': ['avatar-4-bg'],
  'avatar-5-fg': ['avatar-5-bg'],
};
// 画像に置く番号と文字
for (const [ground, ink] of Object.entries(LABEL_INK)) {
  surfaces[`mark-${ink}`] = [...(surfaces[`mark-${ink}`] ?? []), `mark-${ground}`];
}
/** 文字にも、文字を載せる面にも使わない色（線・塗り・図） */
const decorative = [
  ...['border', 'border-strong', 'brand', 'notice', 'chart-1', 'chart-2', 'chart-3'],
  ...['grass-0', 'grass-1', 'grass-2', 'grass-3', 'grass-4'],
];

it('どの色も、文字・文字を載せる面・どちらでもない色のどれかに分けてある', () => {
  const sorted = [...Object.keys(surfaces), ...Object.values(surfaces).flat(), ...decorative];
  expect(new Set(sorted)).toEqual(new Set(colors.keys()));
});

it('文字の色は、載せてよいどの面の上でも 4.5:1 以上のコントラストがある', () => {
  const unreadable = Object.entries(surfaces).flatMap(([text, on]) =>
    on
      .filter((surface) => contrast(text, surface) < 4.5)
      .map((surface) => `${text} / ${surface}: ${contrast(text, surface).toFixed(2)}`),
  );
  expect(unreadable).toEqual([]);
});
