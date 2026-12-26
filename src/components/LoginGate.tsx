import { useEffect, useState, type FormEvent } from 'react';
import { api, setAuthToken } from '../api/client';
import type { PersonnelMember, RegistrationOptionsResponse } from '../types/pm';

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
  const [mode, setMode] = useState<'login' | 'register'>('login');

  // Login / First-run state
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);

  // First-run Developer & Self-registration shared state
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [personnelCode, setPersonnelCode] = useState(hasAccounts ? '' : 'DEV-001');
  const [phone, setPhone] = useState('');
  const [regRoleId, setRegRoleId] = useState<string>('');
  const [regShiftCodeId, setRegShiftCodeId] = useState<string>('');
  const [regOrgUnitId, setRegOrgUnitId] = useState<string>('');
  const [regDiscipline, setRegDiscipline] = useState<string>('همه');
  const [regDuties, setRegDuties] = useState('');
  const [requestedModules, setRequestedModules] = useState<string[]>(['assets_tree', 'work_orders', 'em_logs', 'work_reports']);
  const [regOptions, setRegOptions] = useState<RegistrationOptionsResponse | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  useEffect(() => {
    if (hasAccounts && mode === 'register' && !regOptions) {
      void api
        .getRegistrationOptions()
        .then((opts) => {
          setRegOptions(opts);
          if (opts.roles.length > 0) {
            const techRole = opts.roles.find((r) => r.hierarchy_rank >= 5) || opts.roles[0];
            setRegRoleId(String(techRole.id));
          }
          if (opts.shift_codes && opts.shift_codes.length > 0) {
            setRegShiftCodeId(String(opts.shift_codes[0].id));
          }
          if (opts.org_units.length > 0) {
            setRegOrgUnitId(String(opts.org_units[0].id));
          }
        })
        .catch(() => {
          // Non-blocking if options fail to load
        });
    }
  }, [hasAccounts, mode, regOptions]);

  const toggleRequestedModule = (key: string) => {
    setRequestedModules((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessNotice(null);
    setSubmitting(true);
    try {
      if (!hasAccounts) {
        const cleanCode = personnelCode.trim();
        const res = await api.bootstrapAdmin({
          first_name: firstName,
          last_name: lastName,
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
      } else {
        const res = await api.register({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          personnel_code: personnelCode.trim(),
          password,
          phone: phone.trim(),
          role_id: regRoleId ? Number(regRoleId) : null,
          shift_code_id: regShiftCodeId ? Number(regShiftCodeId) : null,
          org_unit_id: regOrgUnitId ? Number(regOrgUnitId) : null,
          discipline_scope: regDiscipline,
          responsibilities: regDuties.trim(),
          requested_modules: requestedModules,
        });
        setSuccessNotice(res.message);
        setFirstName('');
        setLastName('');
        setPersonnelCode('');
        setPassword('');
        setPhone('');
        setRegDuties('');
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
        className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl text-slate-900 dark:text-slate-100 my-auto"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {!hasAccounts
                ? 'اولین ورود — حساب توسعه‌دهنده'
                : mode === 'login'
                  ? 'ورود پرسنل به سامانه (لاگین)'
                  : 'ثبت‌نام کاربر جدید'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {!hasAccounts
                ? 'اولین حساب با عنوان انحصاری «توسعه‌دهنده» ایجاد می‌شود و تنها حسابی است که به فرم مدیریت پایگاه‌داده دسترسی خواهد داشت.'
                : mode === 'login'
                  ? 'شماره پرسنلی (نام کاربری) و رمز عبور خود را وارد کنید. نشست ورود پس از رفرش صفحه پایدار می‌ماند.'
                  : 'اطلاعات خود را ثبت کنید. پس از تایید توسعه‌دهنده یا مدیران رده ۱ و ۲ سازمان، حساب شما فعال می‌شود.'}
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

        {/* Switch between Login and Register when system already has accounts */}
        {hasAccounts && (
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
                setSuccessNotice(null);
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
              ثبت‌نام کاربر جدید
            </button>
          </div>
        )}

        {/* FIRST-RUN DEVELOPER SETUP */}
        {!hasAccounts && (
          <>
            <div className="rounded-lg border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 px-3 py-2 text-xs flex items-center justify-between">
              <span className="text-slate-600 dark:text-slate-300">عنوان حساب اولیه و انحصاری:</span>
              <span className="font-bold text-blue-800 dark:text-blue-300">توسعه‌دهنده (دسترسی کامل و کنسول دیتابیس)</span>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span>نام *</span>
                <input
                  type="text"
                  required
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  placeholder="مثلاً: علی"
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
                  placeholder="مثلاً: رضایی"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <label className="block space-y-1 col-span-2">
                <span>شماره پرسنلی (نام کاربری ورود) *</span>
                <input
                  type="text"
                  required
                  value={personnelCode}
                  onChange={(e) => setPersonnelCode(e.target.value)}
                  placeholder="DEV-001"
                  autoComplete="username"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
                <span className="block text-[11px] text-slate-400">
                  نام کاربری شما دقیقاً برابر با همین شماره پرسنلی ثبت می‌شود.
                </span>
              </label>
            </div>
          </>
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
                placeholder="مثلاً: DEV-001 یا PRS-105"
                autoComplete="username"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
            </label>
          </div>
        )}

        {/* REGISTRATION FORM */}
        {hasAccounts && mode === 'register' && (
          <div className="space-y-3 text-xs max-h-[52vh] overflow-y-auto pl-1">
            <div className="grid grid-cols-2 gap-2.5">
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
                <span>شماره پرسنلی (نام کاربری) *</span>
                <input
                  type="text"
                  required
                  value={personnelCode}
                  onChange={(e) => setPersonnelCode(e.target.value)}
                  placeholder="PRS-201"
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>تلفن تماس</span>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
            </div>

            {regOptions && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span>واحد سازمانی</span>
                  <select
                    value={regOrgUnitId}
                    onChange={(e) => setRegOrgUnitId(e.target.value)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">انتخاب واحد...</option>
                    {regOptions.org_units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.division})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span>سمت درخواستی</span>
                  <select
                    value={regRoleId}
                    onChange={(e) => setRegRoleId(e.target.value)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">انتخاب سمت...</option>
                    {regOptions.roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span>کد شیفت کاری</span>
                  <select
                    value={regShiftCodeId}
                    onChange={(e) => setRegShiftCodeId(e.target.value)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">انتخاب کد شیفت...</option>
                    {(regOptions.shift_codes ?? []).map((sc) => (
                      <option key={sc.id} value={sc.id}>
                        کد {sc.code} ({sc.shift_type_name})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span>حوزه تخصص فنی</span>
                  <select
                    value={regDiscipline}
                    onChange={(e) => setRegDiscipline(e.target.value)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {(regOptions.disciplines ?? ['همه', 'برقی', 'مکانیکی', 'هیدرولیک', 'ابزار دقیق']).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            <label className="block space-y-1">
              <span>شرح وظایف / تخصص</span>
              <input
                type="text"
                value={regDuties}
                onChange={(e) => setRegDuties(e.target.value)}
                placeholder="مثلاً: تکنسین برق صنعتی یا بازرس کنترل کیفی"
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>

            {regOptions && (
              <div className="space-y-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  بخش‌های درخواستی برای دسترسی:
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {regOptions.permission_modules.map((m) => (
                    <label key={m.key} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={requestedModules.includes(m.key)}
                        onChange={() => toggleRequestedModule(m.key)}
                      />
                      <span className="truncate">{m.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* PASSWORD + PERSISTENT SESSION CHECKBOX */}
        <div className="space-y-2.5 text-xs">
          <label className="block space-y-1">
            <span>رمز عبور * (حداقل ۴ کاراکتر)</span>
            <input
              type="password"
              required
              minLength={4}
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
              <span>مرا به خاطر بسپار (ماندگار بودن نشست تا ۳۰ روز)</span>
            </label>
          )}
        </div>

        {error && <div className="text-xs text-red-700 dark:text-red-400 font-medium">{error}</div>}
        {successNotice && (
          <div className="rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 text-xs text-emerald-800 dark:text-emerald-300">
            {successNotice}
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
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
                  : 'ارسال درخواست ثبت‌نام'}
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
      </form>
    </div>
  );
}
