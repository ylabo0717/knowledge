/** ブラウザーの中で作ったファイルを、利用者のパソコンに保存する */
export function saveFile(file: Blob, name: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  // すぐに消すと、保存が始まる前に読めなくなるブラウザーがある。画面を離れれば消える小さなものなので、残しておく
}
