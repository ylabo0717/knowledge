import { useLayoutEffect } from 'react';

/**
 * 外部の動画の枠（lib/external-video.ts）のボタンを押したら、そのサイトのプレーヤーに替える。
 * iframe は React で描かず、押したその場で作る。再生の許しは、押した操作のすぐあとにしか効かないため。
 * 画面を離れるとボタンに戻す。画面は隠れるだけで残る（Next.js の Activity）ので、そのままだと音が鳴り続ける
 */
export function ExternalVideo({ frame }: { frame: HTMLElement }) {
  useLayoutEffect(() => {
    const stage = frame.querySelector('.external-video-stage');
    const button = stage?.querySelector('button');
    if (!stage || !button) return;
    const play = () => {
      const player = document.createElement('iframe');
      // 画面の Referrer-Policy（same-origin）のままだと、YouTube が埋め込み元を確かめられず再生を断る。伝えるのはオリジンだけで、ノートの URL は伝えない
      player.referrerPolicy = 'strict-origin-when-cross-origin';
      player.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
      player.title = button.dataset.title ?? '';
      player.src = button.dataset.frameUrl ?? '';
      stage.replaceChildren(player);
      // ボタンが消えてフォーカスが body に落ち、キーボードの位置が失われるのを防ぐ
      player.focus();
    };
    button.addEventListener('click', play);
    return () => {
      button.removeEventListener('click', play);
      stage.replaceChildren(button);
    };
  }, [frame]);
  return null;
}
