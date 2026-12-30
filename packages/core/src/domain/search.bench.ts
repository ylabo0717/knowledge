import { test } from 'vitest';
import { searchEvidence } from './search.js';

/**
 * 本文の上限近く（1 MiB）のノートで、検索の結果の根拠（抜粋と節）を作る速さ。
 * 一致ごとに隠れた範囲を先頭から調べ直したり、閉じていない書き方ごとに本文の終わりまで探し直したりすると数十秒かかり、
 * その間 API のほかの要求も止まる。本文の長さに比例する手間なら数十ミリ秒が目安。CI では走らせず、`pnpm --filter @knowledge/core bench` で測る
 */
const headings = [{ depth: 2, text: 'a', anchor: 'a', offset: 0 }];

test('searchEvidence: 6 万個のリンクの行き先に 1 文字の検索が一致する本文', async ({ bench }) => {
  const published = { title: '', body: `## a\n\n${'[a](/h/h/h/h/h)\n'.repeat(60_000)}`, headings };
  await bench('画面に出る一致がない', () => {
    searchEvidence(published, ['h']);
  }).run();
});

test('searchEvidence: 行き先だけのリンクが 1 行に 34 万個並ぶ本文', async ({ bench }) => {
  const published = { title: '', body: `## a\n\nE104${']()'.repeat(340_000)}`, headings };
  await bench('行き先ごとに、対になる [ を前へ読み直さない', () => {
    searchEvidence(published, ['E104']);
  }).run();
});

test('searchEvidence: 閉じていない HTML のコメントの始まりが 20 万個並ぶ本文', async ({
  bench,
}) => {
  const published = { title: '', body: `## a\n\n${'x <!--'.repeat(200_000)}\n\nE104`, headings };
  await bench('最後に画面に出る一致がある', () => {
    searchEvidence(published, ['E104']);
  }).run();
});

test('searchEvidence: 長さの違うコードの印（`）が 1 段落に並ぶ本文', async ({ bench }) => {
  // 1〜1,400 個の ` の並び（合わせて 1 MiB ほど）。どれも閉じない
  const ticks = Array.from({ length: 1_400 }, (_, i) => `${'`'.repeat(i + 1)}x`).join(' ');
  const published = { title: '', body: `## a\n\n${ticks} E104`, headings };
  await bench('最後に画面に出る一致がある', () => {
    searchEvidence(published, ['E104']);
  }).run();
});

test('searchEvidence: 1 MiB の本文の終わり近くで一致する', async ({ bench }) => {
  const published = {
    title: '',
    body: `## a\n\n${'あいうえお。\n\n'.repeat(130_000)}E104 の手順`,
    headings,
  };
  await bench('抜粋のために本文を頭から読み直さない', () => {
    searchEvidence(published, ['E104']);
  }).run();
});

test('searchEvidence: 1 万の節がある 1 MiB の本文で、8 語が別々の節に散る', async ({ bench }) => {
  // 語ごとに本文を 1 度たどる。節ごとに最初の一致を見つけたら次の節へ飛ぶので、どの節にもある語でも一致ごとには調べない
  const sections = Array.from(
    { length: 10_000 },
    (_, i) => `## 節${i}\n\n${'あいうえお。'.repeat(17)}\n\n`,
  );
  const words = ['語一', '語二', '語三', '語四', '語五', '語六', '語七', '語八'];
  words.forEach((word, i) => {
    sections[1_000 * (i + 1)] += `${word}\n\n`;
  });
  const body = sections.join('');
  let offset = 0;
  const many = sections.map((section, i) => {
    const heading = { depth: 2, text: `節${i}`, anchor: `節${i}`, offset };
    offset += section.length;
    return heading;
  });
  await bench('節ごとの抜粋を並べる', () => {
    searchEvidence({ title: '', body, headings: many }, words);
  }).run();
  await bench('どの節にもある語ばかり', () => {
    searchEvidence({ title: '', body, headings: many }, [
      'あ',
      'い',
      'う',
      'え',
      'お',
      '。',
      '節',
      '#',
    ]);
  }).run();
});
