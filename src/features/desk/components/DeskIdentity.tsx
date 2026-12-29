import React from 'react';
import { VelaFold } from './VelaFold';
import { useTranslation } from 'react-i18next';

export function DeskIdentity({ section, id }: { section: 'desk' | 'profile' | 'orders'; id?: string }) {
  const { t } = useTranslation('desk');
  const Title = id ? 'h2' : 'h1';
  return (
    <>
      <VelaFold className="desk-vela-sails shrink-0" />
      {section !== 'desk' ? <Title id={id}>{t(`tabs.${section}`)}</Title> :
      <Title id={id} title={t('shell.title')} className="desk-vela">
        <span className="desk-vela-wordmark">{t('shell.agent')}</span>{' '}
        <span className="desk-agent-kind">{t('shell.kind')}</span>
      </Title>}
    </>
  );
}
