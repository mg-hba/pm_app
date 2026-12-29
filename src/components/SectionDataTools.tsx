import { useRef, useState, type ChangeEvent } from 'react';
import { api, type DbFormatKey } from '../api/client';
import { canUserDo } from '../i18n';
import type { ImportValidationResult, PersonnelMember } from '../types/pm';

interface SectionDataToolsProps {
  sectionKey: string;
  moduleKey: string;
  currentUser: PersonnelMember | null;
  version?: string;
  title?: string;
  formats?: DbFormatKey[];
  onImported?: () => void;
  onNotifySaved?: (msg: string) => void;
  onNotifyError?: (msg: string) => void;
}

const FORMAT_LABELS: Record<DbFormatKey, string> = {
  xlsx: 'Excel (.xlsx)',
  csv: 'CSV (.csv)',
  json: 'JSON (.json)',
  sql: 'SQL (.sql)',
  db: 'SQLite (.db)',
};

export function SectionDataTools({
  sectionKey,
  moduleKey,
  currentUser,
  version = '0.0.0.4.3',
  title = 'خروجی و ایمپورت تفکیک‌شده با اعتبارسنجی',
  formats = ['xlsx', 'csv', 'json'],
  onImported,
  onNotifySaved,
  onNotifyError,
}: SectionDataToolsProps) {
  const canExport = canUserDo(currentUser, moduleKey, 'export');
  const canImport = canUserDo(currentUser, moduleKey, 'import');

  const [busy, setBusy] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [validation, setValidation] = useState<ImportValidationResult | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  if (!canExport && !canImport) {
    return null;
  }

  const handleExport = async (fmt: DbFormatKey) => {
    setBusy(`export_${fmt}`);
    try {
      await api.exportSectionPackage(sectionKey, fmt, version);
      onNotifySaved?.(`خروجی ${FORMAT_LABELS[fmt]} با موفقیت دریافت شد.`);
    } catch (err) {
      onNotifyError?.(err instanceof Error ? err.message : 'خطا در تهیه خروجی');
    } finally {
      setBusy(null);
    }
  };

  const handleFilePicked = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setSelectedFile(f);
    setValidation(null);
    setBusy('validate');
    try {
      const res = await api.validateImportPackage(sectionKey, '', f);
      setValidation(res);
    } catch (err) {
      onNotifyError?.(err instanceof Error ? err.message : 'خطا در اعتبارسنجی فایل');
    } finally {
      setBusy(null);
    }
  };

  const handleApplyUpsert = async () => {
    if (!selectedFile) return;
    setBusy('apply');
    try {
      const res = await api.applyImportPackage(sectionKey, '', selectedFile);
      const countSummary = Object.entries(res.counts || {})
        .map(([k, v]) => `${k}: ${v}`)
        .join(' · ');
      onNotifySaved?.(`ایمپورت انجام شد (${countSummary || 'به‌روزرسانی موفق'})`);
      setSelectedFile(null);
      setValidation(null);
      onImported?.();
    } catch (err) {
      onNotifyError?.(err instanceof Error ? err.message : 'خطا در اجرای ایمپورت');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-slate-700 dark:text-slate-200">{title}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {canExport &&
            formats.map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={busy !== null}
                onClick={() => void handleExport(fmt)}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-blue-50 dark:hover:bg-blue-950/40 text-slate-700 dark:text-slate-200 font-medium cursor-pointer disabled:opacity-50"
              >
                {busy === `export_${fmt}` ? '...' : FORMAT_LABELS[fmt]}
              </button>
            ))}

          {canImport && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.csv,.json,.sql,.db,.sqlite"
                onChange={(e) => void handleFilePicked(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => fileRef.current?.click()}
                className="px-2.5 py-1 rounded-lg bg-slate-800 dark:bg-slate-100 text-white dark:text-slate-900 font-medium hover:opacity-90 cursor-pointer disabled:opacity-50"
              >
                {busy === 'validate' ? 'در حال اعتبارسنجی...' : 'انتخاب فایل برای ایمپورت (Dry-Run)'}
              </button>
            </>
          )}
        </div>
      </div>

      {validation && selectedFile && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-semibold text-slate-900 dark:text-slate-100">{selectedFile.name}</span>
              <span className="mx-2 text-slate-400">·</span>
              <span className="text-emerald-700 dark:text-emerald-400 font-mono-tabular">
                درج جدید: {validation.summary.total_insert}
              </span>
              <span className="mx-2 text-slate-400">·</span>
              <span className="text-blue-700 dark:text-blue-400 font-mono-tabular">
                به‌روزرسانی: {validation.summary.total_update}
              </span>
              <span className="mx-2 text-slate-400">·</span>
              <span
                className={`font-mono-tabular ${
                  validation.summary.total_errors > 0
                    ? 'text-red-700 dark:text-red-400 font-semibold'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                خطاها: {validation.summary.total_errors}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedFile(null);
                  setValidation(null);
                }}
                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={busy !== null || (validation.summary.total_insert === 0 && validation.summary.total_update === 0)}
                onClick={() => void handleApplyUpsert()}
                className="px-3 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white font-semibold disabled:opacity-50 cursor-pointer"
              >
                {busy === 'apply'
                  ? 'در حال اعمال...'
                  : validation.summary.total_errors > 0
                    ? 'اعمال ردیف‌های معتبر (Upsert)'
                    : 'تایید و اعمال نهایی'}
              </button>
            </div>
          </div>

          {validation.errors.length > 0 && (
            <div className="max-h-40 overflow-y-auto border border-red-200 dark:border-red-900/60 rounded bg-red-50/40 dark:bg-red-950/20 p-2 space-y-1">
              {validation.errors.slice(0, 40).map((err, idx) => (
                <div key={idx} className="text-[11px] text-red-700 dark:text-red-300 font-mono-tabular">
                  [{err.table} · ردیف {err.row} · {err.field}] {err.message}
                </div>
              ))}
              {validation.errors.length > 40 && (
                <div className="text-[11px] text-red-600">و {validation.errors.length - 40} خطای دیگر...</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
