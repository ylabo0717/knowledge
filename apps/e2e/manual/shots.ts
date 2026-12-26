import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';
import en from '../../web/messages/en.json' with { type: 'json' };
import ja from '../../web/messages/ja.json' with { type: 'json' };
import { call, published } from '../tests/awkward-data.ts';
import { test as base } from '../tests/people.ts';

/** 画面の文言。ボタンを名前で探すのに使い、文言を変えても撮り直せるようにする */
const words = { ja, en };
export type Words = typeof ja;

/** 画像に写る人とノート。どれも作り話 */
const samples = {
  ja: {
    reader: '佐藤 花子',
    writer: '田中 健',
    notes: [
      {
        title: '議事録の書き方',
        emoji: '🗒️',
        markdown: '決まったことを先に書きます。',
        tags: ['会議'],
      },
      {
        title: 'はじめて参加する人へ',
        emoji: '👋',
        markdown: '最初の 1 週間でやることをまとめました。',
        tags: ['案内'],
      },
      {
        title: '問い合わせに早く答えるコツ',
        emoji: '💡',
        markdown:
          'よくある質問への答えを、ノートにまとめておくと早く返せます。\n\n## 手順\n\n1. 届いた質問を種類ごとに分けます。\n2. 種類ごとに答えの例を書きます。',
        tags: ['問い合わせ', 'コツ'],
      },
    ],
    practice: { title: '練習のノート', body: 'はじめて書いたノートです。' },
  },
  en: {
    reader: 'Emma Clark',
    writer: 'Liam Reed',
    notes: [
      {
        title: 'How to write meeting notes',
        emoji: '🗒️',
        markdown: 'Start with what was decided.',
        tags: ['meetings'],
      },
      {
        title: 'Welcome, newcomers',
        emoji: '👋',
        markdown: 'What to do in your first week.',
        tags: ['guide'],
      },
      {
        title: 'Answer questions faster',
        emoji: '💡',
        markdown:
          'Keep answers to common questions in a note, and you can reply right away.\n\n## Steps\n\n1. Sort the questions you get by type.\n2. Write a sample answer for each type.',
        tags: ['support', 'tips'],
      },
    ],
    practice: { title: 'Practice note', body: 'This is the first note I wrote.' },
  },
};

export interface Stage {
  /** 画像に写る人の画面 */
  page: Page;
  t: Words;
  sample: (typeof samples)['ja'];
  /** 先に公開してあるノートの ID。sample.notes と同じ順 */
  notes: string[];
  /** 画面の area の範囲を撮って packages/manual/images に置く。marks の場所を枠で囲み、並んだ順の番号を付ける */
  shoot(name: string, area: Locator, marks: Locator[]): Promise<void>;
}

/** marks を枠で囲み、番号を付ける。ダイアログやメニューより上に出すため、最前面に開く */
async function mark(page: Page, marks: Locator[]) {
  // 開いたり切り替わったりする動きの途中で測ると、枠がずれる。カーソルの点滅のような終わらない動きは待たない
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(({ effect }) => effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
        .map(({ finished }) => finished),
    ),
  );
  const boxes = await Promise.all(marks.map((target) => target.boundingBox()));
  await page.evaluate((found) => {
    const layer = document.createElement('div');
    layer.id = 'manual-marks';
    layer.popover = 'manual';
    layer.style.cssText =
      'position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none';
    for (const [index, box] of found.entries()) {
      if (box === null) throw new Error(`${index + 1} 番の場所が画面にない`);
      const frame = document.createElement('div');
      frame.style.cssText = `position:absolute;left:${box.x - 5}px;top:${box.y - 5}px;width:${box.width + 10}px;height:${box.height + 10}px;box-sizing:border-box;border:3px solid #d9480f;border-radius:10px`;
      const number = document.createElement('div');
      number.textContent = String(index + 1);
      number.style.cssText =
        // 画面の上の端にあるものでは、番号が切れないように下げる
        `position:absolute;left:-14px;top:${Math.max(-14, 5 - box.y)}px;width:26px;height:26px;border-radius:50%;background:#d9480f;color:#fff;font:700 16px/26px sans-serif;text-align:center`;
      frame.append(number);
      layer.append(frame);
    }
    document.body.append(layer);
    layer.showPopover();
  }, boxes);
}

/** 言語ごとに、同じ場面を用意して撮る */
export function shots(slug: string, take: (stage: Stage) => Promise<void>) {
  for (const locale of ['ja', 'en'] as const) {
    base(`${slug}（${locale}）`, async ({ writer, reader: page }) => {
      const sample = samples[locale];
      await call(writer, 'PATCH', '/me', { data: { displayName: sample.writer } });
      await call(page, 'PATCH', '/me', { data: { displayName: sample.reader, locale } });
      await page
        .context()
        .addCookies([{ name: 'knowledge-locale', value: locale, domain: 'localhost', path: '/' }]);
      const notes: string[] = [];
      for (const note of sample.notes) notes.push(await published(writer, note));

      try {
        await take({
          page,
          t: words[locale],
          sample,
          notes,
          async shoot(name, area, marks) {
            await mark(page, marks);
            const box = await area.boundingBox();
            if (box === null) throw new Error(`${name} に撮る範囲がない`);
            const { width, height } = page.viewportSize() ?? box;
            const x = Math.max(0, box.x - 20);
            const y = Math.max(0, box.y - 20);
            const png = await page.screenshot({
              clip: {
                x,
                y,
                width: Math.min(width, box.x + box.width + 20) - x,
                height: Math.min(height, box.y + box.height + 20) - y,
              },
            });
            const file = new URL(
              `../../../packages/manual/images/${locale}/${slug}-${name}.png`,
              import.meta.url,
            );
            // リポジトリと読む人の通信を軽くするため、見た目の変わらない範囲で色の数を減らす
            await sharp(png).png({ palette: true, effort: 10 }).toFile(fileURLToPath(file));
            await page.evaluate(() => document.getElementById('manual-marks')?.remove());
          },
        });
      } finally {
        // 次に撮る一覧に写り込まないようにする。途中で失敗しても片付ける
        for (const id of notes) await call(writer, 'DELETE', `/notes/${id}`);
      }
    });
  }
}
