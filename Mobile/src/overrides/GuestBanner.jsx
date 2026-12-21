// Phone version of the guest notice: one compact, dismissible line.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { UserRound, X } from 'lucide-react';
import { useAuth } from '../../../Frontend/src/context/AuthContext';
import { useTranslation } from '../../../Frontend/src/context/LanguageContext';
import { ROUTES } from '../../../Frontend/src/config/routes';

const DISMISSED_KEY = 'talkready_guest_banner_dismissed';

export function GuestBanner() {
  const { isGuest } = useAuth();
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY) === 'true');
  useEffect(() => {
    if (isGuest) setDismissed(localStorage.getItem(DISMISSED_KEY) === 'true');
  }, [isGuest]);
  if (!isGuest || dismissed) return null;
  return (
    <aside role="status" className="omi-status-line omi-status-line--guest">
      <UserRound aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">Guest · saved on this phone</span>
      <Link to={ROUTES.REGISTER} className="omi-status-action">{t('guest.createAccount')}</Link>
      <button
        type="button"
        className="omi-status-close"
        aria-label={t('guest.dismiss')}
        onClick={() => {
          localStorage.setItem(DISMISSED_KEY, 'true');
          setDismissed(true);
        }}
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </aside>
  );
}
