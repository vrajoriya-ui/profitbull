import React from 'react';
import { Languages } from 'lucide-react';
import { SubscriberLanguageCode } from '../types/scanner';
import { useSubscriberLanguage } from '../i18n/LanguageContext';

interface LanguageSelectorProps {
  variant?: 'compact' | 'card';
  tone?: 'dark' | 'light';
}

export const LanguageSelector: React.FC<LanguageSelectorProps> = ({
  variant = 'compact',
  tone = 'dark',
}) => {
  const { language, setLanguage, languages, t, isUpdatingLanguage } = useSubscriberLanguage();

  if (variant === 'card') {
    return (
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-slate-300">
              {t.settingsModal.displayLanguageTitle}
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {t.settingsModal.displayLanguageSubtitle}
            </p>
          </div>
          {isUpdatingLanguage && (
            <span className="text-[11px] font-mono text-emerald-400">Syncing...</span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {languages.map((opt) => {
            const isActive = opt.code === language;
            return (
              <button
                key={opt.code}
                type="button"
                onClick={() => setLanguage(opt.code)}
                aria-pressed={isActive}
                className={`min-h-[44px] px-3 py-2 rounded-xl border text-left cursor-pointer transition-colors duration-150 ${
                  isActive
                    ? 'bg-emerald-500/15 border-emerald-500 text-white'
                    : 'bg-[#080f1f] border-slate-800 hover:border-slate-700 text-slate-300 hover:text-white'
                }`}
              >
                <div className="text-xs font-semibold truncate">{opt.nativeName}</div>
                <div className="text-[11px] text-slate-400 truncate">{opt.englishName}</div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const isLight = tone === 'light';

  return (
    <div
      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 min-h-[38px] shrink-0 transition-colors border ${
        isLight
          ? 'bg-white border-slate-200 hover:border-slate-300 shadow-xs'
          : 'bg-[#0c1426] border-slate-800 hover:border-slate-700'
      }`}
    >
      <Languages
        size={14}
        className={`${isLight ? 'text-[#0B1E3B]' : 'text-emerald-400'} shrink-0`}
        aria-hidden="true"
      />
      <label htmlFor="subscriber-lang-select" className="sr-only">
        {t.common.changeLanguage}
      </label>
      <select
        id="subscriber-lang-select"
        aria-label={t.common.changeLanguage}
        value={language}
        onChange={(e) => setLanguage(e.target.value as SubscriberLanguageCode)}
        className={`bg-transparent text-xs font-medium focus:outline-none cursor-pointer pr-1 py-1 ${
          isLight ? 'text-slate-700' : 'text-slate-200'
        }`}
      >
        {languages.map((opt) => (
          <option
            key={opt.code}
            value={opt.code}
            className={isLight ? 'bg-white text-slate-800' : 'bg-[#0c1426] text-slate-100'}
          >
            {opt.nativeName} ({opt.englishName})
          </option>
        ))}
      </select>
    </div>
  );
};
