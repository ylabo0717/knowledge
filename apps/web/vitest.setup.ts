// jsdom は画面を並べないので、見える所まで送る関数を持たない。送ったかを確かめるテストは、自分で差し替える
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= () => {};
