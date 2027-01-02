import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Size } from './figure-zoom';
import { editedFilename, type OutputType, SCALES, scaledSize } from './image-output';

const sizes: Size[] = [
  { width: 1600, height: 900 },
  { width: 401, height: 299 },
  { width: 8000, height: 1 },
  { width: 1, height: 3 },
];

oracleProperty({
  id: 'photo-output-size',
  owns: ['lib/image-output.ts#scaledSize'],
  law: {
    statement:
      '縮尺のとおりに縦横を縮め、比は画素に丸める分しか変わらない。細い画像でも、どちらも 1 画素より小さくしない。100% では元のまま。',
    authority: 'issue #646（縦横比を保った寸法を出力前に確認できる）',
    limits: '横長・奇数・高さが 1 画素・とても小さな画像と、4 つの縮尺。',
  },
  histories: sizes.flatMap((size) => SCALES.map((scale) => ({ size, scale }))),
  label: ({ size, scale }) => `${size.width}×${size.height}・${scale}%`,
  // 四捨五入は、100 倍したまま整数で比べる
  model: ({ size, scale }) => {
    const part = (length: number) => {
      let pixels = 1;
      while ((pixels + 1) * 100 - 50 <= length * Number(scale)) pixels++;
      return pixels;
    };
    return { width: part(size.width), height: part(size.height) };
  },
  driver: ({ size, scale }, observe) => observe('大きさ', scaledSize(size, scale)),
  check: (_, trace, expected) =>
    differs('大きさ', '縮尺のとおりに縮める', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '細い画像がなくなる',
      history: { enumerated: '8000×1・25%' },
      law: '縮尺のとおりに縮める',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { width: 2000, height: 0 } })),
    },
  ],
});

const names = [
  '画面.png',
  '写真.JPG',
  'a.jpeg',
  '保存した写真.jfif',
  'd.jpe',
  'b.webp',
  'c.avif',
  '拡張子なし',
  'v1.2',
  '設定.png.jpg',
  '.png',
  '末尾の点.',
];
/** 形式ごとの、そのまま残す拡張子と、替えるときに付ける拡張子 */
const extensions: Record<OutputType, { keep: RegExp; add: string }> = {
  'image/png': { keep: /\.png$/i, add: '.png' },
  'image/jpeg': { keep: /\.(jpe?g|jpe|jfif|pjpeg|pjp)$/i, add: '.jpg' },
  'image/webp': { keep: /\.webp$/i, add: '.webp' },
  'image/avif': { keep: /\.avif$/i, add: '.avif' },
};

oracleProperty({
  id: 'photo-output-filename',
  owns: ['lib/image-output.ts#editedFilename'],
  law: {
    statement:
      'ファイルの名前は、拡張子が書き出す形式に合っていればそのままにし、合わない画像の拡張子だけを替える。画像の拡張子でない「.」から後ろは名前として残し、形式の拡張子を後ろに付ける。',
    authority: 'issue #646（選んだ形式で保存できる）',
    limits:
      '大文字・点が 2 つ・点がない・版の番号・点で始まるか終わる・数の少ない JPEG の拡張子の 12 個の名前と、4 つの形式。',
  },
  histories: names.flatMap((name) =>
    (Object.keys(extensions) as OutputType[]).map((type) => ({ name, type })),
  ),
  label: ({ name, type }) => `${name}・${type}`,
  model: ({ name, type }) => {
    const { keep, add } = extensions[type];
    return keep.test(name)
      ? name
      : name.replace(/\.(png|jpe?g|jpe|jfif|pjpeg|pjp|webp|avif)$/i, '') + add;
  },
  driver: ({ name, type }, observe) => {
    let result: string;
    try {
      result = editedFilename(name, type);
    } catch (error) {
      result = String(error);
    }
    observe('名前', result);
  },
  check: (_, trace, expected) =>
    differs('名前', '名前を残して拡張子を合わせる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '版の番号まで拡張子とみなす',
      history: { enumerated: 'v1.2・image/png' },
      law: '名前を残して拡張子を合わせる',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 'v1.png' })),
    },
  ],
});
