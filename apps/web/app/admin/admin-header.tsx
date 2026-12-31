import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { PageHeader } from '../page-header';

/** 管理の子の画面の頭。どの画面からも、管理のトップへ戻れるようにする */
export function AdminHeader({ title, guide }: { title: string; guide?: ReactNode }) {
  const t = useTranslations('Admin');
  return <PageHeader title={title} guide={guide} back={{ href: '/admin', label: t('back') }} />;
}
