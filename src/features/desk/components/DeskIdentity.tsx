import React from 'react';
import { useTranslation } from 'react-i18next';

/** Reconstructed from the Vela film header. Outlines keep the lettering independent of device fonts. */
function VelaWordmark() {
  return (
    <svg aria-hidden="true" className="desk-vela-wordmark" viewBox="0 0 88 36" width="56" height="23"
      fill="currentColor" fillRule="evenodd">
      <path d="M0 3H14V3.6L11.5 4.4 19 26 26 5 22.5 3.6V3H30V3.6L27.5 5 17.4 34H14L3 4.4 0 3.6Z" />
      <path d="M34 21C34 28 36.5 31 41 31Q45 31 47.5 28L48 28.4Q45 34.5 38 34.5C31 34.5 26.5 30 26.5 23C26.5 16 31 11.5 38 11.5C45 11.5 48.5 15.6 48 21ZM34 20H41.5C41.5 14.5 40.5 12.4 38 12.4C35.5 12.4 34.3 15.1 34 20Z" />
      <path d="M50 3L60 1V32L62.5 33.4V34H50V33.4L52.7 32V5L50 3.7Z" />
      <path d="M65 16C66 13 70.5 11.5 75.5 11.5C82 11.5 85 13.5 85 19V30Q85 33 87.5 31.5L88 32Q86 34.5 82 34.5Q78.5 34.5 77.8 31Q75 34.5 70.5 34.5C66.4 34.5 64 32.3 64 29C64 24 69 22.5 77.7 21.3V17C77.7 14 76.5 12.4 74 12.4Q72 12.4 71.5 13.5C73 17.5 71.5 20 68.5 20C66 20 64.5 18.5 65 16ZM77.7 22.3C73.4 23.2 71.3 24.5 71.3 28C71.3 32 74.4 33 77.7 30Z" />
    </svg>
  );
}

export function DeskIdentity({ section, id }: { section: 'desk' | 'profile' | 'orders'; id?: string }) {
  const { t } = useTranslation('desk');
  const Title = id ? 'h2' : 'h1';
  return (
    <>
      <svg aria-hidden="true" width="34" height="28" viewBox="0 0 36 30" className="desk-vela-sails shrink-0">
        <path fill="#494c9d" d="M1 28Q16 16 23 2Q22 16 15 26Q8 26 1 28Z" />
        <path fill="#147e74" d="M17 25Q23 16 24 6Q26 17 35 24Q25 22 17 25Z" />
      </svg>
      {section !== 'desk' ? <Title id={id}>{t(`tabs.${section}`)}</Title> :
      <Title id={id} title={t('shell.title')} className="desk-vela">
        <VelaWordmark />
        <span className="sr-only">{t('shell.agent')}</span>{' '}
        <span className="desk-agent-kind">{t('shell.kind')}</span>
        <span className="desk-vela-wave" aria-hidden="true">
          <i /><i /><i /><i /><i /><i /><i />
        </span>
      </Title>}
    </>
  );
}
