import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api';
import { until } from './testing/until';

const attachment = {
  id: 'a1',
  filename: '図.png',
  contentType: 'image/png',
  size: 3,
  url: '/files/a1/%E5%9B%B3.png',
};

/** 送った量と応答をテストが決める XMLHttpRequest */
class FakeXhr {
  static last: FakeXhr | undefined;
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  responseType = '';
  status = 0;
  statusText = '';
  response: Blob | null = null;
  opened: string[] = [];
  headers = new Headers();
  body: Blob | null = null;
  private type = '';
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.opened = [method, url];
  }
  setRequestHeader(name: string, value: string) {
    this.headers.set(name, value);
  }
  send(body: Blob) {
    this.body = body;
  }
  abort() {
    this.onabort?.();
  }
  getAllResponseHeaders() {
    return `content-type: ${this.type}\r\nx-request-id: r1\r\n`;
  }
  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
  }
  respond(status: number, body: object, type = 'application/json') {
    this.status = status;
    this.type = type;
    this.response = new Blob([JSON.stringify(body)]);
    this.onload?.();
  }
}

const api = createApiClient('http://api.test/api/v1');
const file = new File([new Uint8Array([1, 2, 3])], '図.png', { type: 'image/png' });
const onUploadProgress = vi.fn();
const start = async (signal?: AbortSignal) => {
  const result = api.attachments.upload({ file }, { context: { onUploadProgress }, signal });
  // 失敗を待つ前に「処理されない拒否」にしない
  result.catch(() => {});
  const xhr = await until(() => {
    if (FakeXhr.last?.body == null) throw new Error('まだ送っていない');
    return FakeXhr.last;
  });
  return { result, xhr };
};

beforeEach(() => {
  FakeXhr.last = undefined;
  onUploadProgress.mockReset();
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('fetch では送らない')));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('進み具合を受け取るアップロード', () => {
  it('送った割合を知らせ、fetch と同じ要求を送って、同じ応答を返す', async () => {
    const { result, xhr } = await start();

    expect(xhr.opened).toEqual(['POST', 'http://api.test/api/v1/attachments']);
    const form = await new Response(xhr.body, { headers: xhr.headers }).formData();
    expect((form.get('file') as File).name).toBe('図.png');

    xhr.progress(1, 4);
    xhr.progress(4, 4);
    expect(onUploadProgress.mock.calls).toEqual([[0.25], [1]]);

    xhr.respond(201, attachment);
    await expect(result).resolves.toEqual(attachment);
  });

  it('API が断ったら、fetch と同じエラーにする', async () => {
    const { result, xhr } = await start();
    xhr.respond(
      413,
      { type: 'about:blank', status: 413, code: 'PAYLOAD_TOO_LARGE', title: '大きすぎる' },
      'application/problem+json',
    );
    await expect(result).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE', status: 413 });
  });

  it('通信が切れたら失敗にする', async () => {
    const { result, xhr } = await start();
    xhr.onerror?.();
    await expect(result).rejects.toBeInstanceOf(TypeError);
  });

  it('中止すると送るのをやめる', async () => {
    const abort = new AbortController();
    const { result } = await start(abort.signal);
    abort.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  });
});
