import { BookOpen, CheckCircle2, Film, LogIn, ShieldCheck } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../i18n';

export function LoginGate() {
  const { signInWithGoogle, authError, loading } = useAuth();
  const { t, dir, lang } = useI18n();

  return (
    <div className="min-h-screen bg-[#F8F8F6] dark:bg-[#0F1715] text-[#14201B] dark:text-[#F1F5F3] flex items-center justify-center p-4 lg:p-8" dir={dir}>
      <div className="max-w-5xl w-full bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-6 p-8 lg:p-12 flex flex-col justify-between space-y-8">
          <div className="space-y-4">
            <p className="text-xs font-medium text-[#0D5C46] dark:text-[#34D399] tracking-wide">
              {lang === 'ar' ? t('appName') + ' · ' : ''}Hekayat Men Nour
            </p>
            <h1 className="text-3xl lg:text-4xl font-bold leading-tight text-[#14201B] dark:text-[#F1F5F3]" style={{ textWrap: 'balance' }}>
              {t('login_tagline')}
            </h1>
            <p className="text-sm lg:text-base text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">
              {t('login_intro')}
            </p>
          </div>

          <div className="space-y-3 border-t border-b border-[#E4E6E1] dark:border-[#243530] py-5 text-sm text-[#35443E] dark:text-[#CBD5D0]">
            <div className="flex items-center gap-3">
              <BookOpen className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] shrink-0" />
              <span>{t('login_f1')}</span>
            </div>
            <div className="flex items-center gap-3">
              <ShieldCheck className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] shrink-0" />
              <span>{t('login_f2')}</span>
            </div>
            <div className="flex items-center gap-3">
              <Film className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] shrink-0" />
              <span>{t('login_f3')}</span>
            </div>
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-4 h-4 text-[#0D5C46] dark:text-[#34D399] shrink-0" />
              <span>{t('login_f4')}</span>
            </div>
          </div>

          <div className="space-y-3">
            {authError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {authError}
              </div>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={signInWithGoogle}
              className="w-full flex items-center justify-center gap-3 px-6 py-3.5 rounded-xl bg-[#0D5C46] hover:bg-[#094736] text-white font-medium text-sm transition-colors disabled:opacity-60 cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>{loading ? t('login_checking') : t('login_google')}</span>
            </button>
          <a href="/privacy.html" className="block text-center text-xs text-[#5E6D66] underline">
            {t('privacy_link')}
          </a>
          <a href="/terms.html" className="block text-center text-xs text-[#5E6D66] underline">
            {t('terms_link')}
          </a>
          </div>
        </div>

        <div className="lg:col-span-6 relative min-h-[280px] lg:min-h-full bg-[#14201B]">
          <img
            src="/src/assets/images/hero_islamic_library_1795085903514.jpg"
            alt={t('login_alt')}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B1713]/90 via-[#0B1713]/35 to-transparent flex flex-col justify-end p-8 text-white">
            <p className="text-xs text-[#E5C88B] mb-1">{t('login_motto')}</p>
            <p dir="rtl" lang="ar" className="text-lg font-display leading-relaxed">
              «إنَّ هذا العلم دين، فانظروا عمن تأخذون دينكم»
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
