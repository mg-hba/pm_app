import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import type {
  AssetNode,
  ConsumedPartRef,
  EmLog,
  FormId,
  NotificationItem,
  PersonnelMember,
  SparePart,
  WorkOrder,
  WorkReportItem,
} from '../../types/pm';
import { canUserDo, DEFAULT_PREFS, formatDateTime, formatDigits, type UserLocalePrefs } from '../../i18n';
import { getCurrentTehranDateTimeLocal } from '../../utils/jalali';
import { JalaliDateTimePicker } from '../JalaliDatePicker';
import { SectionActionFooter } from '../SectionActionFooter';
import { SectionDataTools } from '../SectionDataTools';
import { TreeBrowser } from '../TreeBrowser';

interface WorkReportsBodyProps {
  initialReports: WorkReportItem[];
  initialEmLogs: EmLog[];
  initialWorkOrders?: WorkOrder[];
  initialNotifications: NotificationItem[];
  initialUnreadCount?: number;
  assets: AssetNode[];
  assetsTree?: AssetNode[];
  personnel?: PersonnelMember[];
  spareParts?: SparePart[];
  currentUser?: PersonnelMember | null;
  disciplines?: string[];
  hidePartsDetail?: boolean;
  initialTab?: string;
  prefs?: UserLocalePrefs;
  onOpenRelatedForm?: (formId: FormId, params?: Record<string, string | number>) => void;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

function buildAssetsTreeFromFlat(flat: AssetNode[]): AssetNode[] {
  const byId: Record<number, AssetNode> = {};
  const roots: AssetNode[] = [];
  for (const n of flat) byId[n.id] = { ...n, children: [] };
  for (const n of flat) {
    if (n.parent_id && byId[n.parent_id]) byId[n.parent_id].children!.push(byId[n.id]);
    else roots.push(byId[n.id]);
  }
  return roots;
}

const REPORT_TYPE_LABELS: Record<string, string> = {
  EM: 'رفع خرابی اضطراری (EM)',
  PM: 'نگهداری پیشگیرانه (PM)',
  CM: 'تعمیرات اصلاحی (CM)',
  INSPECTION: 'بازرسی فنی',
};

export function WorkReportsBody({
  initialReports,
  initialEmLogs,
  initialNotifications,
  assets,
  assetsTree: propAssetsTree,
  spareParts = [],
  currentUser = null,
  disciplines = ['برقی', 'مکانیکی', 'هیدرولیک', 'ابزار دقیق', 'تاسیسات', 'نرم‌افزار / PLC'],
  hidePartsDetail = false,
  initialTab = 'reports',
  prefs = DEFAULT_PREFS,
  onOpenRelatedForm,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: WorkReportsBodyProps) {
  const canCreateReport = canUserDo(currentUser, 'work_reports', 'create');
  const canResolveStop = canUserDo(currentUser, 'work_reports', 'edit') || canUserDo(currentUser, 'em_logs', 'edit');

  const resolvedAssetsTree = useMemo(
    () => (propAssetsTree && propAssetsTree.length > 0 ? propAssetsTree : buildAssetsTreeFromFlat(assets)),
    [propAssetsTree, assets],
  );

  const normalizedInitialTab =
    initialTab === 'notifications' || initialTab === 'stop_resolution' ? initialTab : 'reports';

  const [tab, setTab] = useState<'reports' | 'stop_resolution' | 'notifications'>(normalizedInitialTab);
  const [reports, setReports] = useState<WorkReportItem[]>(initialReports);
  const [emLogs, setEmLogs] = useState<EmLog[]>(initialEmLogs);
  const [notifications, setNotifications] = useState<NotificationItem[]>(initialNotifications);
  const [typeFilter, setTypeFilter] = useState<string>('all');

  // Stop Resolution Form state (for open EM breakdowns)
  const openEms = useMemo(() => emLogs.filter((e) => !e.ended_at), [emLogs]);
  const [selectedEmId, setSelectedEmId] = useState<number>(openEms[0]?.id ?? 0);
  const [stopEndAt, setStopEndAt] = useState(getCurrentTehranDateTimeLocal);
  const [stopWorkHours, setStopWorkHours] = useState<number>(1);
  const [stopRootCause, setStopRootCause] = useState('');
  const [stopActionTaken, setStopActionTaken] = useState('');
  const [stopNotes, setStopNotes] = useState('');
  const [stopParts, setStopParts] = useState<ConsumedPartRef[]>([]);
  const [pickPartId, setPickPartId] = useState<number | ''>('');
  const [pickPartQty, setPickPartQty] = useState<number>(1);
  const [resolving, setResolving] = useState(false);

  // Manual Work Report draft (PM / Inspection / CM)
  const [wrAssetId, setWrAssetId] = useState<number>(assets[0]?.id || 1);
  const [wrType, setWrType] = useState<'PM' | 'CM' | 'INSPECTION'>('PM');
  const [wrDiscipline, setWrDiscipline] = useState<string>(disciplines[0] ?? 'برقی');
  const [wrTitle, setWrTitle] = useState('');
  const [wrWorkHours, setWrWorkHours] = useState<number>(1);
  const [wrActionTaken, setWrActionTaken] = useState('');
  const [wrNotes, setWrNotes] = useState('');
  const [creatingReport, setCreatingReport] = useState(false);

  const reloadAll = async () => {
    const [repRes, emRes, notifRes] = await Promise.all([
      api.listWorkReports('all'),
      api.listEmLogs(),
      api.listNotifications(false),
    ]);
    setReports(repRes.items);
    setEmLogs(emRes.items);
    setNotifications(notifRes.items);
  };

  useEffect(() => {
    if (openEms.length > 0 && !openEms.some((e) => e.id === selectedEmId)) {
      setSelectedEmId(openEms[0].id);
    }
  }, [openEms, selectedEmId]);

  const handleSubmitStopResolution = async () => {
    const targetEm = openEms.find((e) => e.id === selectedEmId) ?? openEms[0];
    if (!targetEm) {
      onNotifyError('توقف بازی برای ثبت فرم پایان توقف وجود ندارد.');
      return;
    }
    if (!stopActionTaken.trim()) {
      onNotifyError('اقدام اصلاحی انجام‌شده برای پایان توقف را وارد کنید.');
      return;
    }
    setResolving(true);
    try {
      await api.resolveEmLog(targetEm.id, {
        action_taken: stopActionTaken.trim(),
        root_cause: stopRootCause.trim(),
        ended_at: stopEndAt,
        work_hours: stopWorkHours,
        consumed_parts: hidePartsDetail ? [] : stopParts,
        notes: stopNotes.trim(),
      });
      setStopRootCause('');
      setStopActionTaken('');
      setStopNotes('');
      setStopParts([]);
      await reloadAll();
      onDataMutated();
      setTab('reports');
      onNotifySaved(`فرم پایان توقف «${targetEm.title}» ثبت و به کارنامه گزارش کار افزوده شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت فرم پایان توقف');
    } finally {
      setResolving(false);
    }
  };

  const handleSubmitManualReport = async () => {
    if (!canCreateReport) {
      onNotifyError('شما مجوز ثبت گزارش کار جدید را ندارید.');
      return;
    }
    if (!wrTitle.trim()) {
      onNotifyError('عنوان گزارش کار را وارد کنید.');
      return;
    }
    setCreatingReport(true);
    try {
      await api.createWorkReport({
        asset_node_id: wrAssetId,
        report_type: wrType,
        discipline: wrDiscipline,
        title: wrTitle.trim(),
        work_hours: wrWorkHours,
        action_taken: wrActionTaken.trim(),
        notes: wrNotes.trim(),
      });
      setWrTitle('');
      setWrActionTaken('');
      setWrNotes('');
      await reloadAll();
      onDataMutated();
      onNotifySaved('گزارش کار جدید در پرونده شما ثبت شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت گزارش کار');
    } finally {
      setCreatingReport(false);
    }
  };

  useEffect(() => {
    onRegisterSave(async () => {
      if (tab === 'stop_resolution') {
        if (!canResolveStop) {
          onNotifyError('شما مجوز ثبت فرم پایان توقف را ندارید.');
          return;
        }
        await handleSubmitStopResolution();
        return;
      }
      await handleSubmitManualReport();
    });

    onRegisterCancel(() => {
      setWrTitle('');
      setWrActionTaken('');
      setWrNotes('');
      setStopRootCause('');
      setStopActionTaken('');
      setStopNotes('');
      setStopParts([]);
      onNotifySaved('فیلدهای فرم گزارش کار بازنشانی شد.');
    });
  }, [
    tab,
    selectedEmId,
    stopEndAt,
    stopWorkHours,
    stopRootCause,
    stopActionTaken,
    stopNotes,
    stopParts,
    wrAssetId,
    wrType,
    wrDiscipline,
    wrTitle,
    wrWorkHours,
    wrActionTaken,
    wrNotes,
    hidePartsDetail,
    onRegisterSave,
    onRegisterCancel,
    onNotifySaved,
    onNotifyError,
    onDataMutated,
  ]);

  const unreadNotifs = notifications.filter((n) => !n.is_read).length;
  const visibleReports =
    typeFilter === 'all' ? reports : reports.filter((r) => r.report_type === typeFilter);
  const totalWorkHours = visibleReports.reduce((acc, r) => acc + (r.work_hours || 0), 0);
  const totalDowntimeMins = visibleReports.reduce((acc, r) => acc + (r.downtime_minutes || 0), 0);

  return (
    <div className="space-y-4 text-xs">
      <SectionDataTools
        sectionKey="work_reports"
        moduleKey="work_reports"
        currentUser={currentUser}
        title="خروجی و ایمپورت گزارش‌های کار و سوابق تعمیرات"
        onImported={() => {
          void reloadAll();
          onDataMutated();
        }}
        onNotifySaved={onNotifySaved}
        onNotifyError={onNotifyError}
      />

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setTab('reports')}
            className={`px-3.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              tab === 'reports'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            گزارش کار من و زیرمجموعه‌ها ({reports.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('stop_resolution')}
            className={`px-3.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              tab === 'stop_resolution'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : openEms.length > 0
                  ? 'text-red-700 dark:text-red-400 font-semibold'
                  : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            فرم پایان توقف ({openEms.length} توقف فعال)
          </button>
          <button
            type="button"
            onClick={() => setTab('notifications')}
            className={`px-3.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              tab === 'notifications'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : unreadNotifs > 0
                  ? 'text-amber-700 dark:text-amber-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            اعلان‌های خرابی و ارجاعات ({unreadNotifs} خوانده‌نشده)
          </button>
        </div>

        <button
          type="button"
          onClick={() => void reloadAll()}
          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
        >
          بروزرسانی لیست
        </button>
      </div>

      {/* TAB 1: Hierarchy-Filtered Work Reports + Manual PM/Inspection Report Entry */}
      {tab === 'reports' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {canCreateReport && (
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40 h-fit">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
              ثبت گزارش کار جدید (PM / بازرسی / عیب‌یابی)
            </h4>
            <p className="text-slate-500 dark:text-slate-400">
              گزارش‌های شما برای خودتان و مدیران بالادستی شما قابل مشاهده است. هر مدیر می‌تواند گزارش کار زیرمجموعه‌های
              خود را بررسی کند.
            </p>

            <TreeBrowser
              items={resolvedAssetsTree}
              selectedId={wrAssetId}
              onSelect={(node) => setWrAssetId(node.id)}
              getLabel={(n) => n.name}
              getSubLabel={(n) => n.equipment_type || n.level_label}
              getCode={(n) => n.code}
              title="انتخاب تجهیز / بخش مرتبط:"
              maxHeightClass="max-h-40"
              defaultExpandDepth={1}
            />

            <div className="grid grid-cols-3 gap-2">
              <label className="block space-y-1">
                <span>نوع فعالیت</span>
                <select
                  value={wrType}
                  onChange={(e) => setWrType(e.target.value as 'PM' | 'CM' | 'INSPECTION')}
                  className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="PM">سرویس PM</option>
                  <option value="CM">اصلاحی CM</option>
                  <option value="INSPECTION">بازرسی فنی</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span>تخصص</span>
                <select
                  value={wrDiscipline}
                  onChange={(e) => setWrDiscipline(e.target.value)}
                  className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {disciplines.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span>ساعت کارکرد</span>
                <input
                  type="number"
                  min={0.25}
                  step={0.25}
                  value={wrWorkHours}
                  onChange={(e) => setWrWorkHours(Number(e.target.value))}
                  className="w-full px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span>عنوان کار انجام‌شده *</span>
              <input
                type="text"
                value={wrTitle}
                onChange={(e) => setWrTitle(e.target.value)}
                placeholder="مثلاً: آچارکشی و تست عایقی تابلو برق خط ۲"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>

            <label className="block space-y-1">
              <span>شرح اقدامات فنی انجام‌شده</span>
              <textarea
                rows={2}
                value={wrActionTaken}
                onChange={(e) => setWrActionTaken(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>

            <label className="block space-y-1">
              <span>یادداشت / پیشنهاد فنی</span>
              <input
                type="text"
                value={wrNotes}
                onChange={(e) => setWrNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>

            <SectionActionFooter
              submitLabel="ثبت گزارش کار"
              isSaving={creatingReport}
              onSubmit={() => void handleSubmitManualReport()}
              onCancel={() => {
                setWrTitle('');
                setWrActionTaken('');
                setWrNotes('');
              }}
            />
          </div>
          )}

          <div className={`${canCreateReport ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3">
              <div className="flex flex-wrap items-center gap-3 tabular-nums">
                <span>
                  تعداد گزارش‌ها: <strong>{formatDigits(visibleReports.length, prefs.digits)}</strong>
                </span>
                <span>
                  مجموع ساعت کار: <strong className="font-mono-tabular">{formatDigits(totalWorkHours.toFixed(1), prefs.digits)}</strong> ساعت
                </span>
                <span>
                  مجموع زمان توقف: <strong className="font-mono-tabular">{formatDigits(totalDowntimeMins, prefs.digits)}</strong> دقیقه
                </span>
              </div>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="all">همه گزارش‌ها</option>
                <option value="EM">رفع خرابی (EM)</option>
                <option value="PM">نگهداری پیشگیرانه (PM)</option>
                <option value="CM">اصلاحی (CM)</option>
                <option value="INSPECTION">بازرسی فنی</option>
              </select>
            </div>

            {visibleReports.map((wr) => (
              <div
                key={wr.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono-tabular text-[11px] font-semibold">
                        {wr.wo_number ? `سند ${wr.wo_number}` : `WR-${wr.id}`}
                      </span>
                      <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">{wr.title}</span>
                    </div>
                    <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                      انجام‌دهنده: <strong className="text-slate-800 dark:text-slate-200">{wr.personnel_name || '—'}</strong>
                      {wr.role_title ? ` (${wr.role_title})` : ''} · تجهیز: {wr.asset_name} (
                      <span className="font-mono-tabular">{wr.asset_code}</span>)
                    </div>
                  </div>
                  <div className="text-left">
                    <span className="font-semibold text-blue-700 dark:text-blue-400">
                      {REPORT_TYPE_LABELS[wr.report_type] ?? wr.report_type}
                    </span>
                    <div className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
                      مدت کار: {formatDigits(wr.work_hours, prefs.digits)} ساعت
                      {wr.downtime_minutes > 0 ? ` · توقف: ${formatDigits(wr.downtime_minutes, prefs.digits)} دقیقه` : ''}
                    </div>
                  </div>
                </div>

                <div className="text-slate-500 dark:text-slate-400">
                  تخصص: <span className="text-slate-800 dark:text-slate-200 font-medium">{wr.discipline}</span>
                  {wr.wo_number ? ` · شماره دستور کار: ${wr.wo_number}` : ''}
                </div>
                {wr.stop_reason && <div className="text-slate-600 dark:text-slate-300">علت توقف: {wr.stop_reason}</div>}
                {wr.action_taken && (
                  <div className="text-slate-700 dark:text-slate-200">اقدام انجام‌شده: {wr.action_taken}</div>
                )}
                {wr.notes && <div className="text-slate-500 dark:text-slate-400">یادداشت: {wr.notes}</div>}
              </div>
            ))}

            {visibleReports.length === 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-slate-500">
                هنوز گزارش کاری در محدوده سلسله‌مراتب شما ثبت نشده است.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Stop Resolution Worksheet (فرم پایان توقف) */}
      {tab === 'stop_resolution' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 space-y-2.5">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
              انتخاب توقف فعال برای ثبت پایان تعمیرات ({openEms.length})
            </h4>
            {openEms.map((em) => (
              <button
                key={em.id}
                type="button"
                onClick={() => setSelectedEmId(em.id)}
                className={`w-full text-right rounded-xl border p-3.5 space-y-1 cursor-pointer transition-colors ${
                  selectedEmId === em.id
                    ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/30'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{em.title}</span>
                  <span className="text-red-700 dark:text-red-400 font-semibold">توقف فعال</span>
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  {em.asset_name} (<span className="font-mono-tabular">{em.asset_code}</span>) · شروع:{' '}
                  <span className="font-mono-tabular">{formatDateTime(em.started_at, prefs, true)}</span>
                </div>
                {em.disciplines && em.disciplines.length > 0 && (
                  <div className="text-[11px] text-blue-700 dark:text-blue-400">
                    تخصص‌ها: {em.disciplines.join('، ')}
                  </div>
                )}
              </button>
            ))}
            {openEms.length === 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-emerald-700 dark:text-emerald-400">
                در حال حاضر هیچ توقف فعالی در سیستم باز نیست.
              </div>
            )}
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100 border-b border-slate-200 dark:border-slate-800 pb-2">
              فرم پایان توقف و ثبت در گزارش کار
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="block space-y-1">
                <span>زمان دقیق پایان توقف و راه‌اندازی (شمسی و ساعت)</span>
                <JalaliDateTimePicker value={stopEndAt} onChange={setStopEndAt} prefs={prefs} showNowButton disabled={!canResolveStop} />
              </div>
              <label className="block space-y-1">
                <span>مدت زمان واقعی انجام تعمیر (ساعت)</span>
                <input
                  type="number"
                  min={0.25}
                  step={0.25}
                  value={stopWorkHours}
                  onChange={(e) => setStopWorkHours(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span>علت ریشه‌ای خرابی / توقف</span>
              <input
                type="text"
                value={stopRootCause}
                onChange={(e) => setStopRootCause(e.target.value)}
                placeholder="مثلاً: خرابی کنتاکتور یا نشتی سیل پمپ"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>

            <label className="block space-y-1">
              <span>اقدام اصلاحی و شرح تعمیر انجام‌شده *</span>
              <textarea
                rows={3}
                value={stopActionTaken}
                onChange={(e) => setStopActionTaken(e.target.value)}
                placeholder="توضیح دقیق اقدامات فنی، تست و راه‌اندازی مجدد تجهیز..."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>

            {!hidePartsDetail && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  قطعات مصرف‌شده در تعمیر (کسر خودکار از انبار):
                </span>
                <div className="flex gap-2">
                  <select
                    value={pickPartId}
                    onChange={(e) => setPickPartId(e.target.value ? Number(e.target.value) : '')}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">انتخاب قطعه مصرفی...</option>
                    {spareParts.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name} (موجودی: {sp.quantity})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    value={pickPartQty}
                    onChange={(e) => setPickPartQty(Number(e.target.value) || 1)}
                    className="w-16 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!pickPartId) return;
                      const found = spareParts.find((s) => s.id === pickPartId);
                      if (!found) return;
                      setStopParts((prev) => [
                        ...prev,
                        { part_id: found.id, part_code: found.part_code, part_name: found.name, qty: pickPartQty },
                      ]);
                      setPickPartId('');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                  >
                    افزودن
                  </button>
                </div>
                {stopParts.length > 0 && (
                  <ul className="space-y-1 text-[11px]">
                    {stopParts.map((p, idx) => (
                      <li key={`${p.part_id}-${idx}`} className="flex items-center justify-between">
                        <span>
                          {p.part_name} × {p.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => setStopParts((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-red-700 cursor-pointer"
                        >
                          حذف
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <label className="block space-y-1">
              <span>یادداشت تکمیلی</span>
              <input
                type="text"
                value={stopNotes}
                onChange={(e) => setStopNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>

            {canResolveStop && (
              <SectionActionFooter
                submitLabel="ثبت پایان توقف، بستن و صدور گزارش کار"
                isSaving={resolving}
                disabled={openEms.length === 0}
                onSubmit={() => void handleSubmitStopResolution()}
                onCancel={() => {
                  setStopRootCause('');
                  setStopActionTaken('');
                  setStopNotes('');
                  setStopParts([]);
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Breakdown & Upper-Manager Notifications */}
      {tab === 'notifications' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-slate-600 dark:text-slate-300">
              اعلان‌های خرابی تگ‌شده به شما یا ارجاع‌شده از طرف تکنیسین‌های زیرمجموعه
            </div>
            {unreadNotifs > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await api.markNotificationsRead();
                  await reloadAll();
                  onDataMutated();
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
              >
                علامت‌گذاری همه به‌عنوان خوانده‌شده
              </button>
            )}
          </div>

          {notifications.map((n) => (
            <div
              key={n.id}
              className={`rounded-xl border p-4 space-y-2 ${
                n.is_read
                  ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                  : 'border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">{n.title}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    نقش اعلان:{' '}
                    {n.notification_role === 'upper_manager'
                      ? 'مدیر بالادستی'
                      : n.notification_role === 'storekeeper'
                        ? 'انباردار'
                        : n.notification_role === 'approver'
                          ? 'مرجع تایید'
                          : n.notification_role === 'requester'
                            ? 'درخواست‌کننده'
                            : 'تکنیسین تگ‌شده'}{' '}
                    · <span className="font-mono-tabular">{formatDateTime(n.created_at, prefs, true)}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {n.link_form && onOpenRelatedForm && canUserDo(currentUser, n.link_form, 'view') && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenRelatedForm(n.link_form as FormId, {
                          ...(n.work_order_id ? { work_order_id: n.work_order_id } : {}),
                          ...(n.part_requisition_id ? { part_requisition_id: n.part_requisition_id } : {}),
                          ...(n.purchase_request_id ? { purchase_request_id: n.purchase_request_id } : {}),
                        })
                      }
                      className="px-3 py-1 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-medium cursor-pointer"
                    >
                      باز کردن فرم مرتبط
                    </button>
                  )}
                  {n.em_log_id && !n.em_ended_at && canResolveStop && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedEmId(n.em_log_id!);
                        setTab('stop_resolution');
                      }}
                      className="px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-medium cursor-pointer"
                    >
                      ثبت فرم پایان توقف
                    </button>
                  )}
                  {!n.is_read && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.markNotificationsRead([n.id]);
                        await reloadAll();
                        onDataMutated();
                      }}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                    >
                      خوانده شد
                    </button>
                  )}
                </div>
              </div>
              <p className="text-slate-700 dark:text-slate-200 leading-relaxed">{n.message}</p>
            </div>
          ))}

          {notifications.length === 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-slate-500">
              اعلان خرابی یا ارجاعی برای حساب شما ثبت نشده است.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
