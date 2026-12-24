import React, { useState } from 'react';
import { Link, useNavigate, useParams, useLocation } from 'react-router-dom';
import { Menu, X, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import LanguageSelector from '../LanguageSelector';
import { type SupportedLang } from '../../i18n';
import { useLocalePath } from '../../hooks/useLocalePath';
import { analytics } from '../../services/analytics';
import { WORDMARK_SRC_SET } from '../../utils/brandImages';

const BLUE = '#5DADE2';
const DARK = '#0F172A';

interface DropdownItem {
  label: string;
  to: string;
}

interface NavItem {
  labelKey: string;
  to?: string;
  dropdown?: DropdownItem[];
}

const DropdownMenu: React.FC<{ id: string; open: boolean; items: DropdownItem[]; pathname: string; onClose: () => void }> = ({ id, open, items, pathname, onClose }) => (
  <div
    id={id}
    hidden={!open}
    style={{
      position: 'absolute',
      top: '100%',
      left: 0,
      minWidth: 200,
      background: '#fff',
      borderRadius: 8,
      boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
      border: '1px solid #E2E8F0',
      padding: '8px 0',
      zIndex: 100,
    }}
  >
    {items.map((item) => (
      <Link
        key={item.to}
        to={item.to}
        aria-current={pathname === item.to ? 'page' : undefined}
        onClick={onClose}
        style={{
          display: 'block',
          padding: '10px 20px',
          fontSize: 14,
          color: pathname === item.to ? BLUE : '#334155',
          textDecoration: 'none',
          fontWeight: pathname === item.to ? 600 : 400,
          transition: 'background 0.15s',
        }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLElement).style.background = '#F1F5F9';
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLElement).style.background = 'transparent';
        }}
      >
        {item.label}
      </Link>
    ))}
  </div>
);

export const PublicNav: React.FC = () => {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { lang } = useParams<{ lang: string }>();
  const { t } = useTranslation();
  const lp = useLocalePath();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [desktopDropdown, setDesktopDropdown] = useState<{ key: string; hovered: boolean } | null>(null);
  const appLoginUrl = `https://app.verdaxis.exchange/login?lang=${lang || 'en'}`;
  const analyticsLanguage = lang === 'zh' ? 'zh' : 'en';

  const handleLanguageChange = (newLang: SupportedLang) => {
    const currentLang = (lang === 'zh' ? 'zh' : 'en');
    if (currentLang !== newLang) analytics.track('public_language_changed', { from: currentLang, to: newLang });
    const rest = pathname.replace(/^\/[a-z]{2}/, '');
    navigate(`/${newLang}${rest || '/'}`);
  };

  const NAV_ITEMS: NavItem[] = [
    { labelKey: 'nav.howItWorks', to: lp('/how-it-works') },
    {
      labelKey: 'nav.solutions',
      dropdown: [
        { label: t('nav.forProducers'), to: lp('/for-producers') },
        { label: t('nav.forBuyers'), to: lp('/for-buyers') },
        { label: t('nav.forTraders'), to: lp('/for-traders') },
        { label: t('nav.forFinanciers'), to: lp('/for-financiers') },
      ],
    },
    {
      labelKey: 'nav.fuels',
      dropdown: [
        { label: t('nav.maritime'), to: lp('/fuels/maritime') },
        { label: t('nav.aviation'), to: lp('/fuels/aviation') },
        { label: t('nav.landPower'), to: lp('/fuels/land') },
      ],
    },
    { labelKey: 'nav.compliance', to: lp('/compliance') },
    { labelKey: 'nav.partners', to: lp('/partners') },
    {
      labelKey: 'nav.tools',
      dropdown: [
        { label: t('nav.energyCalculator'), to: lp('/tools/energy-calculator') },
      ],
    },
  ];

  const isActive = (item: NavItem): boolean => {
    if (item.to) return pathname === item.to;
    if (item.dropdown) return item.dropdown.some((d) => pathname === d.to);
    return false;
  };

  return (
    <nav
      className="public-nav"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 50,
        background: 'rgba(255,255,255,0.95)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
        borderBottom: '1px solid #E2E8F0',
      }}
    >
      <div
        style={{
          maxWidth: 1280,
          margin: '0 auto',
          padding: '0 24px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: 64,
        }}
      >
        {/* Logo */}
        <Link to={lp('/')} style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none' }}>
          <img
            src="/verdaxis-logo-words-right-384.png"
            srcSet={WORDMARK_SRC_SET}
            sizes="152px"
            alt="Verdaxis"
            width={384}
            height={86}
            decoding="async"
            style={{
              width: 152,
              height: 42,
              objectFit: 'contain',
              objectPosition: 'left center',
            }}
          />
        </Link>

        {/* Desktop Nav */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
          }}
          className="public-nav-desktop"
        >
          {NAV_ITEMS.map((item) => {
            const panelId = `public-desktop-${item.labelKey.slice(4)}`;
            const expanded = desktopDropdown?.key === item.labelKey;
            return (
              <div
                key={item.labelKey}
                style={{ position: 'relative' }}
                onMouseEnter={item.dropdown ? () => {
                  const focused = document.activeElement;
                  if (desktopDropdown && document.getElementById(
                    `public-desktop-${desktopDropdown.key.slice(4)}`,
                  )?.parentElement?.contains(focused)) return;
                  if (!expanded) setDesktopDropdown({ key: item.labelKey, hovered: true });
                } : undefined}
                onMouseLeave={(event) => {
                  if (expanded && desktopDropdown.hovered && !event.currentTarget.contains(document.activeElement)) {
                    setDesktopDropdown(null);
                  }
                }}
                onBlur={(event) => {
                  if (expanded && !event.currentTarget.contains(event.relatedTarget)) setDesktopDropdown(null);
                }}
                onKeyDown={(event) => {
                  if (expanded && event.key === 'Escape') {
                    event.preventDefault();
                    event.currentTarget.querySelector('button')?.focus();
                    setDesktopDropdown(null);
                  }
                }}
              >
                {item.to ? (
                  <Link
                    to={item.to}
                    aria-current={isActive(item) ? 'page' : undefined}
                    style={{
                      padding: '8px 14px',
                      fontSize: 14,
                      fontWeight: isActive(item) ? 600 : 500,
                      color: isActive(item) ? BLUE : '#475569',
                      textDecoration: 'none',
                      borderRadius: 6,
                      transition: 'color 0.15s, background 0.15s',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                    onMouseEnter={(e) => {
                      if (!isActive(item)) (e.currentTarget as HTMLElement).style.color = DARK;
                      (e.currentTarget as HTMLElement).style.background = '#F1F5F9';
                    }}
                    onMouseLeave={(e) => {
                      (e.currentTarget as HTMLElement).style.color = isActive(item) ? BLUE : '#475569';
                      (e.currentTarget as HTMLElement).style.background = 'transparent';
                    }}
                  >
                    {t(item.labelKey)}
                  </Link>
                ) : (
                  <button
                    type="button"
                    aria-controls={panelId}
                    aria-expanded={expanded}
                    aria-current={isActive(item) || undefined}
                    onClick={() => setDesktopDropdown(expanded && !desktopDropdown.hovered
                      ? null
                      : { key: item.labelKey, hovered: false })}
                    style={{
                      padding: '8px 14px',
                      fontSize: 14,
                      fontWeight: isActive(item) ? 600 : 500,
                      color: isActive(item) ? BLUE : '#475569',
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      borderRadius: 6,
                      transition: 'color 0.15s, background 0.15s',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      fontFamily: 'inherit',
                    }}
                    onMouseEnter={(e) => {
                      if (!isActive(item)) (e.currentTarget as HTMLElement).style.color = DARK;
                      (e.currentTarget as HTMLElement).style.background = '#F1F5F9';
                    }}
                    onMouseLeave={(e) => {
                      (e.currentTarget as HTMLElement).style.color = isActive(item) ? BLUE : '#475569';
                      (e.currentTarget as HTMLElement).style.background = 'transparent';
                    }}
                  >
                    {t(item.labelKey)}
                    <ChevronDown size={14} />
                  </button>
                )}
                {item.dropdown && (
                  <DropdownMenu id={panelId} open={expanded} items={item.dropdown} pathname={pathname} onClose={() => setDesktopDropdown(null)} />
                )}
              </div>
            );
          })}
        </div>

        {/* Desktop CTAs */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }} className="public-nav-ctas">
          <LanguageSelector onLanguageChange={handleLanguageChange} variant="light" />
          <Link
            to={lp('/pilot')}
            onClick={() => analytics.track('landing_cta_clicked', { cta: 'pilot', placement: 'nav', language: analyticsLanguage })}
            style={{
              padding: '8px 18px',
              fontSize: 14,
              fontWeight: 600,
              color: DARK,
              border: `1.5px solid ${DARK}`,
              borderRadius: 8,
              textDecoration: 'none',
              transition: 'background 0.15s, color 0.15s',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLElement).style.background = DARK;
              (e.currentTarget as HTMLElement).style.color = '#fff';
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.background = 'transparent';
              (e.currentTarget as HTMLElement).style.color = DARK;
            }}
          >
            {t('btn.applyPilot')}
          </Link>
          <a
            href={appLoginUrl}
            onClick={() => analytics.track('landing_cta_clicked', { cta: 'sign_in', placement: 'nav', language: analyticsLanguage })}
            style={{
              padding: '8px 18px',
              fontSize: 14,
              fontWeight: 600,
              color: '#fff',
              background: DARK,
              border: `1.5px solid ${DARK}`,
              borderRadius: 8,
              textDecoration: 'none',
              transition: 'opacity 0.15s',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLElement).style.opacity = '0.85';
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.opacity = '1';
            }}
          >
            {t('btn.signIn')}
          </a>
        </div>

        {/* Mobile Hamburger */}
        <button
          className="public-nav-hamburger"
          onClick={() => setMobileOpen(!mobileOpen)}
          aria-expanded={mobileOpen}
          aria-label={mobileOpen ? t('nav.closeMenu') : t('nav.openMenu')}
          style={{
            display: 'none',
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: 8,
            color: DARK,
          }}
        >
          {mobileOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </div>

      {/* Mobile Menu */}
      {mobileOpen && (
        <div
          className="public-nav-mobile-menu"
          style={{
            background: '#fff',
            borderTop: '1px solid #E2E8F0',
            padding: '16px 24px',
          }}
        >
          {NAV_ITEMS.map((item) => (
            <div key={item.labelKey}>
              {item.to ? (
                <Link
                  to={item.to}
                  aria-current={isActive(item) ? 'page' : undefined}
                  onClick={() => setMobileOpen(false)}
                  style={{
                    display: 'block',
                    padding: '12px 0',
                    fontSize: 16,
                    fontWeight: isActive(item) ? 600 : 500,
                    color: isActive(item) ? BLUE : '#334155',
                    textDecoration: 'none',
                    borderBottom: '1px solid #F1F5F9',
                  }}
                >
                  {t(item.labelKey)}
                </Link>
              ) : (
                <div>
                  <button
                    onClick={() => setOpenDropdown(openDropdown === item.labelKey ? null : item.labelKey)}
                    aria-expanded={openDropdown === item.labelKey}
                    aria-current={isActive(item) || undefined}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                      padding: '12px 0',
                      fontSize: 16,
                      fontWeight: isActive(item) ? 600 : 500,
                      color: isActive(item) ? BLUE : '#334155',
                      background: 'none',
                      border: 'none',
                      borderBottom: '1px solid #F1F5F9',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {t(item.labelKey)}
                    <ChevronDown
                      size={16}
                      style={{
                        transform: openDropdown === item.labelKey ? 'rotate(180deg)' : 'rotate(0)',
                        transition: 'transform 0.2s',
                      }}
                    />
                  </button>
                  {openDropdown === item.labelKey && item.dropdown && (
                    <div style={{ paddingLeft: 16 }}>
                      {item.dropdown.map((sub) => (
                        <Link
                          key={sub.to}
                          to={sub.to}
                          aria-current={pathname === sub.to ? 'page' : undefined}
                          onClick={() => setMobileOpen(false)}
                          style={{
                            display: 'block',
                            padding: '10px 0',
                            fontSize: 15,
                            color: pathname === sub.to ? BLUE : '#64748B',
                            textDecoration: 'none',
                            fontWeight: pathname === sub.to ? 600 : 400,
                          }}
                        >
                          {sub.label}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}

          {/* Mobile CTAs */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 16, paddingTop: 16, borderTop: '1px solid #E2E8F0' }}>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <LanguageSelector onLanguageChange={handleLanguageChange} variant="light" />
            </div>
            <Link
              to={lp('/pilot')}
              onClick={() => {
                analytics.track('landing_cta_clicked', { cta: 'pilot', placement: 'nav', language: analyticsLanguage });
                setMobileOpen(false);
              }}
              style={{
                padding: '12px 0',
                fontSize: 16,
                fontWeight: 600,
                color: DARK,
                textAlign: 'center',
                border: `1.5px solid ${DARK}`,
                borderRadius: 8,
                textDecoration: 'none',
              }}
            >
              {t('btn.applyPilot')}
            </Link>
            <a
              href={appLoginUrl}
              onClick={() => {
                analytics.track('landing_cta_clicked', { cta: 'sign_in', placement: 'nav', language: analyticsLanguage });
                setMobileOpen(false);
              }}
              style={{
                padding: '12px 0',
                fontSize: 16,
                fontWeight: 600,
                color: '#fff',
                textAlign: 'center',
                background: DARK,
                border: `1.5px solid ${DARK}`,
                borderRadius: 8,
                textDecoration: 'none',
                display: 'block',
              }}
            >
              {t('btn.signIn')}
            </a>
          </div>
        </div>
      )}

      {/* Responsive styles injected via style tag */}
      <style>{`
        .public-nav [aria-current] { text-decoration: underline !important; text-underline-offset: 6px; }
        @media (min-width: 900px) {
          .public-nav-desktop { display: flex !important; }
          .public-nav-ctas { display: flex !important; }
          .public-nav-hamburger { display: none !important; }
          .public-nav-mobile-menu { display: none !important; }
        }
        @media (max-width: 899px) {
          .public-nav-desktop { display: none !important; }
          .public-nav-ctas { display: none !important; }
          .public-nav-hamburger { display: flex !important; }
        }
      `}</style>
    </nav>
  );
};
