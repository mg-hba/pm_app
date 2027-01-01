import { useState } from 'react';
import { canUserDo, DEFAULT_PREFS, formatDate, formatDateTime, formatDigits, tr, type UserLocalePrefs } from '../i18n';
import type { DashboardData, FormId, PersonnelMember } from '../types/pm';

interface DashboardViewProps {
  data: DashboardData | null;
  currentUser: PersonnelMember | null;
  hasAccounts: boolean;
  loading: boolean;
  error: string | null;
  prefs?: UserLocalePrefs;
  onRefresh: () => void;
  onOpenForm: (formId: FormId, params?: Record<string, string | number>) => void;
  onOpenLogin: () => void;
}

const STATUS_LABELS: Record<string, { text: string; tone: string }> = {
  open: { text: 'باز', tone: 'text-amber-700 dark:text-amber-400' },
  in_progress: { text: 'در حال اجرا', tone: 'text-blue-700 dark:text-blue-400' },
  completed: { text: 'تکمیل‌شده', tone: 'text-emerald-700 dark:text-emerald-400' },
  cancelled: { text: 'لغوشده', tone: 'text-slate-500 dark:text-slate-400' },
};

const PRIORITY_LABELS: Record<string, string> = {
  low: 'عادی',
  medium: 'متوسط',
  high: 'بالا',
  critical: 'بحرانی',
};

const MODULE_CARDS: Array<{ id: FormId; title: string; titleEn: string; desc: string }> = [
  {
    id: 'personal_events',
    title: 'رویدادهای پرسنل و پیگیری درخواست‌ها',
    titleEn: 'Personal Events & My Requests',
    desc: 'ثبت اضافه‌کار و مرخصی، پیگیری همه درخواست‌های شخصی و کارکرد ماهانه',
  },
  {
    id: 'admin_affairs',
    title: 'امور اداری، شیفت‌ها و پرونده پرسنلی',
    titleEn: 'Admin Affairs & Shifts',
    desc: 'تایید مرخصی و اضافه‌کار، تعریف شیفت‌ها و نوبت‌کاری، پرونده پرسنلی و تنظیمات اداری',
  },
  {
    id: 'assets_tree',
    title: 'ساختار درختی دارایی‌ها',
    titleEn: 'Assets Hierarchy Tree',
    desc: 'ثبت کارگاه‌ها، تجهیزات، سطوح ساختاری و پیوست‌های فنی',
  },
  {
    id: 'bom_extractor',
    title: 'استخراج لیست قطعات (BOM)',
    titleEn: 'BOM Extractor',
    desc: 'فیلتر مرحله‌ای تجهیزات و تهیه خروجی اکسل یا CSV از قطعات',
  },
  {
    id: 'work_orders',
    title: 'دستور کارها و برنامه PM',
    titleEn: 'Work Orders & PM',
    desc: 'صدور دستور کار با شماره سند، ثبت پیشرفت کار، درخواست قطعه و تایید بستن',
  },
  {
    id: 'spare_parts',
    title: 'انبار قطعات یدکی',
    titleEn: 'Spare Parts Inventory',
    desc: 'مشاهده موجودی قطعات، نقطه سفارش و ارتباط با تجهیزات',
  },
  {
    id: 'storekeeper',
    title: 'فرم انباردار و کنترل اسناد',
    titleEn: 'Storekeeper & Docs',
    desc: 'تحویل قطعه با حواله خروج، بررسی درخواست‌های خرید، جستجوی چندفیلدی و انبارگردانی',
  },
  {
    id: 'em_logs',
    title: 'خرابی‌های اضطراری (EM)',
    titleEn: 'Emergency Breakdowns',
    desc: 'ثبت توقفات با شماره سند، ثبت پیشرفت کار، تاریخچه ویرایش و تایید بستن',
  },
  {
    id: 'work_reports',
    title: 'گزارش کار، پایان توقف و اعلان‌ها',
    titleEn: 'Work Reports & Alerts',
    desc: 'مشاهده کارنامه فنی، فرم پایان توقف تعمیرات و پیگیری اعلان‌ها',
  },
  {
    id: 'personnel_org',
    title: 'سازمان، پرسنل و دسترسی‌ها',
    titleEn: 'Organization & Personnel',
    desc: 'انتساب سمت و شیفت افراد، مدیریت زیرمجموعه‌ها و سطح دسترسی کاربران',
  },
  {
    id: 'archive',
    title: 'بایگانی و سوابق اسناد',
    titleEn: 'Archive & Records',
    desc: 'مشاهده اسناد بسته‌شده و سوابق عملیات متناسب با محدوده دسترسی شما',
  },
  {
    id: 'integrations',
    title: 'تنظیمات فیلدها و ارتباطات بیرونی',
    titleEn: 'Integrations',
    desc: 'افزودن فیلدهای سفارشی به فرم‌ها و مدیریت ارتباط با سامانه‌های دیگر',
  },
  {
    id: 'guide',
    title: 'راهنمای جامع سامانه',
    titleEn: 'User Guide',
    desc: 'توضیح ساده و گام‌به‌گام کاربری بخش‌های مختلف سامانه',
  },
  {
    id: 'versions_changelog',
    title: 'تغییرات و نسخه‌ها',
    titleEn: 'Versions & Changelog',
    desc: 'تاریخچه تغییرات نسخه‌ها و امکانات اضافه‌شده در هر نسخه',
  },
];

export function DashboardView({
  data,
  currentUser,
  hasAccounts,
  loading,
  error,
  prefs = DEFAULT_PREFS,
  onRefresh,
  onOpenForm,
  onOpenLogin,
}: DashboardViewProps) {
  const [dashboardTab, setDashboardTab] = useState<'personal' | 'specialized'>('personal');
  const canAccess = (formId: FormId) => canUserDo(currentUser, formId, 'view');
  const d = (val: string | number | null | undefined) => formatDigits(val, prefs.digits);
  const isEn = prefs.language === 'en';

  if (!currentUser) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100">
              {tr(prefs.language, 'app_title')}
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
              مدیریت یکپارچه درخت دارایی‌ها، لیست BOM، دستور کارها، شیفت‌های گردشی، توقفات اضطراری و گزارش کار
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenLogin}
            className="px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {hasAccounts ? 'ورود به سامانه (لاگین)' : 'اولین ورود — توسعه‌دهنده (لاگین)'}
          </button>
        </div>

        <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-white dark:bg-slate-900 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {hasAccounts
                ? 'برای مشاهده داشبورد شخصی، شاخص‌های تخصصی و کار با فرم‌های سامانه وارد شوید'
                : 'راه‌اندازی اولیه سامانه با حساب انحصاری «توسعه‌دهنده»'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {hasAccounts
                ? 'پس از ورود، داشبورد شخصی شما و ماژول‌های مجاز متناسب با سطح دسترسی و واحد سازمانی نمایش داده می‌شوند.'
                : 'اولین ورود به سامانه با عنوان «توسعه‌دهنده» ثبت می‌شود و دسترسی کامل به تنظیمات سازمان، لاگ خطاها و مدیریت پایگاه‌داده را خواهد داشت.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenLogin}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {hasAccounts ? 'ورود با حساب کاربری' : 'ثبت حساب توسعه‌دهنده و ورود'}
          </button>
        </div>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse p-5"
            />
          ))}
        </div>
        <div className="h-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-red-300 dark:border-red-900 bg-white dark:bg-slate-900 p-6 flex items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">خطا در دریافت داده‌های صفحه اصلی</h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">{error}</p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 cursor-pointer"
        >
          تلاش مجدد
        </button>
      </div>
    );
  }

  const kpis = data?.kpis;
  const personal = data?.personal;
  const monthlyTotals = personal?.monthly_totals;

  const quickCards: Array<{ id: FormId; title: string; titleEn: string; desc: string }> = [
    ...MODULE_CARDS.map((c) =>
      c.id === 'personal_events'
        ? {
            ...c,
            title: `رویدادهای پرسنل ${currentUser.full_name}`,
          }
        : c.id === 'versions_changelog'
          ? {
              ...c,
              desc: `نسخه ${d(data?.latest_version?.version ?? '0.0.0.5.1')} · فهرست تغییرات و قابلیت‌های هر نسخه`,
            }
          : c,
    ),
    ...(currentUser.is_developer
      ? [
          {
            id: 'developer' as FormId,
            title: 'فرم ویژه توسعه‌دهنده',
            titleEn: 'Developer Console',
            desc: 'بررسی گزارش‌های خطا، پشتیبان‌گیری و مدیریت خروجی و ورود اطلاعات',
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      {/* Main Header & Quick Launch Strip */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100">
            {dashboardTab === 'personal'
              ? isEn
                ? `Personal Workspace · ${currentUser.full_name}`
                : `میز کار و داشبورد شخصی ${currentUser.full_name}`
              : isEn
                ? 'Maintenance & Reliability Command Center'
                : 'نمای تخصصی و شاخص‌های کلیدی نگهداری و تعمیرات'}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            {dashboardTab === 'personal'
              ? 'خلاصه شیفت کاری، کارکرد، مرخصی، اضافه‌کار، دستور کارهای محول‌شده و اعلان‌های شما'
              : 'پایش لحظه‌ای MTBF، MTTR، وضعیت درخت دارایی‌ها، دستور کارهای PM، گزارش کار و شیفت‌های عملیاتی'}
            {data?.database_backend && (
              <span className="font-mono-tabular mr-2 text-slate-400">
                · {data.database_backend === 'postgres' ? tr(prefs.language, 'online_pg') : tr(prefs.language, 'offline_sqlite')}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canAccess('personal_events') && (
            <button
              type="button"
              onClick={() => onOpenForm('personal_events')}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isEn ? 'Personal Events' : `رویدادهای پرسنل ${currentUser.full_name}`}
            </button>
          )}
          {canAccess('work_reports') && (
            <button
              type="button"
              onClick={() => onOpenForm('work_reports')}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isEn ? 'Work Reports' : 'گزارش کار'} ({d(kpis?.work_reports_count ?? 0)})
            </button>
          )}
          {currentUser.is_developer && (
            <button
              type="button"
              onClick={() => onOpenForm('developer')}
              className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-blue-600 text-blue-700 dark:text-blue-300 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100 dark:hover:bg-blue-900/40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isEn ? 'Developer Console' : 'فرم توسعه‌دهنده'}
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isEn ? 'Refresh' : 'به‌روزرسانی آمار'}
          </button>
        </div>
      </div>

      {/* Dashboard Mode Switcher: Personal vs Specialized PM */}
      <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 text-xs">
        <button
          type="button"
          onClick={() => setDashboardTab('personal')}
          className={`px-4 py-2 rounded-lg font-semibold transition-colors cursor-pointer ${
            dashboardTab === 'personal'
              ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
          }`}
        >
          {isEn ? 'My Personal Dashboard' : 'داشبورد شخصی من'}
        </button>
        <button
          type="button"
          onClick={() => setDashboardTab('specialized')}
          className={`px-4 py-2 rounded-lg font-semibold transition-colors cursor-pointer ${
            dashboardTab === 'specialized'
              ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
          }`}
        >
          {isEn ? 'Specialized PM KPIs & Modules' : 'نمای تخصصی و شاخص‌های PM'}
        </button>
      </div>

      {/* Unread EM Breakdown / Upper-Manager Notifications Banner */}
      {(kpis?.unread_notifications ?? 0) > 0 && canAccess('work_reports') && (
        <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50/60 dark:bg-red-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-red-900 dark:text-red-200">
            شما <span className="font-bold font-mono-tabular">{d(kpis?.unread_notifications)}</span> اعلان خرابی یا ارجاع
            خوانده‌نشده دارید.
          </div>
          <button
            type="button"
            onClick={() => onOpenForm('work_reports', { tab: 'notifications' })}
            className="px-3.5 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white font-semibold cursor-pointer"
          >
            مشاهده اعلان‌ها و ثبت پایان توقف
          </button>
        </div>
      )}

      {/* Pending Registration Approvals Notice */}
      {(kpis?.pending_approvals_count ?? 0) > 0 && canUserDo(currentUser, 'personnel_org', 'approve') && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-amber-900 dark:text-amber-200">
            <span className="font-bold font-mono-tabular">{d(kpis?.pending_approvals_count)}</span> درخواست ثبت‌نام
            کاربر جدید در انتظار تایید است.
          </div>
          <button
            type="button"
            onClick={() => onOpenForm('personnel_org')}
            className="px-3.5 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold cursor-pointer"
          >
            بررسی و تایید کاربران
          </button>
        </div>
      )}

      {/* ==================== PERSONAL DASHBOARD TAB ==================== */}
      {dashboardTab === 'personal' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">موقعیت سازمانی و شیفت</div>
              <div className="mt-2 text-lg font-bold text-slate-900 dark:text-slate-100">
                کد شیفت: <span className="font-mono-tabular text-blue-700 dark:text-blue-400">{d(personal?.shift_code || currentUser.shift_code || '—')}</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                {personal?.shift_type_name || currentUser.shift_type_name || 'شیفت ثبت‌نشده'} ·{' '}
                {personal?.org_unit_name || currentUser.org_unit_name || 'بدون واحد'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                کارکرد ماه {personal?.jalali_month_name || ''} {d(personal?.jalali_year || '')}
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-tabular text-slate-900 dark:text-slate-100">
                  {d(monthlyTotals?.work_hours_total ?? 0)}
                </span>
                <span className="text-xs text-slate-500">ساعت کارکرد</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                تجهیزات تحت مسئولیت شما: {d(personal?.assigned_assets_count ?? currentUser.effective_assets_count ?? 0)} مورد
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">اضافه‌کار ماه جاری</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-tabular text-blue-700 dark:text-blue-400">
                  {d(monthlyTotals?.overtime_approved_hours ?? 0)}
                </span>
                <span className="text-xs text-slate-500">ساعت تاییدشده</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                در انتظار تایید: {d(monthlyTotals?.overtime_pending_hours ?? 0)} ساعت
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">مرخصی و درخواست‌های من</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-tabular text-amber-700 dark:text-amber-400">
                  {d(monthlyTotals?.leave_approved_hours ?? 0)}
                </span>
                <span className="text-xs text-slate-500">
                  ساعت ({d(monthlyTotals?.leave_approved_days ?? 0)} روز)
                </span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                مرخصی منتظر: {d(monthlyTotals?.leave_pending_hours ?? 0)} س
                {(personal?.pending_team_approvals_count ?? 0) > 0
                  ? ` · ${d(personal?.pending_team_approvals_count)} تایید تیمی`
                  : ''}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  دستور کارهای باز من
                </h3>
                {canAccess('work_orders') && (
                  <button
                    type="button"
                    onClick={() => onOpenForm('work_orders')}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    مشاهده دستور کارها
                  </button>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-4 text-right font-medium">شماره / سررسید</th>
                      <th className="py-2.5 px-4 text-right font-medium">عنوان و تجهیز</th>
                      <th className="py-2.5 px-4 text-right font-medium">وضعیت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(personal?.my_open_work_orders ?? []).map((wo) => {
                      const st = STATUS_LABELS[wo.status] ?? { text: wo.status, tone: 'text-slate-600' };
                      return (
                        <tr key={wo.id}>
                          <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                            <div>{wo.wo_number}</div>
                            <div className="text-[10px] text-slate-400">{formatDate(wo.due_date, prefs)}</div>
                          </td>
                          <td className="py-2.5 px-4">
                            <div className="font-medium">{wo.title}</div>
                            <div className="text-[11px] text-slate-500">
                              {wo.asset_name} · <span className="font-mono-tabular">{wo.asset_code}</span>
                            </div>
                          </td>
                          <td className={`py-2.5 px-4 font-medium ${st.tone}`}>{st.text}</td>
                        </tr>
                      );
                    })}
                    {(personal?.my_open_work_orders ?? []).length === 0 && (
                      <tr>
                        <td colSpan={3} className="py-8 text-center text-slate-400">
                          دستور کار بازی مستقیماً به شما محول نشده است.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  اعلان‌های خوانده‌نشده من
                </h3>
                {canAccess('work_reports') && (
                  <button
                    type="button"
                    onClick={() => onOpenForm('work_reports', { tab: 'notifications' })}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    صندوق اعلان‌ها
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {(personal?.my_unread_notifications ?? []).map((n) => (
                  <div key={n.id} className="px-5 py-3 space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{n.title}</span>
                      <span className="text-[10px] font-mono-tabular text-slate-400">
                        {formatDateTime(n.created_at, prefs, true)}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{n.message}</p>
                  </div>
                ))}
                {(personal?.my_unread_notifications ?? []).length === 0 && (
                  <div className="py-10 text-center text-xs text-slate-400">
                    اعلان خوانده‌نشده‌ای ندارید.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== SPECIALIZED PM DASHBOARD TAB ==================== */}
      {dashboardTab === 'specialized' && (
        <div className="space-y-6">
          {/* Primary KPI Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                میانگین زمان بین خرابی‌ها (MTBF)
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-tabular text-slate-900 dark:text-slate-100">
                  {d(kpis?.mtbf_hours ?? 0)}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">ساعت کارکرد</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                تعداد خرابی‌های محدوده شما: {d(kpis?.failure_count ?? 0)} مورد
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                میانگین زمان تعمیر (MTTR)
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-tabular text-slate-900 dark:text-slate-100">
                  {d(kpis?.mttr_hours ?? 0)}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">ساعت / توقف</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                مجموع توقف ثبت‌شده: {d(kpis?.total_downtime_hours ?? 0)} ساعت
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                آماده‌به‌کار بودن تجهیزات و انطباق PM
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400">
                  {d(kpis?.availability_pct ?? 100)}%
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">آماده‌به‌کار</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                انطباق برنامه PM: {d(kpis?.pm_compliance_pct ?? 100)}% · تجهیزات مجاز: {d(kpis?.total_assets ?? 0)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                دستور کارهای باز و گزارش کار
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-tabular text-amber-700 dark:text-amber-400">
                  {d(kpis?.open_work_orders ?? 0)}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">دستور کار فعال</span>
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {currentUser.hide_parts_detail
                  ? `گزارش‌های کار: ${d(kpis?.work_reports_count ?? 0)} مورد`
                  : `کسری انبار: ${d(kpis?.low_stock_count ?? 0)} قلم · گزارش کار: ${d(kpis?.work_reports_count ?? 0)}`}
              </div>
            </div>
          </div>

          {/* Quick Module Launchers */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {quickCards
              .filter((card) => canAccess(card.id))
              .map((card) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onOpenForm(card.id)}
                  className={`${isEn ? 'text-left' : 'text-right'} rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-blue-600/50 dark:hover:border-blue-500/50 transition-colors cursor-pointer`}
                >
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {isEn ? card.titleEn : card.title}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{card.desc}</div>
                </button>
              ))}
          </div>

          {/* Operational Tables */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {canAccess('work_orders') && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">آخرین دستور کارها</h3>
                  <button
                    type="button"
                    onClick={() => onOpenForm('work_orders')}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    مدیریت همه
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-4 text-right font-medium">شماره / سررسید</th>
                        <th className="py-2.5 px-4 text-right font-medium">عنوان و تجهیز</th>
                        <th className="py-2.5 px-4 text-right font-medium">نوع / اولویت</th>
                        <th className="py-2.5 px-4 text-right font-medium">وضعیت</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {(data?.recent_work_orders ?? []).map((wo) => {
                        const st = STATUS_LABELS[wo.status] ?? { text: wo.status, tone: 'text-slate-600' };
                        return (
                          <tr key={wo.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="py-2.5 px-4 font-mono-tabular text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              <div>{wo.doc_number || wo.wo_number}</div>
                              <div className="text-[10px] text-slate-400">{formatDateTime(wo.due_date, prefs, false)}</div>
                            </td>
                            <td className="py-2.5 px-4">
                              <div className="font-medium text-slate-900 dark:text-slate-100">{wo.title}</div>
                              <div className="text-slate-500 dark:text-slate-400">
                                {wo.asset_name} · <span className="font-mono-tabular">{wo.asset_code}</span>
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {wo.wo_type} · {PRIORITY_LABELS[wo.priority] ?? wo.priority}
                            </td>
                            <td className={`py-2.5 px-4 font-medium whitespace-nowrap ${st.tone}`}>
                              {wo.closure_status === 'pending_closure' ? 'در انتظار تایید بستن' : st.text}
                            </td>
                          </tr>
                        );
                      })}
                      {(data?.recent_work_orders ?? []).length === 0 && (
                        <tr>
                          <td colSpan={4} className="py-8 text-center text-slate-500 dark:text-slate-400">
                            هنوز دستور کاری در محدوده دسترسی شما ثبت نشده است.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {canAccess('em_logs') && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">گزارش‌های اخیر توقف و خرابی (EM)</h3>
                  {canUserDo(currentUser, 'em_logs', 'create') && (
                    <button
                      type="button"
                      onClick={() => onOpenForm('em_logs')}
                      className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      ثبت خرابی جدید
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-4 text-right font-medium">شرح توقف</th>
                        <th className="py-2.5 px-4 text-right font-medium">تجهیز</th>
                        <th className="py-2.5 px-4 text-left font-medium">مدت توقف</th>
                        <th className="py-2.5 px-4 text-right font-medium">وضعیت</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {(data?.recent_em_logs ?? []).map((em) => (
                        <tr key={em.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-4">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {em.doc_number && (
                                <span className="font-mono-tabular text-[11px] text-blue-700 dark:text-blue-400 ml-1.5">
                                  {em.doc_number}
                                </span>
                              )}
                              {em.title}
                            </div>
                            {em.disciplines && em.disciplines.length > 0 && (
                              <div className="text-[11px] text-blue-700 dark:text-blue-400">
                                {em.disciplines.join('، ')}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                            <div>{em.asset_name} · <span className="font-mono-tabular">{em.asset_code}</span></div>
                            <div className="text-[10px] text-slate-400">{formatDateTime(em.started_at, prefs, true)}</div>
                          </td>
                          <td className="py-2.5 px-4 text-left font-mono-tabular text-slate-700 dark:text-slate-200 whitespace-nowrap">
                            {d(em.downtime_minutes)} دقیقه
                          </td>
                          <td
                            className={`py-2.5 px-4 font-medium whitespace-nowrap ${
                              em.closure_status === 'pending_closure'
                                ? 'text-amber-700 dark:text-amber-400'
                                : em.ended_at
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {em.closure_status === 'pending_closure'
                              ? 'منتظر تایید بستن'
                              : em.ended_at
                                ? 'رفع‌شده'
                                : 'توقف فعال'}
                          </td>
                        </tr>
                      ))}
                      {(data?.recent_em_logs ?? []).length === 0 && (
                        <tr>
                          <td colSpan={4} className="py-8 text-center text-slate-500 dark:text-slate-400">
                            توقف اضطراری در محدوده دسترسی شما ثبت نشده است.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
