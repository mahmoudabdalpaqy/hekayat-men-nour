import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ar } from './ar';
import { en } from './en';

export type Lang = 'ar' | 'en';
export type MessageKey = keyof typeof ar;

const DICTS: Record<Lang, Record<MessageKey, string>> = { ar, en };
const STORAGE_KEY = 'hekayat.lang';

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'ar' || saved === 'en') return saved;
  } catch {
    // storage unavailable
  }
  // Arabic readers are the audience: Arabic unless the user picked English with the toggle.
  return 'ar';
}

interface I18nValue {
  lang: Lang;
  dir: 'rtl' | 'ltr';
  setLang: (l: Lang) => void;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const dir = lang === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch {
      // ignore
    }
  }, []);

  const value = useMemo<I18nValue>(
    () => ({ lang, dir, setLang, t: (key, vars) => {
        const raw = DICTS[lang][key] ?? DICTS.ar[key] ?? key;
        return vars ? raw.replace(/\{(\w+)\}/g, (_, n) => String(vars[n] ?? '')) : raw;
      },
    }),
    [lang, dir, setLang]
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}

/** For code outside React (error boundary). Reads the language the provider set on <html>. */
export function translate(key: MessageKey): string {
  const lang: Lang = typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en' : 'ar';
  return DICTS[lang][key] ?? DICTS.ar[key] ?? key;
}
