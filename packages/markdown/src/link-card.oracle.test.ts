import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { renderNote } from './index.js';

const NOTE = '0190c3a2-1111-7000-8000-000000000001';

/** 書く URL と、できる印。印にしないなら null */
const urls: Record<string, string | null> = {
  'https://example.com/': 'link-card-slot',
  'http://example.com/a?x=1&y=2#top': 'link-card-slot',
  'HTTPS://Example.com/A': 'link-card-slot',
  'https://example.com/%E9%A1%8C_a*b': 'link-card-slot',
  [`https://knowledge.example.com/notes/${NOTE}/edit`]: 'link-card-slot',
  'https://www.youtube.com/@channel': 'link-card-slot',
  [`https://knowledge.example.com/notes/${NOTE}`]: 'note-card-slot',
  // 通知のメールから写した URL
  [`https://knowledge.example.com/notes/${NOTE}?via=mail`]: 'note-card-slot',
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ': 'external-video-slot',
  'mailto:a@example.com': null,
  'ftp://example.com/a': null,
};
/** 書き方と、URL だけを書いたものか */
const forms: Record<string, { write: (url: string) => string; alone: boolean }> = {
  'URL だけの行': { write: (url) => `前\n\n${url}\n\n後`, alone: true },
  '<URL> だけの行': { write: (url) => `<${url}>`, alone: true },
  前後の空白: { write: (url) => `  ${url}  `, alone: true },
  文の中: { write: (url) => `参考: ${url}`, alone: false },
  改行で続く文: { write: (url) => `${url}\n参考`, alone: false },
  '2 つの URL': { write: (url) => `${url} ${url}`, alone: false },
  説明を付けたリンク: { write: (url) => `[説明](${url})`, alone: false },
  題を付けたリンク: { write: (url) => `[${url}](${url} "題")`, alone: false },
  画像: { write: (url) => `![図](${url})`, alone: false },
  見出し: { write: (url) => `## ${url}`, alone: false },
  リスト: { write: (url) => `- ${url}`, alone: false },
  引用: { write: (url) => `> ${url}`, alone: false },
  コードブロック: { write: (url) => `\`\`\`\n${url}\n\`\`\``, alone: false },
};

oracleProperty({
  id: 'link-card-slots',
  owns: ['src/index.ts#rehypeBareLinkSlots', 'src/index.ts#slotOf'],
  law: {
    statement:
      '最上位の段落に URL だけを書いたときだけ、行き先に合う印を 1 つ付ける。ノートと動画の印は、外のサイトの印より優先する。ほかの書き方は変えず、書いた http の URL は必ず残る。',
    authority: 'rehypeBareLinkSlots のコメント、依頼「外のサイトのリンクのカード表示」',
    limits:
      '動画と判定する URL の範囲は external-video.oracle.test.ts で確かめる。題を付けた動画のリンクは対象外。日本語などを % の形に直さずに書いた URL は、印にせずリンクのままにする。',
  },
  histories: Object.entries(forms).flatMap(([form, { write, alone }]) =>
    Object.entries(urls)
      .filter(([, slot]) => form !== '題を付けたリンク' || slot === 'link-card-slot')
      .map(([url, slot]) => ({ form, url, markdown: write(url), slot: alone ? slot : null })),
  ),
  label: ({ form, url }) => `${form}: ${url}`,
  model: ({ slot }) => ({ slots: slot === null ? [] : [slot], kept: true }),
  driver: async ({ markdown, url }, observe) => {
    const { html } = await renderNote(markdown);
    observe('変換', {
      slots: [...html.matchAll(/<p class="([a-z-]+-slot)"/g)].map(([, name]) => name),
      // http でない URL は、書き方によって無害化で落ちる（印とは関係がない）
      kept:
        !/^http/i.test(url) ||
        html.replaceAll('&#x26;', '&').toLowerCase().includes(url.toLowerCase()),
    });
  },
  check: (_, trace, expected) => differs('変換', 'カードの印', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '文の中の URL も印にする',
      history: { enumerated: '文の中: https://example.com/' },
      law: 'カードの印',
      corrupt: () => [{ checkpoint: '変換', value: { slots: ['link-card-slot'], kept: true } }],
    },
  ],
});
