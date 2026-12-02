import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { SubscriberLanguageCode } from '../types/scanner';
import {
  SUBSCRIBER_LANGUAGES,
  SUBSCRIBER_TRANSLATION_MAP,
  SubscriberTranslations,
  LanguageOption,
} from './subscriberTranslations';
import { authFetch, getStoredAuthToken } from '../utils/authClient';

const STORAGE_KEY = 'pb_subscriber_language';
const VALID_CODES = new Set<SubscriberLanguageCode>(['en', 'hi', 'mr', 'gu', 'ta']);

export function getStoredSubscriberLanguage(): SubscriberLanguageCode {
  try {
    const raw = String(localStorage.getItem(STORAGE_KEY) || '').trim().toLowerCase() as SubscriberLanguageCode;
    return VALID_CODES.has(raw) ? raw : 'en';
  } catch {
    return 'en';
  }
}

interface LanguageContextValue {
  language: SubscriberLanguageCode;
  setLanguage: (next: SubscriberLanguageCode) => Promise<void>;
  t: SubscriberTranslations;
  languages: LanguageOption[];
  isUpdatingLanguage: boolean;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: 'en',
  setLanguage: async () => {},
  t: SUBSCRIBER_TRANSLATION_MAP.en,
  languages: SUBSCRIBER_LANGUAGES,
  isUpdatingLanguage: false,
});

interface LanguageProviderProps {
  sessionLanguage?: SubscriberLanguageCode;
  onSessionLanguageSaved?: (lang: SubscriberLanguageCode) => void;
  children: React.ReactNode;
}

export const LanguageProvider: React.FC<LanguageProviderProps> = ({
  sessionLanguage,
  onSessionLanguageSaved,
  children,
}) => {
  const [language, setLanguageState] = useState<SubscriberLanguageCode>(() =>
    getStoredSubscriberLanguage()
  );
  const [isUpdatingLanguage, setIsUpdatingLanguage] = useState<boolean>(false);

  // Sync from server session if user logs in cleanly and has a persisted DB preference
  useEffect(() => {
    if (sessionLanguage && VALID_CODES.has(sessionLanguage)) {
      setLanguageState(sessionLanguage);
      try {
        localStorage.setItem(STORAGE_KEY, sessionLanguage);
      } catch {
        // Ignore storage errors
      }
    }
  }, [sessionLanguage]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
    }
  }, [language]);

  const setLanguage = useCallback(
    async (next: SubscriberLanguageCode) => {
      if (!VALID_CODES.has(next)) return;
      setLanguageState(next);
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }

      const token = getStoredAuthToken();
      if (!token) return;

      setIsUpdatingLanguage(true);
      try {
        const res = await authFetch('/api/subscriber/language', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ language: next }),
        });
        if (res.ok) {
          onSessionLanguageSaved?.(next);
        }
      } catch {
        // Local preference already applied immediately; server sync best-effort
      } finally {
        setIsUpdatingLanguage(false);
      }
    },
    [onSessionLanguageSaved]
  );

  const value: LanguageContextValue = {
    language,
    setLanguage,
    t: SUBSCRIBER_TRANSLATION_MAP[language] || SUBSCRIBER_TRANSLATION_MAP.en,
    languages: SUBSCRIBER_LANGUAGES,
    isUpdatingLanguage,
  };

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export function useSubscriberLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}
