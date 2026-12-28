import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { WORDMARK_SRC_SET } from '../utils/brandImages';
import './MobileGateScreen.css';

/** The full-screen notice shown instead of the app below 768 px. */
const MobileGateScreen: React.FC<{ checkDesk?: boolean }> = ({ checkDesk }) => {
  const { t } = useTranslation('common');
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (!checkDesk) return;
    let current = true;
    void import('../features/desk/api/capabilities')
      .then(({ fetchDeskCapabilities }) => current ? fetchDeskCapabilities() : null)
      .then(caps => { if (current) setEnabled(caps?.enabled === true); })
      .catch(() => { /* The ordinary workspace notice remains available offline. */ });
    return () => { current = false; };
  }, [checkDesk]);

  return (
      <div className="mobile-desktop-gate" aria-live="polite">
        <div className="mobile-desktop-gate__orb mobile-desktop-gate__orb--blue" />
        <div className="mobile-desktop-gate__orb mobile-desktop-gate__orb--green" />

        <svg
          className="mobile-desktop-gate__wave"
          viewBox="0 0 1440 120"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d="M0,60 C360,120 720,0 1080,60 C1260,90 1380,75 1440,60 L1440,120 L0,120 Z"
            fill="rgba(93,173,226,0.06)"
          />
          <path
            d="M0,80 C320,30 640,110 960,60 C1200,20 1360,90 1440,70 L1440,120 L0,120 Z"
            fill="rgba(76,175,80,0.05)"
          />
        </svg>

        <div className="mobile-desktop-gate__content">
          <img
            src="/verdaxis-logo-words-right-384.png"
            srcSet={WORDMARK_SRC_SET}
            sizes="180px"
            width={384}
            height={86}
            alt="Verdaxis"
            decoding="async"
            className="mobile-desktop-gate__logo"
          />
          <div className="mobile-desktop-gate__divider" />
          {enabled && checkDesk ? (
            <>
              <h1 className="mobile-desktop-gate__heading">{t('mobileGate.velaHeading')}</h1>
              <p className="mobile-desktop-gate__body">{t('mobileGate.velaBody')}</p>
              <Link to="/m/desk" className="mobile-desktop-gate__vela">
                {t('mobileGate.openVela')} <ArrowRight size={18} aria-hidden />
              </Link>
            </>
          ) : (
            <>
              <Monitor className="mobile-desktop-gate__icon" aria-hidden="true" />
              <h1 className="mobile-desktop-gate__heading">{t('mobileGate.heading')}</h1>
              <p className="mobile-desktop-gate__body">
                {t('mobileGate.bodyLine1')}
                <br />
                {t('mobileGate.bodyLine2')}
              </p>
              <div className="mobile-desktop-gate__pill">
                <span className="mobile-desktop-gate__pill-dot" />
                {t('mobileGate.platform')}
              </div>
            </>
          )}
          <Link to="/" className="mt-6 inline-block text-sm font-semibold text-blue-700 hover:text-blue-900 underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4">
            {t('mobileGate.publicSite')}
          </Link>
        </div>
      </div>
  );
};

export default MobileGateScreen;
