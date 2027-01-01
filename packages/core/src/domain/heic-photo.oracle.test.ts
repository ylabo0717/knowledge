import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { isHeicPhoto } from './attachment.js';

/** HEIC の写真が書く形式の名前 */
const HEIC = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'];
const BRANDS = [...HEIC, 'mif1', 'avif', 'isom'];
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

/** 先頭の箱。brands は、書いてある順の形式の名前（1 つ目が主な形式、あとは互換の形式）。boxed 個までが箱の中で、kept 個までが途中で切れずに残る */
interface Head {
  type: 'ftyp' | 'moov';
  brands: string[];
  boxed: number;
  kept: number;
}

/** 主な形式のあとに、版の番号（形式の名前と紛れる文字）が 4 バイト入る */
const bytesOf = ({ type, brands, boxed, kept }: Head) => {
  const [major = '', ...compatible] = brands;
  const size = 16 + 4 * (boxed - 1);
  const all = [
    0,
    0,
    0,
    size,
    ...ascii(type + major),
    ...ascii('heic'),
    ...compatible.flatMap(ascii),
  ];
  return Uint8Array.from(all.slice(0, kept === 1 ? 12 : 16 + 4 * (kept - 1)));
};

const heads = (['ftyp', 'moov'] as const).flatMap((type) =>
  BRANDS.flatMap((major) =>
    [
      [],
      ...BRANDS.map((one) => [one]),
      ...BRANDS.flatMap((a) => BRANDS.map((b) => [a, b])),
    ].flatMap((compatible) => {
      const brands = [major, ...compatible];
      return brands.flatMap((_, boxed) =>
        brands.map((_, kept) => ({ type, brands, boxed: boxed + 1, kept: kept + 1 })),
      );
    }),
  ),
);

oracleProperty({
  id: 'heic-photo',
  owns: ['src/domain/attachment.ts#isHeicPhoto'],
  law: {
    statement:
      '先頭の ftyp の箱に、HEIC の形式の名前が主な形式か互換の形式として書いてあるファイルだけを、HEIC の写真とする。版の番号と、箱の外の文字は数えない。',
    authority: 'issue #556',
    limits:
      'HEIC の 6 種類とほかの 3 種類の形式の名前を 3 つまで。箱が途中で切れているものと、箱の後ろに文字が続くものを含む。',
  },
  histories: heads,
  label: ({ type, brands, boxed, kept }) => `${type} ${brands.join(' ')} 箱${boxed} 残り${kept}`,
  model: ({ type, brands, boxed, kept }) =>
    type === 'ftyp' && brands.some((brand, i) => HEIC.includes(brand) && i < boxed && i < kept),
  driver: (head, observe) => {
    try {
      observe('HEIC', isHeicPhoto(bytesOf(head)));
    } catch (error) {
      observe('HEIC', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('HEIC', '形式の名前のとおり', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '主な形式だけを見る',
      history: { enumerated: 'ftyp mif1 heic 箱2 残り2' },
      law: '形式の名前のとおり',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: false })),
    },
    {
      name: '版の番号を形式の名前に数える',
      history: { enumerated: 'ftyp avif mif1 箱2 残り2' },
      law: '形式の名前のとおり',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: true })),
    },
  ],
});
