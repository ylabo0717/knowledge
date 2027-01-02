/** 字を読み込み終えたことにする（jsdom には document.fonts がない）。戻す関数を返す */
export function loadedFonts(): () => void {
  Object.defineProperty(document, 'fonts', {
    value: { ready: Promise.resolve() },
    configurable: true,
  });
  return () => {
    Reflect.deleteProperty(document, 'fonts');
  };
}
