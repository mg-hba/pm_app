import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { api, type DbFormatKey } from '../../api/client';
import type { DeveloperOverview } from '../../types/pm';

interface DeveloperBodyProps {
  version: string;
  initialOverview: DeveloperOverview;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
  onCloseSelf: () => void;
}

const TABLE_LABELS_FA: Record<string, string> = {
  equipment_types: 'انواع تجهیزات',
  assets_tree: 'درخت دارایی‌ها',
  part_categories: 'دسته‌بندی قطعات',
  spare_parts: 'انبار قطعات یدکی',
  action_templates: 'اقدامات پیش‌فرض',
  pm_schedules: 'برنامه‌های PM',
  work_orders: 'دستور کارها',
  em_logs: 'توقفات اضطراری (EM)',
  org_roles: 'سمت‌های سازمانی',
  org_units: 'واحدهای سازمانی',
  shifts: 'شیفت‌های پایه',
  shift_types: 'سیستم‌های شیفت',
  shift_codes: 'کدهای شیفت',
  shift_rotation_entries: 'جدول چرخه شیفت',
  personnel: 'پرسنل و کاربران',
  asset_responsibilities: 'مسئولیت دارایی‌ها',
  work_reports: 'گزارش‌های کار',
  notifications: 'اعلان‌های خرابی',
};

export function DeveloperBody({
  version,
  initialOverview,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
  onCloseSelf,
}: DeveloperBodyProps) {
  const [overview, setOverview] = useState<DeveloperOverview>(initialOverview);
  const [selectedScope, setSelectedScope] = useState<string>('all');
  const [importFormat, setImportFormat] = useState<DbFormatKey | ''>('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [wipeScope, setWipeScope] = useState<string>('assets_tree');
  const [preserveDeveloper, setPreserveDeveloper] = useState<boolean>(true);
  const [confirmWipeStep, setConfirmWipeStep] = useState<boolean>(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastBackupFile, setLastBackupFile] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const reloadOverview = async () => {
    try {
      const fresh = await api.getDeveloperOverview();
      setOverview(fresh);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در دریافت وضعیت دیتابیس');
    }
  };

  useEffect(() => {
    onRegisterSave(async () => {
      await reloadOverview();
      onNotifySaved('وضعیت پایگاه‌داده به‌روزرسانی شد.');
    });
    onRegisterCancel(() => {
      onCloseSelf();
    });
  }, [onRegisterSave, onRegisterCancel, onCloseSelf]);

  const handleExport = async (fmt: DbFormatKey) => {
    setBusy(`export_${fmt}`);
    try {
      await api.exportDeveloperPackage(selectedScope, fmt, version);
      const scopeLabel =
        selectedScope === 'all'
          ? 'کل پایگاه‌داده'
          : overview.sections.find((s) => s.key === selectedScope)?.label ?? selectedScope;
      onNotifySaved(`خروجی ${fmt.toUpperCase()} برای «${scopeLabel}» با موفقیت دانلود شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در تهیه خروجی پایگاه‌داده');
    } finally {
      setBusy(null);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setPendingFile(f);
  };

  const handleConfirmImport = async () => {
    if (!pendingFile) return;
    setBusy('import');
    try {
      const res = await api.importDeveloperPackage(selectedScope, importFormat, pendingFile);
      setPendingFile(null);
      await reloadOverview();
      onDataMutated();
      onNotifySaved(
        res.message ||
          `ورود اطلاعات از فایل «${pendingFile.name}» با موفقیت انجام شد (پشتیبان ایمنی قبل از جایگزینی ذخیره شد).`,
      );
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ورود فایل به پایگاه‌داده');
    } finally {
      setBusy(null);
    }
  };

  const handleExecuteWipe = async () => {
    setBusy('wipe');
    try {
      const res = await api.wipeDeveloperDatabase(wipeScope, preserveDeveloper);
      setConfirmWipeStep(false);
      setLastBackupFile(res.backup_file);
      await reloadOverview();
      onDataMutated();
      onNotifySaved(
        `پاک‌سازی دامنه «${wipeScope === 'all' ? 'کل پایگاه‌داده' : wipeScope}» انجام شد. بکاپ ایمنی: ${res.backup_file}`,
      );
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در پاک‌سازی پایگاه‌داده');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5 text-xs">
      {/* External Database Location & Overview */}
      <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/20 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              کنسول انحصاری توسعه‌دهنده — مدیریت و ایمن‌سازی پایگاه‌داده
            </h3>
            <p className="text-slate-600 dark:text-slate-300 mt-0.5">
              دیتابیس در پوشه مستقل بیرون از مسیر کد برنامه نگهداری می‌شود تا در آپدیت‌های بعدی اطلاعات پاک نشوند.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void reloadOverview()}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            بروزرسانی آمار جداول
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">مسیر خارجی پایگاه‌داده</div>
            <div className="font-mono-tabular text-[11px] text-slate-800 dark:text-slate-200 mt-1 break-all" dir="ltr">
              {overview.db_path}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">نام فایل و حجم فعلی</div>
            <div className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100 mt-1">
              {overview.db_filename} · {overview.size_kb} KB
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">کل رکوردهای عملیاتی</div>
            <div className="font-mono-tabular font-semibold text-blue-700 dark:text-blue-400 mt-1">
              {Object.values(overview.table_counts).reduce((a, b) => a + b, 0)} رکورد در{' '}
              {Object.keys(overview.table_counts).length} جدول
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Format Export / Import Console (5 Formats) */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              کپی، خروجی و ایمپورت پایگاه‌داده (۵ فرمت استاندارد)
            </h4>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              امکان دریافت یا ورود کل دیتابیس یا هر بخش به‌صورت جداگانه در فرمت‌های SQLite (.db)، SQL، Excel (.xlsx)، CSV و JSON
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="font-medium text-slate-700 dark:text-slate-200">۱. انتخاب محدوده خروجی / ایمپورت:</span>
            <select
              value={selectedScope}
              onChange={(e) => setSelectedScope(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="all">کل پایگاه‌داده (تمامی بخش‌ها و جداول)</option>
              {overview.sections.map((sec) => (
                <option key={sec.key} value={sec.key}>
                  فقط بخش: {sec.label} ({sec.row_count} ردیف)
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-slate-700 dark:text-slate-200">۲. فرمت فایل برای ایمپورت (تشخیص خودکار یا دستی):</span>
            <select
              value={importFormat}
              onChange={(e) => setImportFormat(e.target.value as DbFormatKey | '')}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="">تشخیص خودکار بر اساس پسوند فایل</option>
              {overview.formats.map((fmt) => (
                <option key={fmt.key} value={fmt.key}>
                  {fmt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* 5 Export Buttons */}
        <div className="space-y-1.5">
          <div className="font-medium text-slate-700 dark:text-slate-200">دریافت کپی / خروجی (Export):</div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {overview.formats.map((fmt) => (
              <button
                key={fmt.key}
                type="button"
                disabled={busy !== null}
                onClick={() => void handleExport(fmt.key)}
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-blue-50 dark:hover:bg-blue-950/40 hover:border-blue-600 font-medium text-slate-800 dark:text-slate-100 cursor-pointer disabled:opacity-60"
              >
                {busy === `export_${fmt.key}` ? 'در حال تولید...' : `خروجی ${fmt.ext.toUpperCase()}`}
              </button>
            ))}
          </div>
        </div>

        {/* Import Picker + Inline Two-Step Confirmation */}
        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-slate-600 dark:text-slate-300">
              ورود / بازیابی اطلاعات از فایل (.db, .sql, .xlsx, .csv, .json):
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".db,.sqlite,.sqlite3,.sql,.xlsx,.csv,.json"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer disabled:opacity-60"
            >
              انتخاب فایل برای ایمپورت به «{selectedScope === 'all' ? 'کل دیتابیس' : selectedScope}»
            </button>
          </div>

          {pendingFile && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-amber-900 dark:text-amber-200">
                فایل <span className="font-mono-tabular font-semibold">{pendingFile.name}</span> انتخاب شد. پیش از اعمال،
                نسخه پشتیبان ایمنی (.bak.db) ذخیره می‌شود.
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy === 'import'}
                  onClick={() => void handleConfirmImport()}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold cursor-pointer disabled:opacity-60"
                >
                  {busy === 'import' ? 'در حال ورود اطلاعات...' : 'تایید و اجرای ایمپورت'}
                </button>
                <button
                  type="button"
                  disabled={busy === 'import'}
                  onClick={() => setPendingFile(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
                >
                  انصراف
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Selective or Full Database Wipe */}
      <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-red-700 dark:text-red-400">
              پاک‌سازی انتخابی یا کامل جداول پایگاه‌داده (با بکاپ ایمنی خودکار)
            </h4>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              پیش از هر پاک‌سازی، فایل پشتیبان .bak.db در پوشه دیتابیس ذخیره می‌شود تا امکان بازیابی وجود داشته باشد.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <label className="block space-y-1">
            <span>بخش / محدوده پاک‌سازی:</span>
            <select
              value={wipeScope}
              onChange={(e) => {
                setWipeScope(e.target.value);
                setConfirmWipeStep(false);
              }}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {overview.sections.map((sec) => (
                <option key={sec.key} value={sec.key}>
                  پاک‌سازی بخش: {sec.label} ({sec.row_count})
                </option>
              ))}
              <option value="all">پاک‌سازی کامل داده‌های عملیاتی کل دیتابیس</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-2 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={preserveDeveloper}
              onChange={(e) => setPreserveDeveloper(e.target.checked)}
            />
            <span>حفظ حساب اصلی توسعه‌دهنده و تاریخچه نسخه‌ها</span>
          </label>

          <div className="flex justify-end">
            {!confirmWipeStep ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmWipeStep(true)}
                className="px-4 py-2 rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 font-semibold cursor-pointer"
              >
                شروع پاک‌سازی انتخاب‌شده
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy === 'wipe'}
                  onClick={() => void handleExecuteWipe()}
                  className="px-3.5 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white font-semibold cursor-pointer disabled:opacity-60"
                >
                  {busy === 'wipe' ? 'در حال پاک‌سازی...' : 'تایید نهایی پاک‌سازی'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmWipeStep(false)}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  انصراف
                </button>
              </div>
            )}
          </div>
        </div>

        {lastBackupFile && (
          <div className="text-[11px] font-mono-tabular text-emerald-700 dark:text-emerald-400">
            آخرین فایل پشتیبان ایمنی ذخیره‌شده: {lastBackupFile}
          </div>
        )}
      </div>

      {/* Live Table Row Counts Matrix */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
        <div className="font-semibold text-slate-800 dark:text-slate-100">
          آمار زنده جداول پایگاه‌داده SQLite
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {Object.entries(overview.table_counts).map(([tbl, count]) => (
            <div
              key={tbl}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2"
            >
              <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                {TABLE_LABELS_FA[tbl] ?? tbl}
              </div>
              <div className="font-mono-tabular font-bold text-slate-900 dark:text-slate-100 mt-0.5">{count}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
