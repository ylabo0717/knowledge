import { fileURLToPath } from 'node:url';
import type { Browser, Locator, Page } from '@playwright/test';
import sharp from 'sharp';
import en from '../../web/messages/en.json' with { type: 'json' };
import ja from '../../web/messages/ja.json' with { type: 'json' };
import { call, published, trashDraft } from '../tests/awkward-data.ts';
import { test as base, chooseLocale } from '../tests/people.ts';
import { samples } from './samples.ts';
import { sessionFile, signIn } from './setup.ts';

/** 画面の文言。ボタンを名前で探すのに使い、文言を変えても撮り直せるようにする */
const words = { ja, en };

interface Stage {
  browser: Browser;
  /** 画像に写る人の画面 */
  page: Page;
  /** 先に公開してあるノートを書いた人の画面 */
  writer: Page;
  main: Locator;
  locale: 'ja' | 'en';
  t: typeof ja;
  sample: (typeof samples)['ja'];
  /** 先に公開してあるノートの ID。sample.notes と同じ順 */
  notes: string[];
  /** page の人のノートを公開し、ID を返す */
  publish(note: Parameters<typeof published>[1]): Promise<string>;
  /** page の人が、もう一度ログインする。ログインから 15 分を過ぎると断られる操作の直前に呼ぶ */
  confirm(): Promise<void>;
  /** 新しいノートを書く画面を開いて題を入れ、題の欄を返す */
  newNote(title: string): Promise<Locator>;
  /** 新しいノートに見本の題と markdown を書き、エディターを返す */
  writeNote(markdown: string): Promise<Locator>;
  /** 本文のカーソルの所に画像を添付し、保存を待って「画像を編集」を返す */
  attachImage(image: Buffer): Promise<Locator>;
  /** 「横に並べる」を on にし、そのボタンを返す。人ごとに覚えるので、いまの状態を見てから押す */
  sideBySide(on: boolean): Promise<Locator>;
  /** 書く画面の、保存の状態の知らせ */
  status(state: keyof (typeof ja)['Editor']['status']): Locator;
  /**
   * 画面の area の範囲を撮って packages/manual/images に置く。marks の場所を枠で囲み、並んだ順の番号を付ける。
   * margin は area の周りに残す余白の px。すぐ隣に別の部品があるときは、その切れ端が入らないよう小さくする
   */
  shoot(name: string, area: Locator, marks: Locator[], margin?: number): Promise<void>;
}

/** エディターの案内は、送ったあと少し遅れて動く。10 フレーム続けて同じ場所にあるまで待ってから測る */
async function settled(element: Element): Promise<void> {
  const place = () => {
    const { x, y } = element.getBoundingClientRect();
    return `${x},${y}`;
  };
  let last = place();
  for (let same = 0; same < 10; ) {
    await new Promise(requestAnimationFrame);
    const now = place();
    same = now === last ? same + 1 : 0;
    last = now;
  }
}

/** 番号の丸が、印を付けるものの左上から外へ出る長さ。枠の 5px と、枠から外へ出る 14px */
const NUMBER_OUTSET = 19;

/** marks を枠で囲み、番号を付けて、それぞれの位置を返す。ダイアログやメニューより上に出すため、最前面に開く */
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
  const boxes = await Promise.all(
    marks.map(async (target, index) => {
      const box = await target.boundingBox();
      if (box === null) throw new Error(`${index + 1} 番の場所が画面にない`);
      return box;
    }),
  );
  await page.evaluate((found) => {
    const layer = document.createElement('div');
    layer.id = 'manual-marks';
    layer.popover = 'manual';
    layer.style.cssText =
      'position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none';
    for (const [index, box] of found.entries()) {
      const frame = document.createElement('div');
      frame.style.cssText = `position:absolute;left:${box.x - 5}px;top:${box.y - 5}px;width:${box.width + 10}px;height:${box.height + 10}px;box-sizing:border-box;border:3px solid #d9480f;border-radius:10px`;
      const number = document.createElement('div');
      number.textContent = String(index + 1);
      number.style.cssText =
        // 画面の上か左の端にあるものでは、番号が切れないように中へ寄せる
        `position:absolute;left:${Math.max(-14, 5 - box.x)}px;top:${Math.max(-14, 5 - box.y)}px;width:26px;height:26px;border-radius:50%;background:#d9480f;color:#fff;font:700 16px/26px sans-serif;text-align:center`;
      frame.append(number);
      layer.append(frame);
    }
    document.body.append(layer);
    layer.showPopover();
  }, boxes);
  return boxes;
}

/** 言語ごとに、同じ場面を用意して撮る。who は画像に写る人 */
export function shots(
  slug: string,
  take: (stage: Stage) => Promise<void>,
  who: 'reader' | 'admin' = 'reader',
) {
  for (const locale of ['ja', 'en'] as const) {
    base(`${slug}（${locale}）`, async ({ browser }) => {
      const sample = samples[locale];
      const t = words[locale];
      const open = async ({ address }: { address: string }) =>
        (await browser.newContext({ storageState: sessionFile(address) })).newPage();
      const writer = await open(sample.writer);
      const page = await open(sample[who]);
      const main = page.getByRole('main');
      // 管理者は 1 人なので、名前を言語ごとに付け替える
      // トップの「はじめての方へ」は、撮る順番で出たり消えたりしないよう、どの写真にも出さない
      // Cookie だけを変えると、次の画面ではアカウントに保存した言語に戻る。
      const data = {
        baseDisplayName: (await call<{ displayName: string }>(page, 'GET', '/me')).displayName,
        displayName: sample[who].name,
        siteGuideSeen: true,
        locale,
      };
      await call(page, 'PATCH', '/me', { data });
      await chooseLocale(page, locale);
      const newNote: Stage['newNote'] = async (title) => {
        await page.goto('/notes/new');
        const box = page.getByRole('textbox', { name: t.Editor.title });
        await box.fill(title);
        await page.waitForURL(/\/edit$/);
        return box;
      };
      const status: Stage['status'] = (state) =>
        page.getByRole('status').filter({ hasText: new RegExp(`^${t.Editor.status[state]}`) });
      const notes: string[] = [];
      try {
        for (const note of sample.notes) notes.push(await published(writer, note));
        await take({
          browser,
          page,
          writer,
          main,
          locale,
          t,
          sample,
          notes,
          publish: (note) => published(page, note),
          async confirm() {
            const { address } = sample[who];
            // requestCode は日本語の画面で、日本語のメールからコードを読む。
            await call(page, 'PATCH', '/me', { data: { locale: 'ja' } });
            await page.context().clearCookies({ name: 'knowledge-locale' });
            await signIn(page, address, '/login?confirm=1');
            await call(page, 'PATCH', '/me', { data: { locale } });
            await chooseLocale(page, locale);
          },
          newNote,
          async writeNote(markdown) {
            await newNote(sample.article.title);
            const editor = main.locator('.cm-editor');
            await editor.click();
            await page.keyboard.insertText(markdown);
            return editor;
          },
          async attachImage(image) {
            const chosen = page.waitForEvent('filechooser');
            await main.getByRole('button', { name: t.BodyEditor.attach }).click();
            await (await chosen).setFiles({
              name: 'booking-page.png',
              mimeType: 'image/png',
              buffer: image,
            });
            const edit = main.getByRole('button', { name: t.BodyEditor.photo.edit });
            await edit.waitFor();
            await status('saved').waitFor();
            return edit;
          },
          async sideBySide(on) {
            const side = main.getByRole('button', { name: t.BodyEditor.sideBySide });
            if ((await side.getAttribute('aria-pressed')) !== String(on)) await side.click();
            return side;
          },
          status,
          async shoot(name, area, marks, margin = 20) {
            await Promise.all(marks.map((target) => target.waitFor()));
            // 周りの余白に、上に貼り付くヘッダーの切れ端が入らない所まで送る
            await area.evaluate((element, above) => {
              element.scrollIntoView();
              window.scrollBy(0, -above);
            }, margin);
            await Promise.all(marks.map((target) => target.evaluate(settled)));
            const targets = await mark(page, marks);
            const box = await area.boundingBox();
            if (box === null) throw new Error(`${name} に撮る範囲がない`);
            const { width, height } = page.viewportSize() ?? box;
            // 撮る範囲の左の外に浮くものは、番号まで入るように広げる
            const x = Math.max(
              0,
              Math.min(box.x - margin, ...targets.map((at) => at.x - NUMBER_OUTSET)),
            );
            const y = Math.max(0, box.y - margin);
            const right = Math.min(width, box.x + box.width + margin);
            const bottom = Math.min(height, box.y + box.height + margin);
            // 本文の欄のように大きなものは、下が切れていてもよい。左上の番号と始まりは写す
            for (const [index, at] of targets.entries()) {
              if (
                Math.max(0, at.y - NUMBER_OUTSET) < y ||
                at.x + Math.min(at.width, 30) > right ||
                at.y + Math.min(at.height, 30) > bottom
              ) {
                throw new Error(`${name} の ${index + 1} 番が写真からはみ出す。画面の高さを変える`);
              }
            }
            const png = await page.screenshot({
              clip: { x, y, width: right - x, height: bottom - y },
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
        // 次の撮影でも setup.ts が日本語のログインコードを読めるようにする。
        if (locale === 'en') await call(page, 'PATCH', '/me', { data: { locale: 'ja' } });
        // 次に撮る一覧とゴミ箱に写り込まないようにし、発行したトークンも残さない。途中で失敗しても片付ける。
        // 管理者だけは手元の本当の人のことがあり、撮るときにノートも作らないので、何も消さない
        for (const owner of who === 'admin' ? [writer] : [writer, page]) {
          const own = await call<{ notes: { id: string }[] }>(owner, 'GET', '/me/notes');
          for (const { id } of own.notes) await trashDraft(owner, id);
          const trash = await call<{ notes: { id: string; trashGeneration: number }[] }>(
            owner,
            'GET',
            '/trash',
          );
          for (const { id, trashGeneration } of trash.notes)
            await call(owner, 'DELETE', `/trash/${id}`, {
              headers: { 'If-Match': String(trashGeneration) },
            });
          const { tokens } = await call<{ tokens: { id: string }[] }>(owner, 'GET', '/me/tokens');
          for (const { id } of tokens) await call(owner, 'DELETE', `/me/tokens/${id}`);
        }
        await Promise.all([writer, page].map((owner) => owner.context().close()));
      }
    });
  }
}
