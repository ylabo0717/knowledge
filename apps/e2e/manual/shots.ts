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

/** 本文に入れる画像のファイルの名前 */
const IMAGE_NAME = 'booking-page.png';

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
  /**
   * 画面の area の範囲で act の操作を撮り、動く画像にして packages/manual/images に置く。動きがないと伝わらない操作だけに使う。
   * margin は area の周りに残す余白の px。画面いっぱいのダイアログのように、既定の余白では画面からはみ出すときは小さくする
   */
  film(
    name: string,
    area: Locator,
    act: (camera: Camera) => Promise<void>,
    margin?: typeof FILM_MARGIN,
  ): Promise<void>;
}

/** 動く画像を 1 コマずつ撮る。操作の速さを機械の速さに左右されないよう、時間は撮った間隔ではなくここで決める */
interface Camera {
  /** いまの画面を、ms の間見せる。target は、遅れて動くもの。止まるまで待ってから撮る */
  hold(ms: number, target?: Locator): Promise<void>;
  /** マウスを target の中央へ動かし、途中も撮る。画像には写らないマウスの矢印は、代わりに描く */
  moveTo(target: Locator): Promise<void>;
  /** パソコンから画像をつかんできて、target の中央に落とす */
  dropImage(image: Buffer, target: Locator): Promise<void>;
  /** target の上を from から to までドラッグする。場所は target の幅と高さに対する割合 */
  drag(target: Locator, from: Point, to: Point): Promise<void>;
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

/** 動く画像の範囲の周りの余白。本文の上に重なって出る案内まで入れる */
const FILM_MARGIN = { side: 12, top: 76 };

/** 動く画像をくり返す回数。横の文を読むじゃまにならないよう、操作の結果を見せた所で止める */
const FILM_LOOPS = 3;

/** 動かす間のコマの数と、1 コマを見せる長さ */
const STEPS = 12;
const STEP_MS = 60;

/** 動く画像に描くマウスの矢印と、つかんでいる画像 */
async function drawPointer(page: Page, [x, y]: Point, carried?: Buffer) {
  await page.evaluate(
    async ([left, top, image]) => {
      // あとから開いた案内やダイアログより上に出すため、コマごとに開き直す
      document.getElementById('manual-pointer')?.remove();
      const layer = document.createElement('div');
      layer.id = 'manual-pointer';
      layer.popover = 'manual';
      layer.style.cssText = `position:fixed;inset:auto;left:${left}px;top:${top}px;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none`;
      layer.innerHTML =
        '<svg width="26" height="34" viewBox="0 0 13 17" style="position:absolute;left:0;top:0"><path d="M1 1v12.5l3.2-2.9 2 4.7 2.3-1-2-4.6H11z" fill="#111" stroke="#fff"/></svg>';
      document.body.append(layer);
      layer.showPopover();
      if (image === '') return;
      const file = new Image();
      file.src = `data:image/png;base64,${image}`;
      file.style.cssText =
        'width:150px;max-width:none;border:3px solid #d9480f;border-radius:6px;opacity:.9';
      layer.prepend(file);
      await file.decode();
    },
    [x, y, carried?.toString('base64') ?? ''] as const,
  );
}

export type Point = readonly [x: number, y: number];

/** target の幅と高さに対する割合の所。省くと中央 */
export async function placeIn(target: Locator, [x, y]: Point = [0.5, 0.5]): Promise<Point> {
  await target.evaluate(settled);
  const box = await target.boundingBox();
  if (box === null) throw new Error('マウスを動かす先が画面にない');
  return [box.x + box.width * x, box.y + box.height * y];
}

/** from から to まで、動き始めと終わりをゆっくりにして通る点 */
const path = (from: Point, to: Point): Point[] =>
  Array.from({ length: STEPS }, (_, step) => {
    const t = (1 - Math.cos((Math.PI * (step + 1)) / STEPS)) / 2;
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
  });

/** 動く画像に写す範囲。画面からはみ出す所があると欠けて写るので、撮らずに止める */
async function filmClip(
  page: Page,
  name: string,
  area: Locator,
  { side, top }: typeof FILM_MARGIN,
) {
  const box = await area.boundingBox();
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  if (
    box === null ||
    box.x < side ||
    box.y < top ||
    box.x + box.width + side > width ||
    box.y + box.height + side > height
  )
    throw new Error(`${name} に撮る範囲が画面に収まっていない。画面を大きくする`);
  return {
    x: box.x - side,
    y: box.y - top,
    width: box.width + side * 2,
    height: box.height + top + side,
  };
}

/** clip の範囲で act を撮り、コマと、それぞれを見せる長さを返す */
async function record(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
  act: (camera: Camera) => Promise<void>,
) {
  const frames: Buffer[] = [];
  const delay: number[] = [];
  let at: Point = [clip.x + clip.width * 0.85, clip.y + clip.height * 0.85];
  const capture = async (ms: number, carried?: Buffer) => {
    await drawPointer(page, at, carried);
    frames.push(await page.screenshot({ clip }));
    delay.push(ms);
  };
  /** to まで動かしながら撮る。arrive は、1 コマごとに、そこへ着いたことを画面に伝える */
  const glide = async (to: Point, arrive: () => Promise<void>, carried?: Buffer) => {
    for (at of path(at, to)) {
      await arrive();
      await capture(STEP_MS, carried);
    }
  };
  const moveMouse = () => page.mouse.move(...at);
  await act({
    async hold(ms, target) {
      await target?.evaluate(settled);
      await capture(ms);
    },
    moveTo: async (target) => glide(await placeIn(target), moveMouse),
    async drag(target, from, to) {
      await glide(await placeIn(target, from), moveMouse);
      await capture(400);
      await page.mouse.down();
      await glide(await placeIn(target, to), moveMouse);
      await capture(300);
      await page.mouse.up();
    },
    async dropImage(image, target) {
      const files = await page.evaluateHandle(
        ([name, base64]) => {
          const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
          const data = new DataTransfer();
          data.items.add(new File([bytes], name, { type: 'image/png' }));
          return data;
        },
        [IMAGE_NAME, image.toString('base64')] as const,
      );
      const send = (type: 'dragover' | 'drop') =>
        target.dispatchEvent(type, { dataTransfer: files, clientX: at[0], clientY: at[1] });
      await capture(600, image);
      await glide(await placeIn(target), () => send('dragover'), image);
      await capture(700, image);
      await send('drop');
    },
  });
  await page.evaluate(() => document.getElementById('manual-pointer')?.remove());
  return { frames, delay };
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
      const imageFile = (name: string, type: 'png' | 'webp') =>
        fileURLToPath(
          new URL(
            `../../../packages/manual/images/${locale}/${slug}-${name}.${type}`,
            import.meta.url,
          ),
        );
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
              name: IMAGE_NAME,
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
            // リポジトリと読む人の通信を軽くするため、見た目の変わらない範囲で色の数を減らす
            await sharp(png).png({ palette: true, effort: 10 }).toFile(imageFile(name, 'png'));
            await page.evaluate(() => document.getElementById('manual-marks')?.remove());
          },
          async film(name, area, act, margin = FILM_MARGIN) {
            const clip = await filmClip(page, name, area, margin);
            const { frames, delay } = await record(page, clip, act);
            const { x, y } = await filmClip(page, name, area, margin);
            if (x !== clip.x || y !== clip.y)
              throw new Error(`${name} の途中で画面が送られて、写る所がずれた。画面を高くする`);
            await sharp(frames, { join: { animated: true } })
              .webp({ delay, loop: FILM_LOOPS, quality: 70, effort: 6 })
              .toFile(imageFile(name, 'webp'));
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
