/**
 * 検証用の偽物の TEI（text-embeddings-inference）。verify.sh up が起動し、API とジョブ処理の EMBEDDING_URL に渡す。
 * POST /embed に、文字の 2-gram で決まるベクトル（packages/adapters の fakeEmbedding）を返す。
 * GET /info は、fake-bigram のリビジョン 1 を名乗る。
 * 本物のモデルは読めない環境（クラウドのコンテナなど）でも、埋め込みを作るジョブと意味検索の索引を本物の DB で動かせる。
 * 受け取った文字はどこにも書かない。要求ごとに、検索語（「検索クエリ: 」で始まる入力。API のおすすめの検索）と節（ジョブ処理）の
 * 入力の数だけを 1 行の JSON で書く（識別子だけの検索で API が埋め込みを呼ばないことを、ログの queries の数で確かめる）。
 * 2 つ目の引数を渡すと、その文字を含む入力のある要求だけを 413 で断る（そのノートだけの埋め込みの失敗を確かめる）
 *
 *   tsx fake-tei.mts <ポート> [断る文字]
 */
import { FakeTei } from '../../../../packages/adapters/src/testing/fake-tei.js';
import { EMBEDDING_QUERY_PREFIX } from '../../../../packages/core/src/domain/embedding.js';

const port = Number(process.argv[2]);
const rejected = process.argv[3];
if (!Number.isInteger(port) || port <= 0)
  throw new Error('ポートを渡す（例: tsx fake-tei.mts 18080）');
const tei = await FakeTei.start({ port });
tei.info = { model_id: 'fake-bigram', model_sha: '1' };
const reply = tei.reply;
tei.reply = (request) => {
  const queries = request.inputs.filter((input) => input.startsWith(EMBEDDING_QUERY_PREFIX)).length;
  console.log(JSON.stringify({ embed: { queries, documents: request.inputs.length - queries } }));
  if (rejected !== undefined && request.inputs.some((input) => input.includes(rejected))) {
    return { status: 413, body: { error: 'rejected', error_type: 'Validation' } };
  }
  return reply(request);
};
console.log(`偽物の TEI が ${tei.url} で待ち受けている`);
