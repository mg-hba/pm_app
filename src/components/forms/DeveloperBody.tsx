import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { api, type DbFormatKey } from '../../api/client';
import { DEFAULT_PREFS, formatDateTime, formatDigits, type UserLocalePrefs } from '../../i18n';
import type {
  AppLogEntry,
  DeveloperOverview,
  ImportValidationResult,
  LogGroupItem,
} from '../../types/pm';
import { JalaliDatePicker } from '../JalaliDatePicker';

interface DeveloperBodyProps {
  version: string;
  initialOverview: DeveloperOverview;
  initialLogs?: AppLogEntry[];
  storageInfo?: {
    backend?: string;
    uploads_dir?: string;
    logs_dir?: string;
    backups_dir?: string;
  };
  prefs?: UserLocalePrefs;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
  onCloseSelf: () => void;
}

const TABLE_LABELS_FA: Record<string, string> = {
  asset_level_definitions: 'تعاریف سطوح دارایی',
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
  leave_swaps: 'مرخصی و جایگزینی شیفت',
  personnel_overtime: 'اضافه‌کار پرسنل',
  user_permission_overrides: 'مجوزهای ویژه دسترسی',
  attachments: 'فایل‌های پیوست خارجی',
  custom_field_definitions: 'فیلدهای سفارشی',
  webhooks: 'وب‌هوک‌ها',
  webhook_deliveries: 'لاگ ارسال وب‌هوک',
  api_keys: 'کلیدهای API',
  app_logs: 'لاگ خطاهای سامانه',
  system_versions: 'تاریخچه نسخه‌ها',
};

export function DeveloperBody({
  version,
  initialOverview,
  initialLogs = [],
  storageInfo,
  prefs = DEFAULT_PREFS,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
  onCloseSelf,
}: DeveloperBodyProps) {
  const [tab, setTab] = useState<'database' | 'logs'>('database');
  const [overview, setOverview] = useState<DeveloperOverview>(initialOverview);
  const [selectedScope, setSelectedScope] = useState<string>('all');
  const [importFormat, setImportFormat] = useState<DbFormatKey | ''>('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [validation, setValidation] = useState<ImportValidationResult | null>(null);
  const [wipeScope, setWipeScope] = useState<string>('assets_tree');
  const [preserveDeveloper, setPreserveDeveloper] = useState<boolean>(true);
  const [confirmWipeStep, setConfirmWipeStep] = useState<boolean>(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastBackupFile, setLastBackupFile] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Forensic Logs State
  const [logs, setLogs] = useState<AppLogEntry[]>(initialLogs);
  const [logGroups, setLogGroups] = useState<LogGroupItem[]>([]);
  const [logViewMode, setLogViewMode] = useState<'raw' | 'grouped'>('raw');
  const [logLevel, setLogLevel] = useState<string>('ALL');
  const [logCategory, setLogCategory] = useState<string>('ALL');
  const [logSearch, setLogSearch] = useState<string>('');
  const [logModule, setLogModule] = useState<string>('');
  const [logUsername, setLogUsername] = useState<string>('');
  const [logDateFrom, setLogDateFrom] = useState<string>('');
  const [logDateTo, setLogDateTo] = useState<string>('');
  const [logSignatureFilter, setLogSignatureFilter] = useState<string>('');
  const [selectedLog, setSelectedLog] = useState<AppLogEntry | null>(initialLogs[0] ?? null);

  const reloadOverview = async () => {
    try {
      const fresh = await api.getDeveloperOverview();
      setOverview(fresh);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در دریافت وضعیت دیتابیس');
    }
  };

  const buildLogFilterParams = (sigOverride?: string) => ({
    level: logLevel === 'ALL' ? '' : logLevel,
    category: logCategory === 'ALL' ? '' : logCategory,
    search: logSearch.trim(),
    module: logModule.trim(),
    username: logUsername.trim(),
    error_signature: sigOverride !== undefined ? sigOverride : logSignatureFilter,
    date_from: logDateFrom,
    date_to: logDateTo,
  });

  const reloadLogs = async (modeOverride?: 'raw' | 'grouped', sigOverride?: string) => {
    setBusy('logs_load');
    const mode = modeOverride ?? logViewMode;
    const filters = buildLogFilterParams(sigOverride);
    try {
      if (mode === 'grouped') {
        const res = await api.listDeveloperLogGroups({ ...filters, limit: 100 });
        setLogGroups(res.groups || []);
      } else {
        const res = await api.listDeveloperLogs({ ...filters, limit: 200 });
        setLogs(res.items);
        if (res.items.length > 0) {
          setSelectedLog((prev) => res.items.find((x) => x.id === prev?.id) ?? res.items[0]);
        } else {
          setSelectedLog(null);
        }
      }
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در دریافت لاگ‌ها');
    } finally {
      setBusy(null);
    }
  };

  const handleExportLogs = async (
    format: 'json' | 'csv' | 'txt',
    scope: 'single' | 'filtered' | 'all',
    logId?: number,
  ) => {
    setBusy(`log_export_${scope}_${format}`);
    try {
      const filters = scope === 'filtered' ? buildLogFilterParams() : {};
      await api.exportDeveloperLogs({
        format,
        scope,
        log_id: logId,
        ...filters,
      });
      onNotifySaved(
        `خروجی ${format.toUpperCase()} (${
          scope === 'single' ? `لاگ #${logId}` : scope === 'all' ? 'کل لاگ‌ها' : 'لاگ‌های فیلترشده'
        }) دانلود شد.`,
      );
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در دانلود لاگ‌ها');
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    onRegisterSave(async () => {
      await reloadOverview();
      if (tab === 'logs') await reloadLogs();
      onNotifySaved('وضعیت کنسول توسعه‌دهنده به‌روزرسانی شد.');
    });
    onRegisterCancel(() => {
      onCloseSelf();
    });
  }, [onRegisterSave, onRegisterCancel, onCloseSelf, tab]);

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

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setPendingFile(f);
    setValidation(null);
    if (!f.name.toLowerCase().endsWith('.db') && !f.name.toLowerCase().endsWith('.sqlite')) {
      setBusy('validate');
      try {
        const res = await api.validateDeveloperImport(selectedScope, importFormat, f);
        setValidation(res);
      } catch (err) {
        onNotifyError(err instanceof Error ? err.message : 'خطا در اعتبارسنجی فایل ایمپورت');
      } finally {
        setBusy(null);
      }
    }
  };

  const handleRunDryValidation = async () => {
    if (!pendingFile) return;
    setBusy('validate');
    try {
      const res = await api.validateDeveloperImport(selectedScope, importFormat, pendingFile);
      setValidation(res);
      onNotifySaved(
        `اعتبارسنجی انجام شد: ${res.summary.total_insert} درج جدید، ${res.summary.total_update} به‌روزرسانی، ${res.summary.total_errors} خطا.`,
      );
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در اعتبارسنجی فایل');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingFile) return;
    setBusy('import');
    try {
      const res = await api.importDeveloperPackage(selectedScope, importFormat, pendingFile);
      const fname = pendingFile.name;
      setPendingFile(null);
      setValidation(null);
      await reloadOverview();
      onDataMutated();
      onNotifySaved(res.message || `ورود اطلاعات از فایل «${fname}» با موفقیت انجام شد.`);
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

  const handleBackupNow = async () => {
    setBusy('backup_now');
    try {
      const res = await api.backupDeveloperNow();
      const names = res.files.map((f) => f.filename).join(' | ');
      setLastBackupFile(names);
      onNotifySaved(`پشتیبان آنی روی دیسک خارجی ذخیره شد (${res.files.length} فایل).`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در تهیه بکاپ آنی');
    } finally {
      setBusy(null);
    }
  };

  const handleMigrateToPostgres = async () => {
    setBusy('migrate_pg');
    try {
      const res = await api.migrateSqliteToPostgres();
      await reloadOverview();
      onDataMutated();
      onNotifySaved(res.message || 'مهاجرت داده‌ها از SQLite به PostgreSQL انجام شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در مهاجرت به PostgreSQL');
    } finally {
      setBusy(null);
    }
  };

  const handleClearLogs = async (days: number) => {
    setBusy('clear_logs');
    try {
      const res = await api.clearDeveloperLogs(days);
      await reloadLogs();
      onNotifySaved(`${res.deleted} رکورد لاگ پاک‌سازی شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در پاک‌سازی لاگ‌ها');
    } finally {
      setBusy(null);
    }
  };

  const isPostgres = overview.backend === 'postgres';

  return (
    <div className="space-y-4 text-xs">
      {/* Top Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab('database')}
            className={`px-3.5 py-2 rounded-lg font-semibold cursor-pointer transition-colors ${
              tab === 'database'
                ? 'bg-blue-700 text-white'
                : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
            }`}
          >
            مدیریت پایگاه‌داده (PostgreSQL / SQLite) و ۵ فرمت
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('logs');
              void reloadLogs();
            }}
            className={`px-3.5 py-2 rounded-lg font-semibold cursor-pointer transition-colors ${
              tab === 'logs'
                ? 'bg-blue-700 text-white'
                : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
            }`}
          >
            کنسول لاگ خطاها و ردپای کد ({logs.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-1 rounded-md font-mono-tabular font-semibold ${
              isPostgres
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900'
            }`}
          >
            {isPostgres ? 'PostgreSQL (Active)' : 'SQLite Offline Mode'}
          </span>
        </div>
      </div>

      {tab === 'database' && (
        <div className="space-y-5">
          {/* External Database Location & Overview */}
          <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/20 p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  کنسول انحصاری توسعه‌دهنده — پایگاه‌داده و فایل‌سیستم خارجی
                </h3>
                <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                  موتور فعال: <strong>{isPostgres ? 'PostgreSQL' : 'SQLite'}</strong> · فایل‌های پیوست و بکاپ‌ها در پوشه
                  خارجی و ایمن بیرون از سورس ذخیره می‌شوند.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleBackupNow()}
                  className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer disabled:opacity-60"
                >
                  {busy === 'backup_now' ? 'در حال بکاپ...' : 'بکاپ آنی روی دیسک خارجی'}
                </button>
                {isPostgres && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleMigrateToPostgres()}
                    className="px-3 py-1.5 rounded-lg border border-blue-600 text-blue-700 dark:text-blue-300 bg-white dark:bg-slate-900 hover:bg-blue-50 cursor-pointer disabled:opacity-60"
                  >
                    {busy === 'migrate_pg' ? 'در حال انتقال...' : 'مهاجرت داده‌ها از SQLite به PostgreSQL'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void reloadOverview()}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  بروزرسانی آمار جداول
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">موتور و میزبان</div>
                <div className="font-mono-tabular text-[11px] text-slate-800 dark:text-slate-200 mt-1 break-all" dir="ltr">
                  {isPostgres ? `${overview.postgres_host || 'cloudsql'} / ${overview.postgres_db || 'pg'}` : overview.db_filename}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">مسیر ذخیره خارجی / حجم</div>
                <div className="font-mono-tabular text-[11px] text-slate-800 dark:text-slate-200 mt-1 break-all" dir="ltr">
                  {overview.db_path} ({overview.size_kb} KB)
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">پوشه فایل‌ها / لاگ‌ها</div>
                <div className="font-mono-tabular text-[11px] text-slate-800 dark:text-slate-200 mt-1 break-all" dir="ltr">
                  {storageInfo?.uploads_dir || 'storage/uploads'} · {storageInfo?.backend || 'disk'}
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

          {/* Multi-Format Export / Import Console with Dry-Run Validation */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  خروجی و ایمپورت کامل/تفکیک‌شده (۵ فرمت + اعتبارسنجی Dry-Run)
                </h4>
                <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                  خروجی اکسل چندشیتی شامل شیت رابطه‌ای <span className="font-mono-tabular">bom_relational</span> و حفظ
                  تمام کلیدهای ارتباطی بین دارایی، کارگاه، اپراتور، خرابی و قطعات است.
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

            {/* Import Picker + Dry-Run Validation + Upsert Apply */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-slate-600 dark:text-slate-300">
                  ورود / بازیابی با پیش‌بررسی (Validate First → Upsert Valid Rows):
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".db,.sqlite,.sqlite3,.sql,.xlsx,.csv,.json"
                  onChange={(e) => void handleFileChange(e)}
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
                <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-amber-900 dark:text-amber-200">
                      فایل <span className="font-mono-tabular font-semibold">{pendingFile.name}</span> انتخاب شد.
                      {validation && (
                        <span className="mr-2 font-mono-tabular">
                          (درج: {validation.summary.total_insert} · به‌روزرسانی: {validation.summary.total_update} · خطا:{' '}
                          {validation.summary.total_errors})
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleRunDryValidation()}
                        className="px-3 py-1.5 rounded-lg border border-blue-600 text-blue-700 dark:text-blue-300 bg-white dark:bg-slate-900 font-medium cursor-pointer disabled:opacity-60"
                      >
                        {busy === 'validate' ? 'در حال بررسی...' : 'اعتبارسنجی مجدد (Dry-Run)'}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleConfirmImport()}
                        className="px-3.5 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {busy === 'import' ? 'در حال ورود اطلاعات...' : 'تایید و اجرای ایمپورت (Upsert)'}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          setPendingFile(null);
                          setValidation(null);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>

                  {validation && validation.errors.length > 0 && (
                    <div className="max-h-40 overflow-y-auto rounded border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 p-2 space-y-1">
                      {validation.errors.slice(0, 50).map((err, i) => (
                        <div key={i} className="text-[11px] font-mono-tabular text-red-700 dark:text-red-300">
                          [{err.table} · ردیف {err.row} · {err.field}] {err.message}
                        </div>
                      ))}
                    </div>
                  )}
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
                  پیش از هر پاک‌سازی، نسخه پشتیبان ایمنی در پوشه بکاپ خارجی ذخیره می‌شود.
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
              آمار زنده جداول پایگاه‌داده ({isPostgres ? 'PostgreSQL' : 'SQLite'})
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
      )}

      {tab === 'logs' && (
        <div className="space-y-4">
          {/* Multi-Dimensional Filter + View Mode + Batch Export Toolbar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setLogViewMode('raw');
                    void reloadLogs('raw');
                  }}
                  className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                    logViewMode === 'raw'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  نمایش خطی لاگ‌ها ({formatDigits(logs.length, prefs.digits)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLogViewMode('grouped');
                    void reloadLogs('grouped');
                  }}
                  className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                    logViewMode === 'grouped'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  گروه‌بندی بر اساس خطا ({formatDigits(logGroups.length, prefs.digits)})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleClearLogs(7)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  پاک کردن بیش از ۷ روز
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleClearLogs(0)}
                  className="px-2.5 py-1.5 rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 cursor-pointer"
                >
                  پاک‌سازی کامل لاگ‌ها
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 items-end">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-500">سطح خطا</span>
                <select
                  value={logLevel}
                  onChange={(e) => setLogLevel(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="ALL">همه سطوح</option>
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="ERROR">ERROR</option>
                  <option value="WARNING">WARNING</option>
                  <option value="INFO">INFO</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-500">دسته</span>
                <select
                  value={logCategory}
                  onChange={(e) => setLogCategory(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="ALL">همه دسته‌ها</option>
                  <option value="runtime">runtime</option>
                  <option value="api">api</option>
                  <option value="database">database</option>
                  <option value="auth">auth</option>
                  <option value="webhook">webhook</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-500">ماژول / فایل</span>
                <input
                  type="text"
                  value={logModule}
                  onChange={(e) => setLogModule(e.target.value)}
                  placeholder="مثلاً: personnel_repo"
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-500">کاربر / اکشن</span>
                <input
                  type="text"
                  value={logUsername}
                  onChange={(e) => setLogUsername(e.target.value)}
                  placeholder="نام کاربری..."
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>

              <div className="space-y-1">
                <span className="text-[11px] text-slate-500 block">از تاریخ (شمسی)</span>
                <JalaliDatePicker value={logDateFrom} onChange={setLogDateFrom} prefs={prefs} clearable />
              </div>

              <div className="space-y-1">
                <span className="text-[11px] text-slate-500 block">تا تاریخ (شمسی)</span>
                <JalaliDatePicker value={logDateTo} onChange={setLogDateTo} prefs={prefs} clearable />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="جستجو در پیام، مسیر فایل، تابع، امضای خطا یا پارامتر..."
                  className="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                {logSignatureFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setLogSignatureFilter('');
                      void reloadLogs('raw', '');
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 font-mono-tabular text-[11px] cursor-pointer"
                  >
                    فیلتر امضا: {logSignatureFilter} ×
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void reloadLogs()}
                  className="px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                >
                  اعمال فیلتر / بروزرسانی
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-500">دانلود دسته‌ای (فیلترشده):</span>
                {(['json', 'csv', 'txt'] as const).map((fmt) => (
                  <button
                    key={`filt-${fmt}`}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleExportLogs(fmt, 'filtered')}
                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:border-blue-600 font-mono-tabular cursor-pointer"
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
                <span className="text-slate-400 mx-1">|</span>
                <span className="text-slate-500">همه لاگ‌ها (عمومی):</span>
                {(['json', 'csv', 'txt'] as const).map((fmt) => (
                  <button
                    key={`all-${fmt}`}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleExportLogs(fmt, 'all')}
                    className="px-2 py-1 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-mono-tabular cursor-pointer"
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {logViewMode === 'grouped' ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 text-right font-medium">سطح / تعداد تکرار</th>
                    <th className="py-2.5 px-3 text-right font-medium">خطای گروه‌بندی‌شده</th>
                    <th className="py-2.5 px-3 text-right font-medium">محل کد و اکشن</th>
                    <th className="py-2.5 px-3 text-right font-medium">کاربران / آخرین رخداد</th>
                    <th className="py-2.5 px-3 text-center font-medium">بررسی</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {logGroups.map((g) => (
                    <tr key={g.error_signature} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div
                          className={
                            g.level === 'CRITICAL' || g.level === 'ERROR'
                              ? 'text-red-700 dark:text-red-400 font-bold'
                              : g.level === 'WARNING'
                                ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                : 'text-blue-700 dark:text-blue-400'
                          }
                        >
                          {g.level}
                        </div>
                        <div className="font-mono-tabular font-bold text-slate-800 dark:text-slate-200">
                          {formatDigits(g.occurrences, prefs.digits)} بار
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                          {g.sample_message}
                        </div>
                        <div className="text-[10px] font-mono-tabular text-slate-400" dir="ltr">
                          sig: {g.error_signature} · [{g.category}]
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-[11px] text-slate-600 dark:text-slate-300" dir="ltr">
                        <div>
                          {g.file_path || g.module || '—'}:{g.line_number}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {g.function_name} {g.action_name ? `(${g.action_name})` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-[11px]">
                        <div className="text-slate-600 dark:text-slate-300 truncate max-w-[160px]">
                          {g.affected_users?.length ? g.affected_users.join('، ') : 'سیستمی'}
                        </div>
                        <div className="font-mono-tabular text-slate-400">
                          {formatDateTime(g.last_seen, prefs, true)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setLogSignatureFilter(g.error_signature);
                            setLogViewMode('raw');
                            void reloadLogs('raw', g.error_signature);
                          }}
                          className="px-2.5 py-1 rounded border border-blue-600 text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
                        >
                          مشاهده موارد
                        </button>
                      </td>
                    </tr>
                  ))}
                  {logGroups.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-500">
                        گروه خطایی با فیلتر انتخاب‌شده یافت نشد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="max-h-[480px] overflow-y-auto overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                        <th className="py-2 px-3 text-right font-medium">سطح / زمان (شمسی)</th>
                        <th className="py-2 px-3 text-right font-medium">پیام خطا و کاربر</th>
                        <th className="py-2 px-3 text-left font-medium">فایل و خط</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {logs.map((entry) => {
                        const active = selectedLog?.id === entry.id;
                        const levelTone =
                          entry.level === 'CRITICAL' || entry.level === 'ERROR'
                            ? 'text-red-700 dark:text-red-400 font-bold'
                            : entry.level === 'WARNING'
                              ? 'text-amber-700 dark:text-amber-400 font-semibold'
                              : 'text-blue-700 dark:text-blue-400';
                        return (
                          <tr
                            key={entry.id}
                            onClick={() => setSelectedLog(entry)}
                            className={`cursor-pointer ${
                              active
                                ? 'bg-blue-50/70 dark:bg-blue-950/30'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="py-2 px-3 whitespace-nowrap">
                              <div className={levelTone}>{entry.level}</div>
                              <div className="text-[10px] font-mono-tabular text-slate-400">
                                {formatDateTime(entry.created_at, prefs, true)}
                              </div>
                            </td>
                            <td className="py-2 px-3">
                              <div className="font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                                {entry.message}
                              </div>
                              <div className="text-[10px] font-mono-tabular text-slate-400">
                                [{entry.category}] {entry.username || `u:${entry.user_id ?? 'anon'}`} ·{' '}
                                {entry.action_name || `${entry.request_method} ${entry.request_path}`}
                              </div>
                            </td>
                            <td
                              className="py-2 px-3 text-left font-mono-tabular text-[11px] text-slate-500 whitespace-nowrap"
                              dir="ltr"
                            >
                              {entry.file_path ? `${entry.file_path}:${entry.line_number}` : entry.module || '—'}
                            </td>
                          </tr>
                        );
                      })}
                      {logs.length === 0 && (
                        <tr>
                          <td colSpan={3} className="py-10 text-center text-slate-500">
                            لاگی با فیلتر انتخاب‌شده یافت نشد.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    جزئیات جرم‌شناسی خطا (Forensic Inspector)
                  </span>
                  {selectedLog && (
                    <div className="flex items-center gap-1 text-[10px]">
                      <span className="text-slate-400">دانلود تکی:</span>
                      {(['json', 'csv', 'txt'] as const).map((fmt) => (
                        <button
                          key={`single-${fmt}`}
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void handleExportLogs(fmt, 'single', selectedLog.id)}
                          className="px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 font-mono-tabular hover:border-blue-600 cursor-pointer"
                        >
                          {fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {selectedLog ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
                      <div>
                        <span className="text-slate-400">سطح / دسته:</span>{' '}
                        <strong className="font-mono-tabular">
                          {selectedLog.level} · {selectedLog.category}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">زمان:</span>{' '}
                        <strong className="font-mono-tabular">
                          {formatDateTime(selectedLog.created_at, prefs, true)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">کاربر:</span>{' '}
                        <strong className="font-mono-tabular">
                          {selectedLog.username || '—'} (#{selectedLog.user_id ?? 'anon'} ·{' '}
                          {selectedLog.session_prefix || '—'})
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">اکشن:</span>{' '}
                        <strong className="font-mono-tabular" dir="ltr">
                          {selectedLog.action_name || `${selectedLog.request_method} ${selectedLog.request_path}`}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">تابع:</span>{' '}
                        <strong className="font-mono-tabular" dir="ltr">
                          {selectedLog.function_name || '—'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-400">امضای خطا:</span>{' '}
                        <strong className="font-mono-tabular" dir="ltr">
                          {selectedLog.error_signature || '—'}
                        </strong>
                      </div>
                      <div className="col-span-2 font-mono-tabular break-all" dir="ltr">
                        <span className="text-slate-400">File: </span>
                        {selectedLog.file_path || selectedLog.module || '—'}:{selectedLog.line_number}
                      </div>
                      {selectedLog.client_context && (
                        <div className="col-span-2 font-mono-tabular break-all text-[10px] text-slate-500" dir="ltr">
                          <span className="text-slate-400">Client: </span>
                          {selectedLog.client_context}
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="text-[11px] font-medium text-slate-500 mb-1">پیام خطا:</div>
                      <div className="p-2 rounded bg-red-50/50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/50 text-red-900 dark:text-red-200 break-words">
                        {selectedLog.message}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] font-medium text-slate-500 mb-1">
                        پارامترها (پاک‌سازی‌شده از اسرار):
                      </div>
                      <pre
                        dir="ltr"
                        className="p-2 rounded bg-slate-950 text-slate-200 text-[11px] font-mono-tabular overflow-x-auto max-h-28"
                      >
                        {JSON.stringify(selectedLog.params || {}, null, 2)}
                      </pre>
                    </div>

                    {selectedLog.traceback_text && (
                      <div>
                        <div className="text-[11px] font-medium text-slate-500 mb-1">ردپای پشته (Stack Traceback):</div>
                        <pre
                          dir="ltr"
                          className="p-2.5 rounded bg-slate-950 text-amber-200 text-[11px] font-mono-tabular overflow-x-auto max-h-48 whitespace-pre-wrap"
                        >
                          {selectedLog.traceback_text}
                        </pre>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="py-12 text-center text-slate-500">یک لاگ را از لیست انتخاب کنید.</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
