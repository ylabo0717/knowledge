'use client';

import { useEffect } from 'react';
import { markSiteGuideSeen } from '../../lib/site-guide-seen';

/** 「このサイトについて」を開いたことを記録し、トップの案内のカードを出なくする。recorded は、もう API に記録があるか。何も描かない */
export function SeenRecorder({ recorded }: { recorded: boolean }) {
  useEffect(() => {
    markSiteGuideSeen(recorded);
  }, [recorded]);
  return null;
}
