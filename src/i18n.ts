import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import commonEn from './locales/en/common.json';
import commonZh from './locales/zh/common.json';

export const SUPPORTED_LANGS = ['en', 'zh'] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];

export function isSupportedLang(lang: string): lang is SupportedLang {
  return (SUPPORTED_LANGS as readonly string[]).includes(lang);
}

function applyDocumentLanguage(lng?: string) {
  if (typeof document === 'undefined') return;

  const normalized = lng?.split('-')[0];
  const lang = normalized && isSupportedLang(normalized) ? normalized : 'en';
  document.documentElement.lang = lang;

  try {
    localStorage.setItem('verdaxis-lang', lang);
  } catch {
    // Ignore storage failures in restricted browser contexts.
  }
}

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { common: commonEn },
      zh: { common: commonZh },
    },
    fallbackLng: 'en',
    supportedLngs: SUPPORTED_LANGS,
    nonExplicitSupportedLngs: true,
    defaultNS: 'common',
    ns: ['common'],
    interpolation: { escapeValue: false },
    detection: {
      order: ['querystring', 'localStorage', 'navigator'],
      lookupQuerystring: 'lang',
      lookupLocalStorage: 'verdaxis-lang',
      caches: ['localStorage'],
    },
  })
  .then(() => applyDocumentLanguage(i18n.language));

i18n.on('languageChanged', applyDocumentLanguage);

const lazyNamespaces: Record<string, Record<string, () => Promise<any>>> = {
  en: {
    agent: () => import('./locales/en/agent.json'),
    desk: () => import('./locales/en/desk.json'),
    public: () => import('./locales/en/public.json'),
    auth: () => import('./locales/en/auth.json'),
    trading: () => import('./locales/en/trading.json'),
    rfq: () => import('./locales/en/rfq.json'),
    compliance: () => import('./locales/en/compliance.json'),
    dashboard: () => import('./locales/en/dashboard.json'),
    fleet: () => import('./locales/en/fleet.json'),
    education: () => import('./locales/en/education.json'),
    admin: () => import('./locales/en/admin.json'),
    settings: () => import('./locales/en/settings.json'),
    tutorial: () => import('./locales/en/tutorial.json'),
  },
  zh: {
    agent: () => import('./locales/zh/agent.json'),
    desk: () => import('./locales/zh/desk.json'),
    public: () => import('./locales/zh/public.json'),
    auth: () => import('./locales/zh/auth.json'),
    trading: () => import('./locales/zh/trading.json'),
    rfq: () => import('./locales/zh/rfq.json'),
    compliance: () => import('./locales/zh/compliance.json'),
    dashboard: () => import('./locales/zh/dashboard.json'),
    fleet: () => import('./locales/zh/fleet.json'),
    education: () => import('./locales/zh/education.json'),
    admin: () => import('./locales/zh/admin.json'),
    settings: () => import('./locales/zh/settings.json'),
    tutorial: () => import('./locales/zh/tutorial.json'),
  },
};

async function loadLanguageNamespace(ns: string, lang: SupportedLang): Promise<void> {
  const loader = lazyNamespaces[lang]?.[ns];
  if (!loader || i18n.hasResourceBundle(lang, ns)) return;

  try {
    const mod = await loader();
    i18n.addResourceBundle(lang, ns, mod.default || mod, true, true);
  } catch {
    console.error(`[i18n] Failed to load ${lang}/${ns} translations.`);
  }
}

export async function loadNamespace(ns: string): Promise<void> {
  // The languages are independent resources, so start both loaders together.
  // Awaiting them one after the other cost an extra serial round trip on every
  // public page boot. Each helper catches its own failure, so a failed language
  // cannot stop the other.
  await Promise.all(SUPPORTED_LANGS.map((lang) => loadLanguageNamespace(ns, lang)));
}

export default i18n;
