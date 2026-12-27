'use client';

import { useEffect } from 'react';
import { markSiteGuideSeen } from '../../lib/site-guide-seen';

/** 「このサイトについて」を開いたことを記録し、トップの案内のカードを出なくする。まだ見ていない人のページに置く。何も描かない */
export function SeenRecorder() {
  useEffect(() => {
    markSiteGuideSeen();
  }, []);
  return null;
}
