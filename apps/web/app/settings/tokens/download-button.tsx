'use client';

import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { DownloadIcon } from '../../../components/ui/icons';
import { saveFile } from '../../../lib/save-file';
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
      const made = await make();
      saveFile(new File([made], name, { type: made.type }));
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
