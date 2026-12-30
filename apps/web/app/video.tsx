import { useEffect } from 'react';

/**
 * 本文の中の動画（lib/file-cards.ts の video が書いた枠）を、ブラウザーが再生できなければダウンロードのカードに替える。
 * 再生そのものはブラウザーの操作に任せる。途中で通信が切れただけなら、読んだところまで見られるので替えない
 */
export function Video({ frame }: { frame: HTMLElement }) {
  useEffect(() => {
    const video = frame.querySelector('video');
    const card = frame.querySelector('template');
    if (video === null || card === null) return;
    const check = () => {
      const { error, readyState, videoWidth } = video;
      const broken = error?.code !== undefined && error.code !== MediaError.MEDIA_ERR_NETWORK;
      // 映像の形式だけを扱えないブラウザーは、映像を出さずに音声だけを再生する
      const soundOnly = readyState >= HTMLMediaElement.HAVE_METADATA && videoWidth === 0;
      if (broken || soundOnly) frame.replaceChildren(card.content);
    };
    // この部品が動き出す前に、読めるかが決まっていることがある
    check();
    const pauseOthers = () => {
      if (video.paused) return;
      for (const other of document.querySelectorAll<HTMLVideoElement>('.video-embed video')) {
        if (other !== video && !other.paused) other.pause();
      }
    };
    video.addEventListener('play', pauseOthers);
    video.addEventListener('error', check);
    video.addEventListener('loadedmetadata', check);
    return () => {
      video.removeEventListener('play', pauseOthers);
      video.removeEventListener('error', check);
      video.removeEventListener('loadedmetadata', check);
    };
  }, [frame]);
  return null;
}
