import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_PREFS, formatDigits, type UserLocalePrefs } from '../i18n';
import {
  GREGORIAN_MONTHS_EN,
  GREGORIAN_WEEKDAYS_SHORT_EN,
  JALALI_MONTHS_FA,
  JALALI_WEEKDAYS_SHORT_FA,
  getCurrentJalaliYM,
  getCurrentTehranDateIso,
  getCurrentTehranDateTimeLocal,
  getCurrentTehranTimeHm,
  getGregorianWeekdayIndex,
  getJalaliWeekdayIndex,
  gregorianMonthDays,
  gregorianToJalali,
  isoToJalali,
  jalaliMonthDays,
  jalaliToGregorian,
  jalaliToIso,
  toLatinDigits,
} from '../utils/jalali';

interface JalaliDatePickerProps {
  value: string;
  onChange: (isoDate: string) => void;
  prefs?: UserLocalePrefs;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  className?: string;
  clearable?: boolean;
  showNowButton?: boolean;
}

export function JalaliDatePicker({
  value,
  onChange,
  prefs = DEFAULT_PREFS,
  disabled = false,
  required = false,
  placeholder,
  className = '',
  clearable = false,
  showNowButton = true,
}: JalaliDatePickerProps) {
  const isJalali = prefs.calendar !== 'gregorian';
  const containerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const todayIso = useMemo(() => getCurrentTehranDateIso(), []);

  const parsedIso = useMemo(() => {
    const clean = toLatinDigits(String(value || '').trim()).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
    if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(clean)) return jalaliToIso(clean);
    return '';
  }, [value]);

  const initialView = useMemo<[number, number]>(() => {
    if (parsedIso) {
      const [gy, gm, gd] = parsedIso.split('-').map(Number);
      if (isJalali) {
        const [jy, jm] = gregorianToJalali(gy, gm, gd);
        return [jy, jm];
      }
      return [gy, gm];
    }
    if (isJalali) return getCurrentJalaliYM();
    const [gy, gm] = todayIso.split('-').map(Number);
    return [gy, gm];
  }, [parsedIso, isJalali, todayIso]);

  const [viewYear, setViewYear] = useState<number>(initialView[0]);
  const [viewMonth, setViewMonth] = useState<number>(initialView[1]);
  const [draftText, setDraftText] = useState<string>('');

  useEffect(() => {
    setViewYear(initialView[0]);
    setViewMonth(initialView[1]);
  }, [initialView]);

  useEffect(() => {
    if (!parsedIso) {
      setDraftText('');
    } else if (isJalali) {
      setDraftText(formatDigits(isoToJalali(parsedIso), prefs.digits));
    } else {
      setDraftText(parsedIso);
    }
  }, [parsedIso, isJalali, prefs.digits]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const shiftMonth = (delta: number) => {
    let m = viewMonth + delta;
    let y = viewYear;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    setViewYear(y);
    setViewMonth(m);
  };

  const daysCells = useMemo(() => {
    const totalDays = isJalali
      ? jalaliMonthDays(viewYear, viewMonth)
      : gregorianMonthDays(viewYear, viewMonth);

    let firstWeekday = 0;
    if (isJalali) {
      const [gy, gm, gd] = jalaliToGregorian(viewYear, viewMonth, 1);
      firstWeekday = getJalaliWeekdayIndex(gy, gm, gd);
    } else {
      firstWeekday = getGregorianWeekdayIndex(viewYear, viewMonth, 1);
    }

    const cells: Array<{ day: number; iso: string } | null> = [];
    for (let i = 0; i < firstWeekday; i++) cells.push(null);

    for (let d = 1; d <= totalDays; d++) {
      let iso = '';
      if (isJalali) {
        const [gy, gm, gd] = jalaliToGregorian(viewYear, viewMonth, d);
        iso = `${String(gy).padStart(4, '0')}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;
      } else {
        iso = `${String(viewYear).padStart(4, '0')}-${String(viewMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
      cells.push({ day: d, iso });
    }
    return cells;
  }, [isJalali, viewYear, viewMonth]);

  const handleManualBlur = () => {
    const raw = toLatinDigits(draftText.trim());
    if (!raw) {
      if (!required && clearable && parsedIso) onChange('');
      return;
    }
    const iso = jalaliToIso(raw);
    if (iso) {
      onChange(iso);
    } else if (parsedIso) {
      setDraftText(isJalali ? formatDigits(isoToJalali(parsedIso), prefs.digits) : parsedIso);
    } else {
      setDraftText('');
    }
  };

  const monthLabel = isJalali
    ? `${JALALI_MONTHS_FA[viewMonth - 1]} ${formatDigits(viewYear, prefs.digits)}`
    : `${GREGORIAN_MONTHS_EN[viewMonth - 1]} ${viewYear}`;

  const weekdays = isJalali ? JALALI_WEEKDAYS_SHORT_FA : GREGORIAN_WEEKDAYS_SHORT_EN;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div className="flex items-center gap-1">
        <input
          type="text"
          dir="ltr"
          disabled={disabled}
          required={required}
          value={draftText}
          onChange={(e) => {
            const val = e.target.value;
            setDraftText(val);
            const maybe = jalaliToIso(val);
            if (maybe && maybe.length === 10) {
              onChange(maybe);
            }
          }}
          onFocus={() => !disabled && setOpen(true)}
          onBlur={handleManualBlur}
          placeholder={placeholder ?? (isJalali ? '1405/10/07' : '2026-12-28')}
          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono-tabular text-center disabled:opacity-60"
        />
        <button
          type="button"
          disabled={disabled}
          onClick={() => !disabled && setOpen((v) => !v)}
          title={isJalali ? 'انتخاب تاریخ شمسی' : 'Select Date'}
          className="px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 disabled:opacity-50 cursor-pointer"
        >
          {isJalali ? 'تقویم' : 'Cal'}
        </button>
        {showNowButton && !disabled && (
          <button
            type="button"
            onClick={() => {
              onChange(getCurrentTehranDateIso());
              setOpen(false);
            }}
            title={isJalali ? 'درج تاریخ لحظه‌ای امروز (تهران)' : 'Set current Tehran date'}
            className="px-2 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 shrink-0 cursor-pointer"
          >
            {prefs.language === 'en' ? 'Now' : 'هم‌اکنون'}
          </button>
        )}
      </div>

      {open && !disabled && (
        <div
          className="absolute z-50 mt-1.5 w-64 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-3 space-y-2.5"
          style={{ insetInlineStart: 0 }}
        >
          <div className="flex items-center justify-between gap-1 text-xs">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title="ماه قبل"
            >
              ‹
            </button>
            <div className="flex items-center gap-1 font-semibold text-slate-800 dark:text-slate-100">
              <span>{monthLabel}</span>
            </div>
            <button
              type="button"
              onClick={() => shiftMonth(1)}
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title="ماه بعد"
            >
              ›
            </button>
          </div>

          <div className="flex items-center justify-between gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => setViewYear((y) => y - 1)}
              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              سال -۱
            </button>
            <button
              type="button"
              onClick={() => {
                onChange(todayIso);
                setOpen(false);
              }}
              className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-medium cursor-pointer"
            >
              {isJalali ? 'امروز (تهران)' : 'Today'}
            </button>
            <button
              type="button"
              onClick={() => setViewYear((y) => y + 1)}
              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              سال +۱
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-slate-500 dark:text-slate-400">
            {weekdays.map((wd) => (
              <div key={wd} className="py-1">
                {wd}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-xs">
            {daysCells.map((cell, idx) => {
              if (!cell) return <div key={`e_${idx}`} />;
              const isSelected = cell.iso === parsedIso;
              const isToday = cell.iso === todayIso;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  onClick={() => {
                    onChange(cell.iso);
                    setOpen(false);
                  }}
                  className={`py-1.5 rounded-lg font-mono-tabular transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-blue-700 text-white font-semibold'
                      : isToday
                        ? 'border border-blue-500 text-blue-700 dark:text-blue-300 font-semibold'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {formatDigits(cell.day, prefs.digits)}
                </button>
              );
            })}
          </div>

          {clearable && parsedIso && (
            <div className="pt-1 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setDraftText('');
                  setOpen(false);
                }}
                className="text-[11px] text-red-600 dark:text-red-400 hover:underline cursor-pointer"
              >
                پاک کردن تاریخ
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface JalaliDateTimePickerProps {
  value: string;
  onChange: (isoDateTime: string) => void;
  prefs?: UserLocalePrefs;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  clearable?: boolean;
  showNowButton?: boolean;
}

export function JalaliDateTimePicker({
  value,
  onChange,
  prefs = DEFAULT_PREFS,
  disabled = false,
  required = false,
  className = '',
  clearable = true,
  showNowButton = true,
}: JalaliDateTimePickerProps) {
  const { datePart, timePart } = useMemo(() => {
    const clean = toLatinDigits(String(value || '').trim());
    if (!clean) return { datePart: '', timePart: '' };
    const norm = clean.replace(' ', 'T');
    const [dRaw, tRaw] = norm.split('T');
    const dIso = /^\d{4}-\d{2}-\d{2}$/.test(dRaw) ? dRaw : jalaliToIso(dRaw);
    const tMatch = String(tRaw || '').match(/^(\d{2}:\d{2})/);
    return {
      datePart: dIso,
      timePart: tMatch ? tMatch[1] : '',
    };
  }, [value]);

  const handleDateChange = (nextDate: string) => {
    if (!nextDate) {
      onChange('');
      return;
    }
    const hm = timePart || getCurrentTehranTimeHm();
    onChange(`${nextDate}T${hm}`);
  };

  const handleTimeChange = (nextTime: string) => {
    const cleanTime = toLatinDigits(nextTime).slice(0, 5);
    const baseDate = datePart || getCurrentTehranDateIso();
    if (!cleanTime) {
      onChange(datePart ? `${datePart}T00:00` : '');
      return;
    }
    onChange(`${baseDate}T${cleanTime}`);
  };

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      <JalaliDatePicker
        value={datePart}
        onChange={handleDateChange}
        prefs={prefs}
        disabled={disabled}
        required={required}
        clearable={clearable}
        showNowButton={false}
        className="flex-1 min-w-[145px]"
      />
      <input
        type="time"
        dir="ltr"
        disabled={disabled}
        value={timePart}
        onChange={(e) => handleTimeChange(e.target.value)}
        className="w-[96px] px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono-tabular text-center disabled:opacity-60"
      />
      {showNowButton && !disabled && (
        <button
          type="button"
          onClick={() => onChange(getCurrentTehranDateTimeLocal())}
          title="درج تاریخ و ساعت لحظه‌ای تهران"
          className="px-2.5 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 shrink-0 cursor-pointer"
        >
          {prefs.language === 'en' ? 'Now' : 'هم‌اکنون'}
        </button>
      )}
    </div>
  );
}
