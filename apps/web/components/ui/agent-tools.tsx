'use client';

import { createAgent, registerTools } from '@ui-sdk/react/agent';
import { createAlertDialogController } from '@ui-sdk/react/alert-dialog';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, useEffect, useState } from 'react';
import { allowStep, answerOf, exposesToAgents } from '../../lib/agent-tools';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from './alert-dialog';
import { CheckIcon, XIcon } from './icons';

const asking = createAlertDialogController();
/** 確認のダイアログに出す文を変える。Registration が描かれている間だけ差し替わる */
let showSentence: (sentence: string) => void = () => {};

// 部品が描かれる前に作っておく。画面全体でひとつ。
// 人に聞くのはここの allow に置く。人が断ったとき、エージェントに「人が断った」と届くのはここだけ
const agent = createAgent({
  allow: (step, { signal }) =>
    allowStep(step, async (confirm) => {
      showSentence(confirm);
      // 待っている間にエージェントが取りやめたり、5 分が過ぎたりすると signal で閉じる
      const result = await asking.open({ signal });
      return answerOf(result.returnValue, window.location.pathname);
    }),
});

/**
 * ブラウザーに組み込まれたエージェントへ、画面の部品を WebMCP の snapshot・act・query として出す。
 * WebMCP のないブラウザーでは何もしない。レイアウトに一度だけ置く。
 * 画面の中の遷移ではレイアウトが作り直されないので、パスを見てトークンの画面では登録を解き、出たら登録し直す
 */
export function AgentTools() {
  // パスはリクエストごとに決まるので、事前描画を止めないよう Suspense の中で読む
  return (
    <Suspense fallback={null}>
      <Registration />
    </Suspense>
  );
}

function Registration() {
  const t = useTranslations('AgentTools');
  const exposed = exposesToAgents(usePathname());
  const [sentence, setSentence] = useState('');
  showSentence = setSentence;

  useEffect(() => {
    if (!exposed) {
      // 確認を待つ間にトークンの画面へ移ったら、聞くのをやめる
      asking.close();
      return;
    }
    // 登録を解いても、動いている act は止まらない。手順ごとにいまのパスを見て、トークンの画面では断る
    return registerTools(agent, { allow: () => exposesToAgents(window.location.pathname) });
  }, [exposed]);

  return (
    <AlertDialog controller={asking}>
      {/* エージェントがこのダイアログを自分で「許可する」と押せないよう、エージェントから隠す */}
      <AlertDialogContent data-agent-hidden="">
        <AlertDialogTitle>{t('title')}</AlertDialogTitle>
        <AlertDialogDescription>{t('request', { sentence })}</AlertDialogDescription>
        <p className="m-0 text-muted">{t('caution')}</p>
        <div className="flex flex-wrap gap-2">
          <AlertDialogClose>
            <XIcon />
            {t('deny')}
          </AlertDialogClose>
          <AlertDialogClose value="allow">
            <CheckIcon />
            {t('allow')}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
