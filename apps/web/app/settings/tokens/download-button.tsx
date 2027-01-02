'use client';

import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { DownloadIcon } from '../../../components/ui/icons';
import { Failure } from '../../failure-message';

/** 押すと、ブラウザーの中でファイルを作り、利用者のパソコンに保存する */
export function DownloadButton({
  make,
  name,
  label,
  failure,
}: {
  make: () => Promise<Blob>;
  name: string;
  label: string;
  /** 作れなかったときの文 */
  failure: string;
}) {
  const [failed, setFailed] = useState(false);

  async function download() {
    setFailed(false);
    try {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await make());
      link.download = name;
      link.click();
      // すぐに消すと、保存が始まる前に読めなくなるブラウザーがある。画面を離れれば消える小さなものなので、残しておく
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      <Button onClick={download}>
        <DownloadIcon />
        {label}
      </Button>
      {failed && <Failure className="mt-2">{failure}</Failure>}
    </>
  );
}
