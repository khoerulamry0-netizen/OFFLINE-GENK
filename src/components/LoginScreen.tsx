import type { Language } from '../i18n/LanguageContext';
import type { TranslationKey } from '../i18n/locales/id';
import type { UiTheme } from '../utils/uiTheme';
import { isSupabaseConfigured } from '../supabase';
import { Lock, User, LogIn, ShieldAlert, Globe } from 'lucide-react';

/** Extracted from App.tsx: rendering only; state and handlers stay in the parent. */
export interface LoginScreenProps {
  emailInput: string;
  handleLogin: (event: React.FormEvent) => Promise<void>;
  language: Language;
  loginError: string;
  passwordInput: string;
  setEmailInput: React.Dispatch<React.SetStateAction<string>>;
  setLanguage: (lang: Language) => void;
  setLoginError: React.Dispatch<React.SetStateAction<string>>;
  setPasswordInput: React.Dispatch<React.SetStateAction<string>>;
  setShowPassword: React.Dispatch<React.SetStateAction<boolean>>;
  showPassword: boolean;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  theme: UiTheme;
}

export default function LoginScreen({
  emailInput,
  handleLogin,
  language,
  loginError,
  passwordInput,
  setEmailInput,
  setLanguage,
  setLoginError,
  setPasswordInput,
  setShowPassword,
  showPassword,
  t,
  theme,
}: LoginScreenProps) {
  return (
    <div className={`theme-${theme} min-h-screen bg-[#0A0C10] text-slate-100 flex flex-col justify-center items-center p-4 relative overflow-y-auto font-sans`}>
            {/* Animated ambient background glows */}
            <div className="absolute top-1/4 left-1/4 -translate-x-1/2 -translate-y-1/2 w-80 h-80 rounded-full bg-emerald-500/5 blur-3xl pointer-events-none"></div>
            <div className="absolute bottom-1/4 right-1/4 translate-x-1/2 translate-y-1/2 w-96 h-96 rounded-full bg-teal-500/5 blur-3xl pointer-events-none"></div>
    
            {/* Floating Language Switcher in Top-Right Corner */}
            <div className="absolute top-4 right-4 sm:top-6 sm:right-6 z-30 flex items-center gap-2 bg-[#11141B]/90 backdrop-blur-md px-3 py-1.5 rounded-2xl border border-slate-800 shadow-xl">
              <Globe className="w-4 h-4 text-emerald-400 shrink-0" />
              <div className="flex items-center rounded-xl bg-slate-950 p-0.5 border border-slate-800">
                <button
                  type="button"
                  onClick={() => setLanguage('id')}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    language === 'id'
                      ? 'bg-emerald-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Bahasa Indonesia"
                >
                  🇮🇩 ID
                </button>
                <button
                  type="button"
                  onClick={() => setLanguage('en')}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    language === 'en'
                      ? 'bg-emerald-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="English"
                >
                  🇬🇧 EN
                </button>
              </div>
            </div>
    
            <div className="max-w-4xl w-full grid grid-cols-1 md:grid-cols-12 gap-8 items-center relative z-10">
              {/* Brand Presentation Section */}
              <div className="md:col-span-5 space-y-6 text-center md:text-left">
                <div className="inline-flex p-1">
                  <img src="/wms-logo.png" alt="Logo OFFLINE DIVISION WMS" className="w-40 h-40 sm:w-44 sm:h-44 object-contain drop-shadow-xl" />
                </div>
                <div>
                  <h1 className="text-3xl font-black text-white tracking-wider leading-tight uppercase font-sans">
                    OFFLINE DIVISION WMS
                    <span className="text-emerald-400 block text-lg font-bold tracking-widest mt-1">{t('login.brandTag')}</span>
                  </h1>
                  <p className="text-slate-400 text-xs mt-3 leading-relaxed">
                    {t('login.brandDesc')}
                  </p>
                </div>
                
                <div className="hidden md:block p-4 rounded-2xl bg-slate-900/60 border border-slate-800/70 space-y-3.5 text-xs">
                  <div className="flex items-center gap-2.5 text-slate-300">
                    <div className="w-2 h-2 rounded-full bg-emerald-400"></div>
                    <span>{t('login.featureFefo')}</span>
                  </div>
                  <div className="flex items-center gap-2.5 text-slate-300">
                    <div className="w-2 h-2 rounded-full bg-emerald-400"></div>
                    <span>{t('login.featureInboundOutbound')}</span>
                  </div>
                  <div className="flex items-center gap-2.5 text-slate-300">
                    <div className="w-2 h-2 rounded-full bg-emerald-400"></div>
                    <span>{t('login.featurePackSizes')}</span>
                  </div>
                </div>
              </div>
    
              {/* Login Card */}
              <div className="md:col-span-7 bg-[#11141B] border border-slate-800/80 rounded-3xl shadow-2xl p-6 sm:p-8 relative overflow-hidden">
                <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-emerald-500 via-teal-500 to-amber-500"></div>
                
                <div className="flex items-start justify-between gap-4 mb-6">
                  <div>
                    <h2 className="text-lg font-bold text-white">{t('login.title')}</h2>
                    <p className="text-slate-400 text-xs mt-1">{t('login.subtitle')}</p>
                  </div>
                  <div className="flex items-center rounded-xl bg-[#161B25] p-1 border border-slate-800 shrink-0">
                    <button
                      type="button"
                      onClick={() => setLanguage('id')}
                      className={`px-2.5 py-1 text-[11px] font-extrabold rounded-lg transition-all cursor-pointer ${
                        language === 'id'
                          ? 'bg-emerald-500 text-slate-950 shadow-sm'
                          : 'text-slate-400 hover:text-white'
                      }`}
                      title="Bahasa Indonesia"
                    >
                      🇮🇩 ID
                    </button>
                    <button
                      type="button"
                      onClick={() => setLanguage('en')}
                      className={`px-2.5 py-1 text-[11px] font-extrabold rounded-lg transition-all cursor-pointer ${
                        language === 'en'
                          ? 'bg-emerald-500 text-slate-950 shadow-sm'
                          : 'text-slate-400 hover:text-white'
                      }`}
                      title="English"
                    >
                      🇬🇧 EN
                    </button>
                  </div>
                </div>
    
                {!isSupabaseConfigured && (
                  <p className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    Supabase belum dikonfigurasi. Salin .env.example ke .env, lalu isi URL proyek dan anon key dari dashboard Supabase.
                  </p>
                )}
    
                <form onSubmit={handleLogin} className="space-y-4">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider font-extrabold text-slate-450 mb-1.5">{t('login.usernameLabel')}</label>
                    <div className="relative">
                      <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-slate-500">
                        <User className="w-4 h-4" />
                      </span>
                      <input
                        type="text" autoComplete="username"
                        required
                        placeholder={t('login.usernamePlaceholder')}
                        value={emailInput}
                        onChange={(e) => {
                          setEmailInput(e.target.value);
                          if (loginError) setLoginError('');
                        }}
                        className="w-full bg-[#161B25] border border-slate-800 focus:border-emerald-500 text-slate-200 text-sm rounded-xl pl-10 pr-4 py-3 outline-none transition-colors"
                      />
                    </div>
                  </div>
    
                  <div>
                    <div className="flex justify-between items-center mb-1.5">
                      <label className="block text-[10px] uppercase tracking-wider font-extrabold text-slate-450">{t('login.passwordLabel')}</label>
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="text-[10px] text-emerald-400 hover:text-emerald-300 font-bold"
                      >
                        {showPassword ? t('login.hidePassword') : t('login.showPassword')}
                      </button>
                    </div>
                    <div className="relative">
                      <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-slate-500">
                        <Lock className="w-4 h-4" />
                      </span>
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        placeholder={t('login.passwordPlaceholder')}
                        value={passwordInput}
                        onChange={(e) => {
                          setPasswordInput(e.target.value);
                          if (loginError) setLoginError('');
                        }}
                        className="w-full bg-[#161B25] border border-slate-800 focus:border-emerald-500 text-slate-200 text-sm rounded-xl pl-10 pr-4 py-3 outline-none transition-colors"
                      />
                    </div>
                  </div>
    
                  {loginError && (
                    <div className="flex items-start gap-2.5 bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs px-3.5 py-3 rounded-xl">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{loginError}</span>
                    </div>
                  )}
    
                  {/* Remember Me Option (Session Security) */}
                  <button
                    type="submit"
                    className="w-full py-3 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs rounded-xl flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-500/10 cursor-pointer uppercase tracking-wider"
                  >
                    <LogIn className="w-4 h-4" />
                    {t('login.submitBtn')}
                  </button>
                </form>
    
                <div className="mt-6 pt-4 border-t border-slate-800/80 text-center text-[11px] text-slate-400">
                  <p>© 2026 OFFLINE DIVISION WMS · Copyright by <strong className="text-emerald-400 font-bold">KHOERUL AMRI</strong>. All rights reserved.</p>
                </div>
              </div>
            </div>
    
            {/* Footer login */}
            <footer className="mt-8 text-center text-xs text-slate-500 z-10">
              <p>© 2026 OFFLINE DIVISION WMS — Copyright by KHOERUL AMRI. All rights reserved.</p>
            </footer>
          </div>
  );
}
