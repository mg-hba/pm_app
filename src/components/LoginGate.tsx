import { useState, type FormEvent } from 'react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { api, setAuthToken } from '../api/client';
import { auth } from '../lib/firebase';
import type { PersonnelMember } from '../types/pm';

interface LoginGateProps {
  hasAccounts: boolean;
  darkMode: boolean;
  onToggleTheme: () => void;
  onAuthenticated: (user: PersonnelMember) => void;
  onBackToMain?: () => void;
}

export function LoginGate({
  hasAccounts,
  darkMode,
  onToggleTheme,
  onAuthenticated,
  onBackToMain,
}: LoginGateProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'change_password'>('login');
  const [recoveryMethod, setRecoveryMethod] = useState<'current' | 'recovery_code'>('current');

  // Login / First-run state
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);

  // Change / Recovery state
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // First-run Developer & Minimal Quick Registration state
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [personnelCode, setPersonnelCode] = useState(hasAccounts ? '' : 'DEV-001');
  const [phone, setPhone] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  const checkPasswordComplexity = (pwd: string): string | null => {
    if (pwd.length < 6) {
      return 'رمز عبور باید حداقل ۶ کاراکتر باشد.';
    }
    if (!/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) {
      return 'رمز عبور باید شامل حداقل یک حرف انگلیسی و یک عدد باشد.';
    }
    return null;
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setSuccessNotice(null);
    setSubmitting(true);
    try {
      const provider = new GoogleAuthProvider();
      const cred = await signInWithPopup(auth, provider);
      const idToken = await cred.user.getIdToken();
      const res = await api.loginWithFirebase(idToken, rememberMe);
      if (res.token && res.user) {
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else {
        setSuccessNotice(
          res.message || 'حساب گوگل ثبت شد و در انتظار تایید مدیر یا سرپرست سازمانی است.',
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ورود با حساب گوگل انجام نشد.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessNotice(null);
    setSubmitting(true);
    try {
      if (!hasAccounts) {
        const complexityErr = checkPasswordComplexity(password);
        if (complexityErr) {
          setError(complexityErr);
          return;
        }
        const cleanCode = personnelCode.trim();
        const res = await api.bootstrapAdmin({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          personnel_code: cleanCode,
          username: cleanCode,
          password,
          remember_me: rememberMe,
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else if (mode === 'login') {
        const res = await api.login(loginIdentifier.trim(), password, rememberMe);
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else if (mode === 'register') {
        const complexityErr = checkPasswordComplexity(password);
        if (complexityErr) {
          setError(complexityErr);
          return;
        }
        const res = await api.register({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          personnel_code: personnelCode.trim(),
          password,
          phone: phone.trim(),
        });
        setSuccessNotice(res.message);
        setFirstName('');
        setLastName('');
        setPersonnelCode('');
        setPassword('');
        setPhone('');
      } else {
        if (newPassword !== confirmNewPassword) {
          setError('تکرار رمز عبور جدید با رمز جدید مطابقت ندارد.');
          return;
        }
        const complexityErr = checkPasswordComplexity(newPassword);
        if (complexityErr) {
          setError(complexityErr);
          return;
        }
        const res = await api.changePassword({
          mode: recoveryMethod,
          identifier: resetIdentifier.trim(),
          current_password: recoveryMethod === 'current' ? currentPassword : undefined,
          recovery_code: recoveryMethod === 'recovery_code' ? recoveryCode.trim() : undefined,
          new_password: newPassword,
        });
        setSuccessNotice(res.message || 'رمز عبور با موفقیت تغییر کرد. اکنون می‌توانید وارد شوید.');
        setLoginIdentifier(resetIdentifier.trim());
        setCurrentPassword('');
        setRecoveryCode('');
        setNewPassword('');
        setConfirmNewPassword('');
        setMode('login');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ورود یا ثبت‌نام سامانه');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl text-slate-900 dark:text-slate-100 my-auto"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {!hasAccounts
                ? 'اولین ورود — حساب توسعه‌دهنده'
                : mode === 'login'
                  ? 'ورود پرسنل به سامانه'
                  : mode === 'register'
                    ? 'ثبت‌نام سریع کاربر جدید'
                    : 'تغییر یا بازیابی رمز عبور'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {!hasAccounts
                ? 'اولین حساب به صورت نامرئی با عنوان «توسعه‌دهنده» ساخته می‌شود.'
                : mode === 'login'
                  ? 'با شماره پرسنلی یا نام کاربری و رمز عبور خود وارد شوید.'
                  : mode === 'register'
                    ? 'نام، نام خانوادگی، شماره پرسنلی و رمز عبور را وارد کنید. تعیین سمت و شیفت توسط مدیر انجام می‌شود.'
                    : 'با رمز فعلی یا کد بازیابی یک‌بارمصرف صادرشده توسط مدیر/توسعه‌دهنده رمز خود را تغییر دهید.'}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 cursor-pointer"
            >
              {darkMode ? 'روشن' : 'تیره'}
            </button>
            {onBackToMain && (
              <button
                type="button"
                onClick={onBackToMain}
                title="بازگشت به صفحه اصلی"
                className="w-7 h-7 flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
        </div>

        {hasAccounts && (
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                mode === 'login'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              ورود (لاگین)
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
                setSuccessNotice(null);
              }}
              className={`py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                mode === 'register'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              ثبت‌نام سریع
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('change_password');
                setResetIdentifier((prev) => prev || loginIdentifier);
                setError(null);
                setSuccessNotice(null);
              }}
              className={`py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                mode === 'change_password'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              تغییر / بازیابی رمز
            </button>
          </div>
        )}

        {/* FIRST-RUN DEVELOPER SETUP */}
        {!hasAccounts && (
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="block space-y-1">
              <span>نام *</span>
              <input
                type="text"
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="نام"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="block space-y-1">
              <span>نام خانوادگی *</span>
              <input
                type="text"
                required
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="نام خانوادگی"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="block space-y-1 col-span-2">
              <span>شماره پرسنلی / شناسه ورود *</span>
              <input
                type="text"
                required
                value={personnelCode}
                onChange={(e) => setPersonnelCode(e.target.value)}
                placeholder="DEV-001"
                autoComplete="username"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
            </label>
          </div>
        )}

        {/* LOGIN FORM */}
        {hasAccounts && mode === 'login' && (
          <div className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span>شماره پرسنلی (نام کاربری) *</span>
              <input
                type="text"
                required
                value={loginIdentifier}
                onChange={(e) => setLoginIdentifier(e.target.value)}
                placeholder="مثلاً: PRS-101"
                autoComplete="username"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
            </label>
          </div>
        )}

        {/* MINIMAL QUICK REGISTRATION */}
        {hasAccounts && mode === 'register' && (
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <label className="block space-y-1">
              <span>نام *</span>
              <input
                type="text"
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="block space-y-1">
              <span>نام خانوادگی *</span>
              <input
                type="text"
                required
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="block space-y-1">
              <span>شماره پرسنلی *</span>
              <input
                type="text"
                required
                value={personnelCode}
                onChange={(e) => setPersonnelCode(e.target.value)}
                placeholder="PRS-205"
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
            </label>
            <label className="block space-y-1">
              <span>تلفن (اختیاری)</span>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
            </label>
          </div>
        )}

        {/* PASSWORD FIELD FOR LOGIN / REGISTER / BOOTSTRAP */}
        {(!hasAccounts || mode !== 'change_password') && (
          <div className="space-y-2.5 text-xs">
            <label className="block space-y-1">
              <span>
                رمز عبور *{' '}
                {(!hasAccounts || mode === 'register') && '(حداقل ۶ کاراکتر شامل حرف انگلیسی و عدد)'}
              </span>
              <input
                type="password"
                required
                minLength={!hasAccounts || mode === 'register' ? 6 : 4}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete={!hasAccounts || mode === 'register' ? 'new-password' : 'current-password'}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
            </label>

            {(!hasAccounts || mode === 'login') && (
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                <span>مرا به خاطر بسپار (نشست ماندگار تا ۳۰ روز)</span>
              </label>
            )}
          </div>
        )}

        {/* 3-WAY PASSWORD CHANGE / RECOVERY TAB */}
        {hasAccounts && mode === 'change_password' && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setRecoveryMethod('current')}
                className={`py-2 px-2.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                  recoveryMethod === 'current'
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                تایید با رمز عبور فعلی
              </button>
              <button
                type="button"
                onClick={() => setRecoveryMethod('recovery_code')}
                className={`py-2 px-2.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                  recoveryMethod === 'recovery_code'
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                کد بازیابی مدیر (۲۴ ساعته)
              </button>
            </div>

            <label className="block space-y-1">
              <span>شماره پرسنلی یا نام کاربری *</span>
              <input
                type="text"
                required
                value={resetIdentifier}
                onChange={(e) => setResetIdentifier(e.target.value)}
                placeholder="PRS-101"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
            </label>

            {recoveryMethod === 'current' ? (
              <label className="block space-y-1">
                <span>رمز عبور فعلی *</span>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
            ) : (
              <label className="block space-y-1">
                <span>کد بازیابی یک‌بارمصرف (صادرشده توسط مدیر یا توسعه‌دهنده) *</span>
                <input
                  type="text"
                  required
                  value={recoveryCode}
                  onChange={(e) => setRecoveryCode(e.target.value)}
                  placeholder="مثلاً: A9F3-7B2C"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular uppercase"
                />
              </label>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span>رمز عبور جدید *</span>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="حداقل ۶ کاراکتر"
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>تکرار رمز جدید *</span>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              الزام امنیتی: رمز جدید باید حداقل ۶ کاراکتر شامل حرف انگلیسی و عدد باشد. در صورت نداشتن رمز فعلی، از مدیر یا توسعه‌دهنده کد بازیابی دریافت کنید یا ریست مستقیم را درخواست دهید.
            </div>
          </div>
        )}

        {error && <div className="text-xs text-red-700 dark:text-red-400 font-medium">{error}</div>}
        {successNotice && (
          <div className="rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 text-xs text-emerald-800 dark:text-emerald-300">
            {successNotice}
          </div>
        )}

        <div className="space-y-2 pt-1">
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              {submitting
                ? 'در حال بررسی...'
                : !hasAccounts
                  ? 'ثبت حساب توسعه‌دهنده و ورود'
                  : mode === 'login'
                    ? 'ورود به سامانه'
                    : mode === 'register'
                      ? 'ثبت‌نام سریع'
                      : 'تغییر رمز عبور'}
            </button>
            {onBackToMain && (
              <button
                type="button"
                onClick={onBackToMain}
                className="py-2.5 px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                بازگشت
              </button>
            )}
          </div>

          {hasAccounts && mode === 'login' && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleGoogleSignIn()}
              className="w-full py-2 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              ورود با حساب گوگل (Google / Firebase)
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
