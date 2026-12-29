/**
 * Pure TypeScript Jalali (Solar Hijri) Calendar & Tehran Timezone Utilities.
 * Mirrors db_manager/jalali_util.py with exact integer arithmetic and zero UTC drift.
 */

const G_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const J_DAYS = [31, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 29];

export const JALALI_MONTHS_FA = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

export const JALALI_MONTHS_EN = [
  'Farvardin',
  'Ordibehesht',
  'Khordad',
  'Tir',
  'Mordad',
  'Shahrivar',
  'Mehr',
  'Aban',
  'Azar',
  'Dey',
  'Bahman',
  'Esfand',
];

export const GREGORIAN_MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

// Weekday headers starting Saturday (شنبه = 0) for Jalali calendar
export const JALALI_WEEKDAYS_SHORT_FA = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];
export const JALALI_WEEKDAYS_FA = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه'];
export const GREGORIAN_WEEKDAYS_SHORT_EN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

export function isGregorianLeap(gy: number): boolean {
  return (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
}

export function isJalaliLeap(jy: number): boolean {
  const breaks = [1, 5, 9, 13, 17, 22, 26, 30];
  return jy >= 0 ? breaks.includes(jy % 33) : false;
}

export function jalaliMonthDays(jy: number, jm: number): number {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return isJalaliLeap(jy) ? 30 : 29;
}

export function gregorianMonthDays(gy: number, gm: number): number {
  if (gm === 2) return isGregorianLeap(gy) ? 29 : 28;
  return G_DAYS[gm - 1] ?? 30;
}

export function gregorianToJalali(gy: number, gm: number, gd: number): [number, number, number] {
  const gy2 = gy - 1600;
  const gm2 = gm - 1;
  const gd2 = gd - 1;
  let gDayNo =
    365 * gy2 +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400);
  for (let i = 0; i < gm2; i++) gDayNo += G_DAYS[i];
  if (gm2 > 1 && isGregorianLeap(gy)) gDayNo += 1;
  gDayNo += gd2;

  let jDayNo = gDayNo - 79;
  const jNp = Math.floor(jDayNo / 12053);
  jDayNo %= 12053;

  let jy = 979 + 33 * jNp + 4 * Math.floor(jDayNo / 1461);
  jDayNo %= 1461;
  if (jDayNo >= 366) {
    jy += Math.floor((jDayNo - 1) / 365);
    jDayNo = (jDayNo - 1) % 365;
  }

  let jm = 12;
  let jd = jDayNo + 1;
  for (let i = 0; i < 11; i++) {
    if (jDayNo >= J_DAYS[i]) {
      jDayNo -= J_DAYS[i];
    } else {
      jm = i + 1;
      jd = jDayNo + 1;
      break;
    }
  }
  return [jy, jm, jd];
}

export function jalaliToGregorian(jy: number, jm: number, jd: number): [number, number, number] {
  const jy2 = jy - 979;
  const jm2 = jm - 1;
  const jd2 = jd - 1;

  let jDayNo =
    365 * jy2 +
    Math.floor(jy2 / 33) * 8 +
    Math.floor(((jy2 % 33) + 3) / 4);
  for (let i = 0; i < jm2; i++) jDayNo += J_DAYS[i];
  jDayNo += jd2;

  let gDayNo = jDayNo + 79;
  let gy = 1600 + 400 * Math.floor(gDayNo / 146097);
  gDayNo %= 146097;

  let leap = true;
  if (gDayNo >= 36525) {
    gDayNo -= 1;
    gy += 100 * Math.floor(gDayNo / 36524);
    gDayNo %= 36524;
    if (gDayNo >= 365) {
      gDayNo += 1;
    } else {
      leap = false;
    }
  }

  gy += 4 * Math.floor(gDayNo / 1461);
  gDayNo %= 1461;
  if (gDayNo >= 366) {
    leap = false;
    gDayNo -= 1;
    gy += Math.floor(gDayNo / 365);
    gDayNo %= 365;
  }

  let gm = 12;
  let gd = gDayNo + 1;
  for (let i = 0; i < 11; i++) {
    const dim = G_DAYS[i] + (i === 1 && leap ? 1 : 0);
    if (gDayNo >= dim) {
      gDayNo -= dim;
    } else {
      gm = i + 1;
      gd = gDayNo + 1;
      break;
    }
  }
  return [gy, gm, gd];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/** Normalize Persian/Arabic digits to Latin digits. */
export function toLatinDigits(s: string): string {
  return s
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

/** Convert Gregorian ISO 'YYYY-MM-DD' to Jalali 'YYYY/MM/DD' deterministically without timezone shift. */
export function isoToJalali(iso: string | null | undefined): string {
  const raw = String(iso || '').trim();
  if (!raw) return '';
  const datePart = toLatinDigits(raw).slice(0, 10);
  const m = datePart.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!m) return raw;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1700) {
    return `${pad4(y)}/${pad2(mo)}/${pad2(d)}`;
  }
  const [jy, jm, jd] = gregorianToJalali(y, mo, d);
  return `${pad4(jy)}/${pad2(jm)}/${pad2(jd)}`;
}

/** Convert Jalali '1405/10/07' or Gregorian '2026-12-28' to canonical Gregorian ISO 'YYYY-MM-DD'. */
export function jalaliToIso(input: string | null | undefined): string {
  const raw = toLatinDigits(String(input || '').trim()).slice(0, 10);
  if (!raw) return '';
  const m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  if (y >= 1700) {
    return `${pad4(y)}-${pad2(mo)}-${pad2(d)}`;
  }
  if (y < 1200 || d > jalaliMonthDays(y, mo)) return '';
  const [gy, gm, gd] = jalaliToGregorian(y, mo, d);
  return `${pad4(gy)}-${pad2(gm)}-${pad2(gd)}`;
}

/** Current date in Tehran timezone (IRST UTC+3:30) as canonical 'YYYY-MM-DD'. */
export function getCurrentTehranDateIso(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    if (map.year && map.month && map.day) {
      return `${map.year}-${map.month}-${map.day}`;
    }
  } catch {
    // Fallback below
  }
  const tehranMs = Date.now() + 3.5 * 3600 * 1000;
  const dt = new Date(tehranMs);
  return `${pad4(dt.getUTCFullYear())}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function getCurrentTehranTimeHm(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Tehran',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    if (map.hour && map.minute) {
      return `${map.hour}:${map.minute}`;
    }
  } catch {
    // Fallback below
  }
  const tehranMs = Date.now() + 3.5 * 3600 * 1000;
  const dt = new Date(tehranMs);
  return `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}`;
}

export function getCurrentTehranDateTimeLocal(): string {
  return `${getCurrentTehranDateIso()}T${getCurrentTehranTimeHm()}`;
}

export function getCurrentJalaliYM(): [number, number] {
  const iso = getCurrentTehranDateIso();
  const [gy, gm, gd] = iso.split('-').map(Number);
  const [jy, jm] = gregorianToJalali(gy, gm, gd);
  return [jy, jm];
}

export function jalaliMonthBounds(jy: number, jm: number): [string, string] {
  const days = jalaliMonthDays(jy, jm);
  const [sy, sm, sd] = jalaliToGregorian(jy, jm, 1);
  const [ey, em, ed] = jalaliToGregorian(jy, jm, days);
  return [`${pad4(sy)}-${pad2(sm)}-${pad2(sd)}`, `${pad4(ey)}-${pad2(em)}-${pad2(ed)}`];
}

/** Day of week for Gregorian (gy, gm, gd) where Saturday = 0 ... Friday = 6 (Jalali week). */
export function getJalaliWeekdayIndex(gy: number, gm: number, gd: number): number {
  const jsDay = new Date(Date.UTC(gy, gm - 1, gd)).getUTCDay(); // 0=Sun..6=Sat
  return (jsDay + 1) % 7; // Sat=0, Sun=1, ..., Fri=6
}

/** Day of week for Gregorian (gy, gm, gd) where Sunday = 0 ... Saturday = 6. */
export function getGregorianWeekdayIndex(gy: number, gm: number, gd: number): number {
  return new Date(Date.UTC(gy, gm - 1, gd)).getUTCDay();
}
