import type { DashboardData, FormId, PersonnelMember } from '../types/pm';

interface DashboardViewProps {
  data: DashboardData | null;
  currentUser: PersonnelMember | null;
  hasAccounts: boolean;
  loading: boolean;
  error: string | null;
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

const MODULE_CARDS: Array<{ id: FormId; title: string; desc: string }> = [
  {
    id: 'assets_tree',
    title: 'ساختار درختی دارایی‌ها',
    desc: 'مدیریت ساختار درختی کارخانه، تجهیزات، دسته‌بندی‌ها و اتصال به فرم‌ها',
  },
  {
    id: 'bom_extractor',
    title: 'استخراج لیست BOM',
    desc: 'اسپینرهای فیلتر آبشاری + باکس مرورگر انتخاب زیرمجموعه‌ها',
  },
  {
    id: 'work_orders',
    title: 'دستور کارها و برنامه PM',
    desc: 'اقدامات پیش‌فرض تجهیزات، زمان‌بندی دوره‌ای و کسر خودکار قطعات',
  },
  {
    id: 'spare_parts',
    title: 'انبار قطعات یدکی',
    desc: 'موجودی، نقطه سفارش بحرانی و اتصال به قطعات BOM',
  },
  {
    id: 'em_logs',
    title: 'خرابی‌های اضطراری (EM)',
    desc: 'تگ خودکار چندتخصصی بر اساس شیفت حاضر و محاسبه MTBF / MTTR',
  },
  {
    id: 'work_reports',
    title: 'گزارش کار، پایان توقف و اعلان‌ها',
    desc: 'مشاهده گزارش کار خود و زیرمجموعه‌ها، فرم پایان توقف و پیگیری ارجاعات',
  },
  {
    id: 'personnel_org',
    title: 'سازمان، پرسنل و چرخه شیفت',
    desc: 'تنظیم سیستم‌های شیفت، کد شیفت، ماتریس دسترسی بخشی/تخصصی و تایید کاربران',
  },
  {
    id: 'guide',
    title: 'راهنمای جامع سامانه',
    desc: 'توضیح کامل و جداگانه تمام فرم‌ها و جریان کاری بخش‌های سامانه',
  },
  {
    id: 'versions_changelog',
    title: 'تغییرات و نسخه‌ها',
    desc: 'تاریخچه تغییرات نسخه‌ها و مستندات فنی به‌روزرسانی‌های سامانه',
  },
];

export function DashboardView({
  data,
  currentUser,
  hasAccounts,
  loading,
  error,
  onRefresh,
  onOpenForm,
  onOpenLogin,
}: DashboardViewProps) {
  const canAccess = (formId: FormId) => {
    if (!currentUser) return false;
    if (formId === 'developer') return Boolean(currentUser.is_developer);
    if (currentUser.is_developer || currentUser.permissions?.is_admin) return true;
    return currentUser.permissions?.modules?.includes(formId) ?? false;
  };

  if (!currentUser) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100">
              سامانه جامع نگهداری و تعمیرات پیشگیرانه (PM)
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
                ? 'برای مشاهده شاخص‌ها و کار با فرم‌های سامانه وارد شوید'
                : 'راه‌اندازی اولیه سامانه با حساب انحصاری «توسعه‌دهنده»'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {hasAccounts
                ? 'پس از ورود، متناسب با محدوده دارایی، تخصص و سطح دسترسی تعریف‌شده به بخش‌های مجاز و گزارش‌های کار دسترسی خواهید داشت.'
                : 'اولین ورود به سامانه با عنوان «توسعه‌دهنده» ثبت می‌شود و دسترسی کامل به تنظیمات سازمان، چرخه شیفت‌ها، پرسنل و فرم ویژه پایگاه‌داده را خواهد داشت.'}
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {MODULE_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={onOpenLogin}
              className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-blue-600/50 dark:hover:border-blue-500/50 transition-colors cursor-pointer"
            >
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{card.title}</div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{card.desc}</div>
            </button>
          ))}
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
  const quickCards: Array<{ id: FormId; title: string; desc: string }> = [
    ...MODULE_CARDS.map((c) =>
      c.id === 'versions_changelog'
        ? {
            ...c,
            desc: `نسخه ${data?.latest_version?.version ?? '0.0.0.4'} · تاریخچه تغییرات و مستندات نسخه‌ها`,
          }
        : c,
    ),
    ...(currentUser.is_developer
      ? [
          {
            id: 'developer' as FormId,
            title: 'فرم ویژه توسعه‌دهنده',
            desc: 'خروجی و ایمپورت ۵ فرمت (DB, SQL, Excel, CSV, JSON) و پاک‌سازی ایمن دیتابیس',
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      {/* Main Header & Quick Launch Strip */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100">
            مرکز فرماندهی و شاخص‌های کلیدی نگهداری و تعمیرات
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            پایش لحظه‌ای MTBF، MTTR، وضعیت درخت دارایی‌ها، دستور کارهای PM، گزارش کار و شیفت‌های عملیاتی
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canAccess('assets_tree') && (
            <button
              type="button"
              onClick={() => onOpenForm('assets_tree')}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              فرم درخت دارایی‌ها
            </button>
          )}
          {canAccess('work_reports') && (
            <button
              type="button"
              onClick={() => onOpenForm('work_reports')}
              className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              گزارش کار ({kpis?.work_reports_count ?? 0})
            </button>
          )}
          {currentUser.is_developer && (
            <button
              type="button"
              onClick={() => onOpenForm('developer')}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-blue-600 text-blue-700 dark:text-blue-300 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100 dark:hover:bg-blue-900/40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              فرم توسعه‌دهنده
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            به‌روزرسانی آمار
          </button>
        </div>
      </div>

      {/* Unread EM Breakdown / Upper-Manager Notifications Banner */}
      {(kpis?.unread_notifications ?? 0) > 0 && canAccess('work_reports') && (
        <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50/60 dark:bg-red-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-red-900 dark:text-red-200">
            شما <span className="font-bold font-mono-tabular">{kpis?.unread_notifications}</span> اعلان خرابی یا ارجاع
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
      {(kpis?.pending_approvals_count ?? 0) > 0 && canAccess('personnel_org') && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-amber-900 dark:text-amber-200">
            <span className="font-bold font-mono-tabular">{kpis?.pending_approvals_count}</span> درخواست ثبت‌نام
            کاربر جدید در انتظار تایید مدیر یا رده ۱ و ۲ است.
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

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            میانگین زمان بین خرابی‌ها (MTBF)
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono-tabular text-slate-900 dark:text-slate-100">
              {kpis?.mtbf_hours ?? 0}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">ساعت کارکرد</span>
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            تعداد خرابی‌های محدوده شما: {kpis?.failure_count ?? 0} مورد
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            میانگین زمان تعمیر (MTTR)
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono-tabular text-slate-900 dark:text-slate-100">
              {kpis?.mttr_hours ?? 0}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">ساعت / توقف</span>
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            مجموع توقف ثبت‌شده: {kpis?.total_downtime_hours ?? 0} ساعت
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            آماده‌به‌کار بودن تجهیزات و انطباق PM
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400">
              {kpis?.availability_pct ?? 100}%
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">آماده‌به‌کار</span>
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            انطباق برنامه PM: {kpis?.pm_compliance_pct ?? 100}% · تجهیزات مجاز: {kpis?.total_assets ?? 0}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            دستور کارهای باز و گزارش کار
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono-tabular text-amber-700 dark:text-amber-400">
              {kpis?.open_work_orders ?? 0}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">دستور کار فعال</span>
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {currentUser.hide_parts_detail
              ? `گزارش‌های کار: ${kpis?.work_reports_count ?? 0} مورد`
              : `کسری انبار: ${kpis?.low_stock_count ?? 0} قلم · گزارش کار: ${kpis?.work_reports_count ?? 0}`}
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
              className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 hover:border-blue-600/50 dark:hover:border-blue-500/50 transition-colors cursor-pointer"
            >
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{card.title}</div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{card.desc}</div>
            </button>
          ))}
      </div>

      {/* Operational Tables */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">آخرین دستور کارها</h3>
            {canAccess('work_orders') && (
              <button
                type="button"
                onClick={() => onOpenForm('work_orders')}
                className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                مدیریت همه
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4 text-right font-medium">شماره</th>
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
                        {wo.wo_number}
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
                      <td className={`py-2.5 px-4 font-medium whitespace-nowrap ${st.tone}`}>{st.text}</td>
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

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">گزارش‌های اخیر توقف و خرابی (EM)</h3>
            {canAccess('em_logs') && (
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
                      <div className="font-medium text-slate-900 dark:text-slate-100">{em.title}</div>
                      {em.disciplines && em.disciplines.length > 0 && (
                        <div className="text-[11px] text-blue-700 dark:text-blue-400">
                          {em.disciplines.join('، ')}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                      {em.asset_name} · <span className="font-mono-tabular">{em.asset_code}</span>
                    </td>
                    <td className="py-2.5 px-4 text-left font-mono-tabular text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      {em.downtime_minutes} دقیقه
                    </td>
                    <td
                      className={`py-2.5 px-4 font-medium whitespace-nowrap ${
                        em.ended_at ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {em.ended_at ? 'رفع‌شده' : 'توقف فعال'}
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
      </div>
    </div>
  );
}
