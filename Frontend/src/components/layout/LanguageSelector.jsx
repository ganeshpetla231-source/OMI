import { useEffect } from 'react';
import { Language } from '../../config/constants';
import { useAuth } from '../../context/AuthContext';
import { useTranslation } from '../../context/LanguageContext';
import { useToast } from '../ui/Toast';
import { settingsApi } from '../../services/api/settingsApi';

const hydratedAccounts = new Set();

export function LanguageSelector() {
  const { isAuthenticated, user } = useAuth();
  const { t, language, setLanguage } = useTranslation();
  const toast = useToast();

  useEffect(() => {
    if (!isAuthenticated || !user?.id || hydratedAccounts.has(user.id)) return undefined;
    let active = true;
    hydratedAccounts.add(user.id);
    settingsApi.get().then((settings) => {
      if (!active || !Object.values(Language).includes(settings.language)) return;
      setLanguage(settings.language);
    }).catch((error) => {
      hydratedAccounts.delete(user.id);
      if (active) toast.error(error.message || 'Could not load your language preference.');
    });
    return () => {
      active = false;
      hydratedAccounts.delete(user.id);
    };
  }, [isAuthenticated, setLanguage, toast.error, user?.id]);

  const changeLanguage = async (event) => {
    const nextLanguage = event.target.value;
    setLanguage(nextLanguage);
    if (!isAuthenticated) return;
    try {
      await settingsApi.update({ language: nextLanguage });
    } catch (error) {
      toast.error(error.message || 'Could not save your language preference.');
    }
  };

  return (
    <div>
      <label className="sr-only" htmlFor="application-language">
        {t('settings.language')}
      </label>
      <select
        id="application-language"
        aria-label={t('settings.language')}
        className="min-h-10 rounded-lg border border-slate-300 bg-white/80 px-2 text-sm font-medium text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        value={language}
        onChange={(event) => { void changeLanguage(event); }}
      >
        <option value={Language.ENGLISH}>English</option>
        <option value={Language.TELUGU}>తెలుగు</option>
        <option value={Language.HINDI}>हिन्दी</option>
      </select>
    </div>
  );
}
