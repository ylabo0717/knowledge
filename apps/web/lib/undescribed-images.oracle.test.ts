import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { attachmentMarkdown } from './file-paste';
import { undescribedImages } from './undescribed-images';

const ID = '01a6b7c2-3456-4789-8abc-0123456789ab';
/** 添付した名前、API が中身で見分けた種類、初めに付く説明。説明のない行は、画像ではないもの */
const files = [
  { filename: 'IMG_1001.jpg', contentType: 'image/jpeg', first: 'IMG_1001' },
  { filename: 'IMG_1001.JPG', contentType: 'image/jpeg', first: 'IMG_1001' },
  { filename: 'image.png', contentType: 'image/png', first: 'image' },
  { filename: '手順[1]|a\\b (2).webp', contentType: 'image/webp', first: '手順[1]|a\\b (2)' },
  { filename: '動き.v2.gif', contentType: 'image/gif', first: '動き.v2' },
  { filename: '図.drawio.svg', contentType: 'image/svg+xml', first: '図' },
  { filename: '100%.png', contentType: 'image/png', first: '100%' },
  { filename: 'www.example.com.png', contentType: 'image/png', first: 'www.example.com' },
  { filename: 'user@example.com.png', contentType: 'image/png', first: 'user@example.com' },
  { filename: '写真.jfif', contentType: 'image/jpeg', first: '写真' },
  { filename: '拡張子なし', contentType: 'image/jpeg', first: '拡張子なし' },
  { filename: '操作.mp4', contentType: 'video/mp4', first: null },
  { filename: '資料.pdf', contentType: 'application/pdf', first: null },
];
type File = (typeof files)[number];
/** 貼ったあとに、書き手が説明をどう変えたか。named は、ファイル名のままか */
const edits = {
  貼ったまま: { named: true, edit: (text: string) => text },
  拡張子まで書く: {
    named: true,
    edit: (_: string, url: string, { filename }: File) =>
      `![${filename.replace(/[\\[\]|]/g, '\\$&')}](${url})`,
  },
  空にする: { named: false, edit: (_: string, url: string) => `![](${url})` },
  書き換える: { named: false, edit: (_: string, url: string) => `![電源を切る](${url})` },
  書き足す: {
    named: false,
    edit: (text: string) => text.replace('](', ' の表示](').replace('![](', '![ の表示]('),
  },
};
/** 本文での置き場所。image は、そこで画像として表示されるか */
const places = {
  本文: { image: true, put: (text: string) => `前の文\n\n${text}\n\n後の文` },
  同じ画像が2つ: { image: true, put: (text: string) => `${text}\n\n${text}` },
  表のセル: { image: true, put: (text: string) => `| 写真 |\n| --- |\n| ${text} |` },
  知らせの枠: { image: true, put: (text: string) => `:::message\n${text}\n:::` },
  リンクの中: { image: true, put: (text: string) => `[${text}](/notes/1)` },
  コード: { image: false, put: (text: string) => `\`\`\`\n${text}\n\`\`\`` },
  行の中のコード: { image: false, put: (text: string) => `\`\`${text}\`\`` },
  ほかのサイト: {
    image: false,
    put: (text: string) => text.replace('/files/', 'https://a.test/files/'),
  },
};

const histories = files.flatMap((file) =>
  (Object.keys(edits) as (keyof typeof edits)[]).flatMap((edit) =>
    (Object.keys(places) as (keyof typeof places)[]).map((place) => ({ file, edit, place })),
  ),
);

oracleProperty({
  id: 'undescribed-images',
  owns: ['lib/undescribed-images.ts#undescribedImages', 'lib/file-paste.ts#imageDescription'],
  law: {
    statement:
      '貼った画像の説明が、貼ったときのまま（拡張子のありなしを問わない）なら、表示される画像 1 つにつき 1 件、説明の文字のちょうどの範囲と一緒に挙げる。説明を空にしたか書き換えた画像、画像でない添付、コードの中、ほかのサイトの画像は挙げない',
    authority: 'issue #555 の完了条件（V08）',
    limits:
      '名前 13 通り（逃がす記号・2 つの拡張子・%・アドレスの形・拡張子なしを含む）、説明の変え方 5 通り、置き場所 8 通り。書き手が自分で付けた説明がファイル名と同じ場合は、見分けられないので挙げる',
  },
  histories,
  label: ({ file, edit, place }) => `${file.filename}・${edit}・${place}`,
  model: ({ file, edit, place }) => {
    if (file.first === null || !edits[edit].named || !places[place].image) return [];
    const description = edit === '拡張子まで書く' ? file.filename : file.first;
    return Array.from({ length: place === '同じ画像が2つ' ? 2 : 1 }, () => ({
      description,
      前: '![',
      後: `](/files/${ID}/`,
      範囲を消した説明: '![](',
    }));
  },
  driver: ({ file, edit, place }, observe) => {
    try {
      const url = `/files/${ID}/${encodeURIComponent(file.filename).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))}`;
      const doc = places[place].put(
        edits[edit].edit(attachmentMarkdown({ ...file, url }), url, file),
      );
      observe(
        '挙げた画像',
        undescribedImages(doc).map(({ from, to, description }) => ({
          description,
          前: doc.slice(from - 2, from),
          後: doc.slice(to, to + `](/files/${ID}/`.length),
          範囲を消した説明: `${doc.slice(from - 2, from)}${doc.slice(to, to + 2)}`,
        })),
      );
    } catch (error) {
      observe('挙げた画像', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('挙げた画像', 'ファイル名のままの画像だけを挙げる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '1 件も挙げない',
      history: { enumerated: 'IMG_1001.jpg・貼ったまま・本文' },
      law: 'ファイル名のままの画像だけを挙げる',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [] })),
    },
  ],
});
