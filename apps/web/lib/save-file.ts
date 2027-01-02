/** ファイルとして保存させる。すぐに消すと、保存が始まる前に読めなくなるブラウザーがあるので、1 分たってから消す */
export function saveFile(file: File): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
