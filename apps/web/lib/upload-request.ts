/** XMLHttpRequest の応答のヘッダー（1 行に 1 つ、「名前: 値」）を Headers にする */
function parseHeaders(raw: string): Headers {
  const headers = new Headers();
  for (const line of raw.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
  }
  return headers;
}

/**
 * fetch と同じように要求を送って応答を返し、本文を送った割合（0〜1）を onProgress で知らせる。
 * fetch は送った量を教えないので、大きなファイルのアップロードだけ XMLHttpRequest で送る
 */
export async function sendWithProgress(
  request: Request,
  onProgress: (ratio: number) => void,
): Promise<Response> {
  const body = await request.blob();
  const { signal } = request;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const settle = (finish: () => void) => () => {
      signal.removeEventListener('abort', abort);
      finish();
    };
    signal.addEventListener('abort', abort);
    xhr.open(request.method, request.url);
    xhr.responseType = 'blob';
    request.headers.forEach((value, name) => {
      xhr.setRequestHeader(name, value);
    });
    xhr.upload.onprogress = ({ lengthComputable, loaded, total }) => {
      if (lengthComputable && total > 0) onProgress(loaded / total);
    };
    xhr.onload = settle(() =>
      resolve(
        new Response(xhr.response, {
          status: xhr.status,
          statusText: xhr.statusText,
          headers: parseHeaders(xhr.getAllResponseHeaders()),
        }),
      ),
    );
    xhr.onerror = settle(() => reject(new TypeError('Failed to fetch')));
    xhr.onabort = settle(() => reject(signal.reason));
    xhr.send(body);
  });
}
