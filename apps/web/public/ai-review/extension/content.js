// 画面の頼み（postMessage）を拡張に渡し、答えを画面に返す。画面との約束は apps/web/lib/ai-review-bridge.ts
// 登録からと、開いているページへの差し込みとで、同じページに 2 度入ることがある。2 つが答えると、レビューが 2 つ動く
if (!globalThis.knowledgeAiReview) {
  globalThis.knowledgeAiReview = true;
  addEventListener('message', async ({ source, origin, data }) => {
    // ページの中の枠（投稿された HTML など）も、ここに送れる
    if (source !== window || origin !== location.origin) return;
    if (data?.knowledge !== 'ai-review' || !data.ask) return;
    // 拡張を更新するか外すと、残った古い content.js からは届かず、ここで例外になる。答えないので、画面には拡張がないのと同じに見える
    const answer = await chrome.runtime.sendMessage(data.ask);
    postMessage({ knowledge: 'ai-review', id: data.id, answer }, location.origin);
  });
}
// 編集画面を開いたまま許したときに、読み込み直さずに使えるようにする。許し直したときも知らせるので、上の条件の外に置く
postMessage({ knowledge: 'ai-review', ready: true }, location.origin);
