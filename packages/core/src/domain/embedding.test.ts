import { describe, expect, it } from 'vitest';
import {
  ANCESTOR_MAX_LENGTH,
  ATTACHMENT_CHUNK_MAX_LENGTH,
  ATTACHMENT_CHUNKS_MAX,
  attachmentChunks,
  chunkChecker,
  EMBEDDING_CHUNK_MAX_LENGTH,
  EMBEDDING_CHUNKS_MAX,
  type EmbeddingChunk,
  embeddingChunks,
  embeddingGeneration,
  embeddingQueryText,
  initialBuildState,
  nextEmbeddingAt,
} from './embedding.js';
import type { NoteHeading } from './note.js';

/** 本文の見出し（ルートの ATX 見出し）を、Markdown の変換と同じく原文の位置付きで取り出す */
function headingsOf(body: string): NoteHeading[] {
  return [...body.matchAll(/^(#{1,6}) (.+)$/gm)].map((m) => ({
    depth: m[1]?.length ?? 0,
    text: m[2] ?? '',
    anchor: `a-${m[2]}`,
    offset: m.index,
  }));
}

const chunksOf = (title: string, body: string, headings = headingsOf(body)) =>
  embeddingChunks({ title, body, headings });

/** 節が指す本文の範囲の文字 */
const rangeOf = (body: string, chunk: EmbeddingChunk) => body.slice(chunk.start, chunk.end);

describe('embeddingChunks', () => {
  it('見出しのない短い本文は、題と本文を 1 つの節にする', () => {
    const body = 'CSV を取り込むと先頭のゼロが消える。\n文字列として読む。\n';
    expect(chunksOf('先頭ゼロの対処', body)).toEqual([
      {
        index: 0,
        anchor: null,
        start: 0,
        end: body.trimEnd().length,
        text: '検索文書: 先頭ゼロの対処\nCSV を取り込むと先頭のゼロが消える。\n文字列として読む。',
      },
    ]);
  });

  it('見出しより前の書き出しと、見出しごとの節に分け、見出しの階層を題の次に入れる', () => {
    const body = [
      '書き出しの文。',
      '',
      '# 取り込み',
      '取り込みの説明。',
      '',
      '## 先頭ゼロ',
      'ゼロが落ちる。',
      '',
      '### 対処',
      '文字列にする。',
      '',
      '## 文字化け',
      'Shift_JIS で読む。',
    ].join('\n');
    const chunks = chunksOf('CSV の手引き', body);
    expect(chunks.map((c) => [c.index, c.anchor, c.text])).toEqual([
      [0, null, '検索文書: CSV の手引き\n書き出しの文。'],
      [1, 'a-取り込み', '検索文書: CSV の手引き\n取り込み\n取り込みの説明。'],
      [2, 'a-先頭ゼロ', '検索文書: CSV の手引き\n取り込み > 先頭ゼロ\nゼロが落ちる。'],
      [3, 'a-対処', '検索文書: CSV の手引き\n取り込み > 先頭ゼロ > 対処\n文字列にする。'],
      // 浅い見出しが来たら、それより深い見出しは階層から外れる
      [4, 'a-文字化け', '検索文書: CSV の手引き\n取り込み > 文字化け\nShift_JIS で読む。'],
    ]);
    // 範囲は見出しの行を含まない、節の本文だけ
    expect(chunks.map((c) => rangeOf(body, c))).toEqual([
      '書き出しの文。',
      '取り込みの説明。',
      'ゼロが落ちる。',
      '文字列にする。',
      'Shift_JIS で読む。',
    ]);
  });

  it('見出しだけの節・空白だけの書き出し・空の本文からは節を作らない', () => {
    expect(chunksOf('題だけ', '')).toEqual([]);
    expect(chunksOf('空白だけ', ' \n\n\t\n')).toEqual([]);
    const body = '\n\n# 手順\n\n## 準備\n道具をそろえる。\n## 後片付け\n';
    expect(chunksOf('手順書', body).map((c) => [c.index, c.anchor, c.text])).toEqual([
      // 見出しだけの「手順」は、子の節の階層に残る
      [0, 'a-準備', '検索文書: 手順書\n手順 > 準備\n道具をそろえる。'],
    ]);
  });

  it('下線の見出し（Setext）の下線は本文に入れない', () => {
    const body = '概要\n====\n全体の説明。\n';
    const headings: NoteHeading[] = [{ depth: 1, text: '概要', anchor: 'gaiyou', offset: 0 }];
    expect(chunksOf('題', body, headings).map((c) => c.text)).toEqual([
      '検索文書: 題\n概要\n全体の説明。',
    ]);
  });

  it('長い節だけを段落の境で分け、分けた節にも同じ見出しと階層を付ける', () => {
    const paragraph = (mark: string) => mark.repeat(EMBEDDING_CHUNK_MAX_LENGTH / 2 - 10);
    const body = ['## 長い節', paragraph('あ'), '', paragraph('い'), '', paragraph('う')].join(
      '\n',
    );
    const chunks = chunksOf('題', body);
    // 「あ」と「い」で上限に収まり、「う」は次の節になる
    expect(chunks.map((c) => [c.index, c.anchor])).toEqual([
      [0, 'a-長い節'],
      [1, 'a-長い節'],
    ]);
    expect(rangeOf(body, chunks[0] as EmbeddingChunk)).toBe(
      `${paragraph('あ')}\n\n${paragraph('い')}`,
    );
    expect(rangeOf(body, chunks[1] as EmbeddingChunk)).toBe(paragraph('う'));
    expect(chunks[1]?.text).toBe(`検索文書: 題\n長い節\n${paragraph('う')}`);
  });

  it('上限を超える 1 つの段落は上限ごとに切り、サロゲートペアの間では切らない', () => {
    // 「𠮷」は UTF-16 で 2 つの単位。上限の位置がペアの間に来るように 1 文字ずらす
    const body = `a${'𠮷'.repeat(EMBEDDING_CHUNK_MAX_LENGTH)}`;
    const chunks = chunksOf('題', body, []);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.end - chunk.start).toBeLessThanOrEqual(EMBEDDING_CHUNK_MAX_LENGTH);
      expect(rangeOf(body, chunk)).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
    // 切った節をつなぐと、もとの本文に戻る
    expect(chunks.map((c) => rangeOf(body, c)).join('')).toBe(body);
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
  });
});

describe('embeddingGeneration', () => {
  const model = { name: 'cl-nagoya/ruri-v3-130m', revision: 'abc123', dimensions: 512 };

  it('同じモデルなら同じ世代で、モデルの名前・リビジョン・次元のどれかが違えば別の世代', () => {
    const id = embeddingGeneration(model).id;
    expect(embeddingGeneration({ ...model }).id).toBe(id);
    const others = [
      embeddingGeneration({ ...model, name: 'cl-nagoya/ruri-v3-310m' }).id,
      embeddingGeneration({ ...model, revision: 'def456' }).id,
      embeddingGeneration({ ...model, dimensions: 768 }).id,
    ];
    expect(new Set([id, ...others]).size).toBe(4);
  });

  it('世代にモデルと、埋め込む文字の書式・節の分け方の版を記録する', () => {
    expect(embeddingGeneration(model)).toMatchObject({
      model,
      inputFormat: expect.any(Number),
      chunking: expect.any(Number),
    });
  });
});

describe('embeddingQueryText', () => {
  it('検索語の先頭に ruri-v3 の検索語のプレフィックスを 1 回だけ付ける', () => {
    expect(embeddingQueryText('先頭の0が消える')).toBe('検索クエリ: 先頭の0が消える');
  });
});

describe('embeddingChunks の上限', () => {
  it('見出しが長くても、節に添える分は短く切る（識別子の途中では切らない）', () => {
    const long = `${'あ'.repeat(ANCESTOR_MAX_LENGTH - 6)}ERR_420 の対処`;
    const body = `# ${long}\n\n## 手順\n\n再実行する。`;
    const published = { title: '長い見出し', body, headings: headingsOf(body) };
    const [chunk] = embeddingChunks(published);
    expect(chunk?.text).toBe(
      `検索文書: 長い見出し\n${'あ'.repeat(ANCESTOR_MAX_LENGTH - 6)} > 手順\n再実行する。`,
    );
    if (chunk === undefined) throw new Error('節がない');
    expect(chunkChecker(published, { identifiers: ['ERR_42'] })(chunk)).toBe(false);
  });

  it(`節は先頭から ${EMBEDDING_CHUNKS_MAX} 個まで`, () => {
    const body = '# a\nb\n'.repeat(EMBEDDING_CHUNKS_MAX + 1);
    const chunks = embeddingChunks({ title: '', body, headings: headingsOf(body) });
    expect(chunks).toHaveLength(EMBEDDING_CHUNKS_MAX);
    expect(chunks.at(-1)?.index).toBe(EMBEDDING_CHUNKS_MAX - 1);
  });
});

describe('chunkChecker', () => {
  const body = [
    '書き出し',
    '# ERR_42',
    '## 二重実行を防ぐ',
    '処理済みの印を確かめてから再実行する。',
    '# ERR_43',
    '二重に処理しないよう、印を消してから再実行する。',
    '# 似た番号',
    'ERR_420 と ERR_42A の対処。',
  ].join('\n\n');
  const published = { title: 'エラーの対処', body, headings: headingsOf(body) };
  const chunkAt = (text: string) => {
    const chunk = embeddingChunks(published).find((c) => rangeOf(body, c).includes(text));
    if (chunk === undefined) throw new Error(`節がない: ${text}`);
    return chunk;
  };

  it('節の見出しの階層か本文にある識別子だけを、その節の識別子とみなす（同じノートのほかの節の識別子は使わない）', () => {
    expect(chunkChecker(published, { identifiers: ['ERR_42'] })(chunkAt('処理済みの印'))).toBe(
      true,
    );
    expect(chunkChecker(published, { identifiers: ['ERR_42'] })(chunkAt('印を消して'))).toBe(false);
    expect(chunkChecker(published, { identifiers: ['err_43'] })(chunkAt('印を消して'))).toBe(true);
  });

  it('識別子は識別子全体で照合する（ERR_420・ERR_42A は ERR_42 ではない）', () => {
    expect(chunkChecker(published, { identifiers: ['ERR_42'] })(chunkAt('ERR_420 と'))).toBe(false);
  });

  it('題にある識別子は、どの節にもある（埋め込んだ文字に題も入る）', () => {
    const titled = { ...published, title: 'ERR_43 の対処' };
    expect(chunkChecker(titled, { identifiers: ['ERR_43'] })(chunkAt('処理済みの印'))).toBe(true);
  });

  it('長い節を上限で切った境目が識別子の途中にあっても、本文の続きを見て識別子全体で照合する（ERR_420 の ERR_42 までを ERR_42 と読まない）', () => {
    const cutBody = `${'x'.repeat(793)} ERR_420 の原因と ERR_43 の対処`;
    const split = { title: '長い記録', body: cutBody, headings: [] };
    const [first, second] = embeddingChunks(split);
    if (first === undefined || second === undefined) throw new Error('節が 2 つに分かれない');
    // 1 つ目の節の埋め込んだ文字は ERR_42 で終わるが、本文では ERR_420 の途中
    expect(first.text.endsWith(' ERR_42')).toBe(true);
    expect(chunkChecker(split, { identifiers: ['ERR_42'] })(first)).toBe(false);
    expect(chunkChecker(split, { identifiers: ['ERR_43'] })(second)).toBe(true);
    // 境目をまたぐ識別子は、どちらの節にも識別子全体ではない
    expect(chunkChecker(split, { identifiers: ['ERR_420'] })(second)).toBe(false);
  });

  it('長い節を切った境目が日付の途中にあっても、残りの文字を違う値と読まない（180日 の 80日 からを 80日 と読まない）', () => {
    const split = { title: '長い記録', body: `${'あ'.repeat(799)}180日 で終わる`, headings: [] };
    const second = embeddingChunks(split)[1];
    if (second === undefined) throw new Error('節が 2 つに分かれない');
    expect(second.text).toContain('\n80日 で終わる');
    const times = [{ unit: 'days' as const, values: [180] }];
    expect(chunkChecker(split, { times })(second)).toBe(true);
  });

  it('題と見出しの中の「 > 」では分けず、途中の年を終わりの年と読まない', () => {
    const times = [{ unit: 'year' as const, values: [2024] }];
    const usable = (title: string, heading: string) => {
      const text = `# ${heading}\n\n手順`;
      const note = { title, body: text, headings: headingsOf(text) };
      const [chunk] = embeddingChunks(note);
      return chunk !== undefined && chunkChecker(note, { times })(chunk);
    };
    expect(usable('棚卸し 2023 > 手順', '準備')).toBe(true);
    expect(usable('棚卸し', '資料 2023 > 手順')).toBe(true);
    expect(usable('棚卸し 2023', '準備')).toBe(false);
    expect(usable('棚卸し', '資料 2023')).toBe(false);
  });

  it('識別子がなければ、どの節も使う。版の節にない範囲なら使わない', () => {
    expect(chunkChecker(published, { identifiers: [] })(chunkAt('書き出し'))).toBe(true);
    expect(chunkChecker(published, { identifiers: ['ERR_42'] })({ start: 0, end: 3 })).toBe(false);
  });
});

describe('nextEmbeddingAt', () => {
  it('続けて失敗するほど間をあけ、5 回目の失敗で null（隔離）にする', () => {
    const now = new Date('2026-12-21T10:00:00.000+09:00');
    const minutes = Array.from({ length: 5 }, (_, i) => {
      const next = nextEmbeddingAt(i + 1, now);
      return next === null ? null : (next.getTime() - now.getTime()) / 60_000;
    });
    expect(minutes).toEqual([1, 2, 4, 8, null]);
  });
});

describe('initialBuildState', () => {
  it('隔離していない対象が残っていれば building。隔離した数が許す数を超えていても、残りを先に作る', () => {
    expect(initialBuildState({ remaining: 1, quarantined: 0, indexed: 10 })).toBe('building');
    expect(initialBuildState({ remaining: 1, quarantined: 5, indexed: 10 })).toBe('building');
  });

  it('残りがなく、隔離した数が索引のノートの 10%（少なくとも 1 件）までなら ready、超えたら tooManyQuarantined', () => {
    const states = (indexed: number, quarantined: number[]) =>
      quarantined.map((q) => initialBuildState({ remaining: 0, quarantined: q, indexed }));
    expect(states(0, [0])).toEqual(['ready']);
    expect(states(3, [0, 1, 2])).toEqual(['ready', 'ready', 'tooManyQuarantined']);
    expect(states(29, [2, 3])).toEqual(['ready', 'tooManyQuarantined']);
    expect(states(30, [3, 4])).toEqual(['ready', 'tooManyQuarantined']);
  });
});

describe('attachmentChunks', () => {
  const chunksOfFile = (text: string) => attachmentChunks({ filename: '手順書.docx', text });

  it('見出しの行ごとに分け、ファイル名と親の見出しの階層を添えて埋め込む。抜粋には見出しの行も入れる', () => {
    expect(
      chunksOfFile('書き出し\n\n# 運用\n毎朝\n\n## 再実行\n印を確かめる\n\n# 連絡先\n情シス'),
    ).toEqual([
      { index: 0, excerpt: '書き出し', text: '検索文書: 手順書.docx\n書き出し' },
      { index: 1, excerpt: '# 運用\n毎朝', text: '検索文書: 手順書.docx\n# 運用\n毎朝' },
      {
        index: 2,
        excerpt: '## 再実行\n印を確かめる',
        text: '検索文書: 手順書.docx\n運用\n## 再実行\n印を確かめる',
      },
      { index: 3, excerpt: '# 連絡先\n情シス', text: '検索文書: 手順書.docx\n# 連絡先\n情シス' },
    ]);
    expect(chunksOfFile(' \n\n')).toEqual([]);
  });

  it('空行のない長い文字は行の境で上限に収め、識別子の途中で切らない。1 行が上限より長ければ上限で切る', () => {
    const lines = Array.from(
      { length: 60 },
      (_, i) => `手順 ERR_${1000 + i} を確かめて、もう一度動かす`,
    );
    const chunks = chunksOfFile(lines.join('\n'));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.excerpt.length <= ATTACHMENT_CHUNK_MAX_LENGTH)).toBe(true);
    expect(chunks.flatMap((c) => c.excerpt.split('\n'))).toEqual(lines);
    expect(
      chunksOfFile('あ'.repeat(ATTACHMENT_CHUNK_MAX_LENGTH + 1)).map((c) => c.excerpt.length),
    ).toEqual([ATTACHMENT_CHUNK_MAX_LENGTH, 1]);
  });

  it('長い見出しを子の節に添えるために短くするときも、サロゲートペアの間では切らない', () => {
    // 「𠮷」は UTF-16 で 2 つの単位。上限（100）の位置がペアの間に来るように 1 文字ずらす
    const [, child] = chunksOfFile(`# a${'𠮷'.repeat(80)}\n\n## 子\n本文`);
    expect(child?.text).toBe(`検索文書: 手順書.docx\na${'𠮷'.repeat(49)}\n## 子\n本文`);
  });

  it('長い見出しを子の節に添えるために短くするときも、識別子の途中では切らない', () => {
    const before = 'あ'.repeat(94);
    const [, child] = chunksOfFile(`# ${before}ERR_420 の対処\n## 子\n本文`);
    expect(child?.text).toBe(`検索文書: 手順書.docx\n${before}\n## 子\n本文`);
  });

  it('1 行が上限より長くても、識別子の途中では切らず、識別子の前で切る', () => {
    const before = 'あ'.repeat(ATTACHMENT_CHUNK_MAX_LENGTH - 6);
    expect(chunksOfFile(`${before}ERR_420を直す`).map((c) => c.excerpt)).toEqual([
      before,
      'ERR_420を直す',
    ]);
    // 識別子をつくる文字だけが上限より長く続くときは、上限で切る
    expect(
      chunksOfFile('a1'.repeat(ATTACHMENT_CHUNK_MAX_LENGTH)).map((c) => c.excerpt.length),
    ).toEqual([ATTACHMENT_CHUNK_MAX_LENGTH, ATTACHMENT_CHUNK_MAX_LENGTH]);
  });

  it('長い節を分けたら、2 つ目からの節にも、いまの見出しを階層に添える', () => {
    const line = 'い'.repeat(ATTACHMENT_CHUNK_MAX_LENGTH - 20);
    expect(chunksOfFile(`# 運用\n## 障害対応\n${line}\n${line}`).map((c) => c.text)).toEqual([
      '検索文書: 手順書.docx\n# 運用',
      `検索文書: 手順書.docx\n運用\n## 障害対応\n${line}`,
      `検索文書: 手順書.docx\n運用 > 障害対応\n${line}`,
    ]);
  });

  it('識別子の文字が上限より長く続くなら、前で切っても途中で切れるので、短い前置きだけの節を作らずに上限で切る', () => {
    const line = `値:${'a1'.repeat(200)}`;
    expect(chunksOfFile(line).map((c) => c.excerpt)).toEqual([
      line.slice(0, ATTACHMENT_CHUNK_MAX_LENGTH),
      line.slice(ATTACHMENT_CHUNK_MAX_LENGTH),
    ]);
  });

  it('節の数の上限までの、先頭の節だけを返す', () => {
    const text = Array.from({ length: ATTACHMENT_CHUNKS_MAX + 5 }, (_, i) => `# ${i}\n本文`).join(
      '\n',
    );
    const chunks = chunksOfFile(text);
    expect(chunks).toHaveLength(ATTACHMENT_CHUNKS_MAX);
    expect(chunks.at(-1)?.excerpt).toBe(`# ${ATTACHMENT_CHUNKS_MAX - 1}\n本文`);
  });

  it('とても長い親の見出しは、先頭だけを階層に入れる', () => {
    const [, child] = chunksOfFile(`# ${'長'.repeat(200)}\n## 子\n本文`).slice(-2);
    expect(child?.text).toBe(`検索文書: 手順書.docx\n${'長'.repeat(100)}\n## 子\n本文`);
  });

  it('表の行だけのファイル（CSV・TSV）は、意味検索の節を作らない', () => {
    for (const filename of ['一覧.csv', '一覧.TSV'])
      expect(attachmentChunks({ filename, text: '番号,名称\n1,温度計' })).toEqual([]);
  });
});
