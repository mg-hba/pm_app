import type { PersonnelMember, PermissionAction } from '../types/pm';
import { isoToJalali, toLatinDigits } from '../utils/jalali';

export type AppLanguage = 'fa' | 'en';
export type CalendarSystem = 'jalali' | 'gregorian';
export type DigitLocale = 'fa' | 'en';
export type UnitSystem = 'metric' | 'imperial';

export interface UserLocalePrefs {
  language: AppLanguage;
  calendar: CalendarSystem;
  digits: DigitLocale;
  unitSystem: UnitSystem;
  timezone: string;
}

export const DEFAULT_PREFS: UserLocalePrefs = {
  language: 'fa',
  calendar: 'jalali',
  digits: 'fa',
  unitSystem: 'metric',
  timezone: 'Asia/Tehran',
};

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export function formatDigits(input: string | number | null | undefined, digits: DigitLocale = 'fa'): string {
  const s = input === null || input === undefined ? '' : String(input);
  if (digits === 'en') {
    return toLatinDigits(s);
  }
  return s.replace(/\d/g, (d) => FA_DIGITS[Number(d)] ?? d);
}

export function formatDateTime(
  raw: string | null | undefined,
  prefs: UserLocalePrefs = DEFAULT_PREFS,
  includeTime = true,
): string {
  if (!raw) return '—';
  const trimmed = String(raw).trim();
  const useJalali = prefs.calendar !== 'gregorian';

  // Pure YYYY-MM-DD dates must convert deterministically without UTC-to-local shift
  if (!includeTime && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const out = useJalali ? isoToJalali(trimmed) : trimmed;
    return formatDigits(out, prefs.digits);
  }
  if (/^\d{4}\/\d{2}\/\d{2}/.test(trimmed)) {
    return formatDigits(trimmed, prefs.digits);
  }

  const normalized = trimmed.includes('T')
    ? trimmed
    : `${trimmed.replace(' ', 'T')}${trimmed.length <= 10 ? 'T00:00:00Z' : 'Z'}`;
  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) {
    if (useJalali && /^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return formatDigits(isoToJalali(trimmed.slice(0, 10)), prefs.digits);
    }
    return formatDigits(trimmed, prefs.digits);
  }
  try {
    const locale = useJalali ? 'fa-IR-u-ca-persian' : prefs.language === 'en' ? 'en-US' : 'fa-IR';
    const opts: Intl.DateTimeFormatOptions = includeTime
      ? {
          timeZone: prefs.timezone || 'Asia/Tehran',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }
      : {
          timeZone: prefs.timezone || 'Asia/Tehran',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        };
    const formatted = new Intl.DateTimeFormat(locale, opts).format(dt);
    return formatDigits(formatted, prefs.digits);
  } catch {
    return formatDigits(trimmed, prefs.digits);
  }
}

export function formatDate(
  raw: string | null | undefined,
  prefs: UserLocalePrefs = DEFAULT_PREFS,
): string {
  return formatDateTime(raw, prefs, false);
}

export function formatMeasure(value: number, metricUnit: string, prefs: UserLocalePrefs = DEFAULT_PREFS): string {
  if (prefs.unitSystem === 'imperial') {
    if (metricUnit === 'mm') return `${formatDigits((value / 25.4).toFixed(2), prefs.digits)} in`;
    if (metricUnit === 'kg') return `${formatDigits((value * 2.20462).toFixed(2), prefs.digits)} lb`;
    if (metricUnit === 'C') return `${formatDigits(((value * 9) / 5 + 32).toFixed(1), prefs.digits)} °F`;
  }
  return `${formatDigits(value, prefs.digits)} ${metricUnit}`.trim();
}

export function canUserDo(
  user: PersonnelMember | null | undefined,
  moduleKey: string,
  action: PermissionAction = 'view',
): boolean {
  if (!user) return false;
  if (user.is_developer) return true;
  if (moduleKey === 'developer') return false;
  const eff = user.effective_permissions?.[moduleKey];
  if (eff && typeof eff[action] === 'boolean') return eff[action];
  const perms = user.permissions;
  if (perms?.is_admin) return true;
  const mods = perms?.modules || [];
  if (!mods.includes(moduleKey)) return false;
  if (action === 'view') return true;
  if (action === 'create' || action === 'edit') return Boolean(perms?.can_edit);
  if (action === 'delete') return Boolean(perms?.can_delete);
  if (action === 'approve') return user.role_rank === 1 || user.role_rank === 2;
  return false;
}

const DICT: Record<AppLanguage, Record<string, string>> = {
  fa: {
    app_title: 'سامانه جامع نگهداری و تعمیرات پیشگیرانه',
    app_short: 'سامانه جامع PM',
    version_badge: 'نسخه ۰.۰.۰.۴.۲',
    dashboard: 'داشبورد شاخص‌ها',
    logout: 'خروج',
    notifications: 'اعلان‌ها',
    pending_approvals: 'در انتظار تایید',
    search_modules: 'جستجوی بخش‌های مجاز...',
    export_excel: 'خروجی اکسل چندشیتی',
    export_csv: 'خروجی CSV',
    import_data: 'ایمپورت هوشمند (Dry-Run)',
    save: 'ذخیره تغییرات',
    cancel: 'انصراف',
    close: 'بستن',
    minimize: 'کمینه',
    no_records: 'موردی ثبت نشده است.',
    online_pg: 'متصل به PostgreSQL',
    offline_sqlite: 'حالت آفلاین SQLite',
  },
  en: {
    app_title: 'Comprehensive CMMS & Preventive Maintenance',
    app_short: 'PM / CMMS',
    version_badge: 'v0.0.0.4.2',
    dashboard: 'Operations Dashboard',
    logout: 'Sign Out',
    notifications: 'Notifications',
    pending_approvals: 'Pending Approvals',
    search_modules: 'Search permitted modules...',
    export_excel: 'Multi-Sheet Excel Export',
    export_csv: 'Export CSV',
    import_data: 'Dry-Run Smart Import',
    save: 'Save Changes',
    cancel: 'Cancel',
    close: 'Close',
    minimize: 'Minimize',
    no_records: 'No records found.',
    online_pg: 'PostgreSQL Connected',
    offline_sqlite: 'SQLite Offline Mode',
  },
};

export function tr(lang: AppLanguage, key: string, fallback?: string): string {
  return DICT[lang]?.[key] || fallback || key;
}

export function prefsFromUser(user: PersonnelMember | null | undefined): UserLocalePrefs {
  if (!user) return DEFAULT_PREFS;
  const lang: AppLanguage = user.language === 'en' ? 'en' : 'fa';
  // Clarified requirement: Global Jalali default; Gregorian only when English settings are active
  const calendar: CalendarSystem =
    lang === 'en' && user.calendar_system === 'gregorian' ? 'gregorian' : 'jalali';
  return {
    language: lang,
    calendar,
    digits: user.digit_locale === 'en' || lang === 'en' ? 'en' : 'fa',
    unitSystem: user.unit_system === 'imperial' ? 'imperial' : 'metric',
    timezone: user.timezone || 'Asia/Tehran',
  };
}
