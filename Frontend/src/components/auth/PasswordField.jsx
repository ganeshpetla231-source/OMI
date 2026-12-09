import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useTranslation } from '../../context/LanguageContext';
import { getPasswordStrength } from '../../utils/authValidation';
import { Input } from '../ui/Input';

export function PasswordField({ label, value, onChange, onBlur, error, id, autoComplete, showStrength = false }) {
  const [visible, setVisible] = useState(false);
  const { t } = useTranslation();
  const strength = getPasswordStrength(value);
  const Icon = visible ? EyeOff : Eye;

  return (
    <div>
      <Input
        id={id}
        label={label}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={onChange}
        onBlur={onBlur}
        error={error}
        autoComplete={autoComplete}
        trailing={(
          <button
            type="button"
            aria-label={visible ? t('auth.hidePassword') : t('auth.showPassword')}
            aria-pressed={visible}
            className="password-toggle inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
            onClick={() => setVisible((current) => !current)}
          >
            <Icon aria-hidden="true" className="h-5 w-5" />
          </button>
        )}
      />
      {showStrength && (
        <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
          <span className="text-muted dark:text-muted-dark">{t('auth.passwordHint')}</span>
          <span className={strength.endsWith('weak') ? 'text-warning' : strength.endsWith('strong') ? 'text-success' : 'text-primary'}>
            {t('auth.passwordStrength.label')}: {t(strength)}
          </span>
        </div>
      )}
    </div>
  );
}
