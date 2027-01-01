/** 圧縮していない ZIP の中身を、末尾の目次から読む */
export async function unzip(zip: Blob): Promise<Map<string, string>> {
  const bytes = Buffer.from(await zip.arrayBuffer());
  const files = new Map<string, string>();
  let entry = bytes.indexOf('PK\x01\x02');
  while (entry !== -1) {
    const size = bytes.readUInt32LE(entry + 20);
    const nameEnd = entry + 46 + bytes.readUInt16LE(entry + 28);
    const local = bytes.readUInt32LE(entry + 42);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    files.set(
      bytes.toString('utf8', entry + 46, nameEnd),
      bytes.toString('utf8', start, start + size),
    );
    entry = bytes.indexOf('PK\x01\x02', nameEnd);
  }
  return files;
}
