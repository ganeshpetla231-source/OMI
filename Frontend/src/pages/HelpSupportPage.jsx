import { Link } from 'react-router-dom';
import { BookOpen, Mic, MessageCircleQuestion, NotebookPen, WifiOff } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { useTranslation } from '../context/LanguageContext';
import { ROUTES } from '../config/routes';

const helpItems = [
  { key: 'interview', icon: Mic, route: ROUTES.INTERVIEW_SETUP },
  { key: 'practice', icon: MessageCircleQuestion, route: ROUTES.PRACTICE },
  { key: 'questions', icon: BookOpen, route: ROUTES.QUESTION_BANK },
  { key: 'offline', icon: WifiOff, route: ROUTES.SETTINGS },
  { key: 'notes', icon: NotebookPen, route: ROUTES.NOTES },
];

export default function HelpSupportPage() {
  const { t } = useTranslation();

  return (
    <main className="mx-auto max-w-5xl">
      <header className="mb-6">
        <p className="text-sm font-semibold text-primary">{t('help.eyebrow')}</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">{t('help.title')}</h1>
        <p className="mt-2 max-w-2xl text-muted dark:text-muted-dark">{t('help.description')}</p>
      </header>

      <section aria-labelledby="help-faq-title" className="space-y-3">
        <h2 id="help-faq-title" className="text-xl font-semibold">{t('help.faqTitle')}</h2>
        {helpItems.map(({ key, icon: Icon, route }) => (
          <details key={key} className="neu-raised group rounded-2xl border p-4 sm:p-5">
            <summary className="flex cursor-pointer list-none items-center gap-3 font-semibold marker:hidden">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary-light text-primary dark:bg-indigo-950 dark:text-indigo-200">
                <Icon aria-hidden="true" className="h-5 w-5" />
              </span>
              <span className="flex-1">{t(`help.${key}Question`)}</span>
              <span aria-hidden="true" className="text-primary transition-transform group-open:rotate-45">+</span>
            </summary>
            <p className="ml-[3.25rem] mt-3 text-sm leading-6 text-muted dark:text-muted-dark">
              {t(`help.${key}Answer`)}
              <Link to={route} className="ml-1 font-semibold text-primary underline underline-offset-2">
                {t(`help.${key}Link`)}
              </Link>
            </p>
          </details>
        ))}
      </section>

      <Card className="mt-6 border-primary/20">
        <h2 className="text-lg font-semibold">{t('help.supportTitle')}</h2>
        <p className="mt-2 text-sm leading-6 text-muted dark:text-muted-dark">{t('help.supportDescription')}</p>
      </Card>
    </main>
  );
}
