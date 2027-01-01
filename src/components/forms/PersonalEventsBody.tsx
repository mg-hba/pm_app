import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import {
  canUserDo,
  DEFAULT_PREFS,
  formatDate,
  formatDateTime,
  formatDigits,
  type UserLocalePrefs,
} from '../../i18n';
import type {
  AssetNode,
  LeaveSwapItem,
  MonthlyPersonnelSummary,
  MyAllRequestsResponse,
  OvertimeRecord,
  PersonnelMember,
  ReplacementCandidate,
} from '../../types/pm';
import {
  getCurrentJalaliYM,
  getCurrentTehranDateIso,
  getCurrentTehranTimeHm,
  JALALI_MONTHS_FA,
} from '../../utils/jalali';
import { JalaliDatePicker } from '../JalaliDatePicker';
import { SectionActionFooter } from '../SectionActionFooter';

interface PersonalEventsBodyProps {
  currentUser: PersonnelMember | null;
  initialTab?: string;
  initialYear?: number;
  initialMonth?: number;
  initialOvertimeItems?: OvertimeRecord[];
  initialLeaveSwaps?: LeaveSwapItem[];
  initialCandidates?: ReplacementCandidate[];
  initialSummary?: MonthlyPersonnelSummary | null;
  initialMyRequests?: MyAllRequestsResponse | null;
  overtimeTypes?: Array<{ key: string; label: string }>;
  assets?: AssetNode[];
  prefs?: UserLocalePrefs;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

const OVERTIME_TYPE_LABELS: Record<string, string> = {
  regular: 'اضافه‌کار عادی',
  holiday: 'تعطیل‌کاری',
  night: 'شب‌کاری',
  emergency: 'اضطراری (EM)',
};

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  pending: {
    label: 'در انتظار تایید',
    cls: 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800',
  },
  approved: {
    label: 'تاییدشده',
    cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800',
  },
  rejected: {
    label: 'ردشده',
    cls: 'text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800',
  },
};

function calcHoursFromTimes(startTime: string, endTime: string): number {
  const m1 = startTime.match(/^(\d{1,2}):(\d{2})$/);
  const m2 = endTime.match(/^(\d{1,2}):(\d{2})$/);
  if (!m1 || !m2) return 0;
  const sMin = Number(m1[1]) * 60 + Number(m1[2]);
  let eMin = Number(m2[1]) * 60 + Number(m2[2]);
  if (eMin <= sMin) eMin += 24 * 60;
  return Math.round(((eMin - sMin) / 60) * 100) / 100;
}

export function PersonalEventsBody({
  currentUser,
  initialTab,
  initialYear,
  initialMonth,
  initialOvertimeItems = [],
  initialLeaveSwaps = [],
  initialCandidates = [],
  initialSummary = null,
  initialMyRequests = null,
  overtimeTypes = [
    { key: 'regular', label: 'اضافه‌کار عادی' },
    { key: 'holiday', label: 'تعطیل‌کاری' },
    { key: 'night', label: 'شب‌کاری' },
    { key: 'emergency', label: 'اضطراری (EM)' },
  ],
  prefs = DEFAULT_PREFS,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: PersonalEventsBodyProps) {
  const [nowJY, nowJM] = useMemo(() => getCurrentJalaliYM(), []);
  const todayIso = useMemo(() => getCurrentTehranDateIso(), []);
  const d = (val: string | number | null | undefined) => formatDigits(val, prefs.digits);

  const canCreateEvent =
    canUserDo(currentUser, 'personal_events', 'create') || canUserDo(currentUser, 'personal_events', 'edit');
  const canDeleteEvent = canUserDo(currentUser, 'personal_events', 'delete');
  const canExportReport = canUserDo(currentUser, 'personal_events', 'export');
  const canApprove =
    Boolean(currentUser?.is_developer) ||
    canUserDo(currentUser, 'admin_affairs', 'approve') ||
    canUserDo(currentUser, 'personnel_org', 'approve') ||
    (currentUser?.role_rank !== undefined && currentUser?.role_rank !== null && currentUser.role_rank <= 2);

  const [activeTab, setActiveTab] = useState<'overtime' | 'leave_swap' | 'my_requests' | 'summary'>(
    initialTab === 'leave_swap' || initialTab === 'summary' || initialTab === 'my_requests'
      ? initialTab
      : 'overtime',
  );

  // Selected Jalali year & month
  const [jYear, setJYear] = useState<number>(initialYear || nowJY);
  const [jMonth, setJMonth] = useState<number>(initialMonth || nowJM);
  const [selectedPersonId, setSelectedPersonId] = useState<number | undefined>(
    canApprove ? undefined : currentUser?.id,
  );

  // Data state
  const [overtimeItems, setOvertimeItems] = useState<OvertimeRecord[]>(initialOvertimeItems);
  const [leaveSwaps, setLeaveSwaps] = useState<LeaveSwapItem[]>(initialLeaveSwaps);
  const [candidates, setCandidates] = useState<ReplacementCandidate[]>(initialCandidates);
  const [summary, setSummary] = useState<MonthlyPersonnelSummary | null>(initialSummary);
  const [myRequests, setMyRequests] = useState<MyAllRequestsResponse | null>(initialMyRequests);
  const [myReqSection, setMyReqSection] = useState<
    'all' | 'part_requisitions' | 'delivered_parts' | 'purchase_requests' | 'leave_swaps' | 'overtime'
  >('all');
  const [myReqSearch, setMyReqSearch] = useState<string>('');
  const [loading, setLoading] = useState(false);

  // 1) Overtime form state (built first!)
  const [otDate, setOtDate] = useState<string>(todayIso);
  const [otStart, setOtStart] = useState<string>('16:00');
  const [otEnd, setOtEnd] = useState<string>('19:00');
  const [otHours, setOtHours] = useState<string>('3');
  const [otType, setOtType] = useState<'regular' | 'holiday' | 'night' | 'emergency'>('regular');
  const [otReason, setOtReason] = useState<string>('');
  const [otSubmitting, setOtSubmitting] = useState(false);

  // 2) Leave / Shift Swap form state (requester locked to currentUser!)
  const [lsType, setLsType] = useState<'leave' | 'swap'>('leave');
  const [lsStartDate, setLsStartDate] = useState<string>(todayIso);
  const [lsEndDate, setLsEndDate] = useState<string>(todayIso);
  const [lsStartTime, setLsStartTime] = useState<string>('08:00');
  const [lsEndTime, setLsEndTime] = useState<string>('16:00');
  const [lsReplacementId, setLsReplacementId] = useState<string>('');
  const [lsReason, setLsReason] = useState<string>('');
  const [lsSubmitting, setLsSubmitting] = useState(false);

  useEffect(() => {
    const computed = calcHoursFromTimes(otStart, otEnd);
    if (computed > 0) setOtHours(String(computed));
  }, [otStart, otEnd]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const targetPid = canApprove ? selectedPersonId : currentUser?.id;
      const [sumRes, otRes, lsRes, candRes, myReqRes] = await Promise.all([
        api.getMonthlyPersonalSummary({ personnel_id: targetPid, year: jYear, month: jMonth }),
        api.listOvertime({ personnel_id: targetPid }),
        api.listLeaveSwaps(targetPid),
        api.getReplacementCandidates(currentUser?.id),
        api.getMyAllRequests().catch(() => null),
      ]);
      setSummary(sumRes);
      setOvertimeItems(otRes.items);
      setLeaveSwaps(lsRes.items);
      setCandidates(candRes.items);
      if (myReqRes) setMyRequests(myReqRes);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بارگذاری رویدادهای پرسنل');
    } finally {
      setLoading(false);
    }
  }, [canApprove, selectedPersonId, currentUser?.id, jYear, jMonth, onNotifyError]);

  useEffect(() => {
    onRegisterSave(async () => {
      await refreshAll();
    });
    onRegisterCancel(() => {});
  }, [onRegisterSave, onRegisterCancel, refreshAll]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleSubmitOvertime = async (e: FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    setOtSubmitting(true);
    try {
      await api.createOvertime({
        personnel_id: currentUser.id,
        work_date: otDate,
        start_time: otStart,
        end_time: otEnd,
        hours: Number(otHours) || undefined,
        overtime_type: otType,
        reason: otReason.trim(),
      });
      setOtReason('');
      onNotifySaved('اضافه‌کار با موفقیت ثبت شد و برای تایید سرپرست ارسال گردید.');
      await refreshAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت اضافه‌کار');
    } finally {
      setOtSubmitting(false);
    }
  };

  const handleOvertimeDecision = async (id: number, status: 'approved' | 'rejected') => {
    try {
      await api.updateOvertimeStatus(id, status);
      onNotifySaved(status === 'approved' ? 'اضافه‌کار تایید شد.' : 'اضافه‌کار رد شد.');
      await refreshAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت اضافه‌کار');
    }
  };

  const handleDeleteOvertime = async (id: number) => {
    try {
      await api.deleteOvertime(id);
      onNotifySaved('رکورد اضافه‌کار حذف شد.');
      await refreshAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در حذف اضافه‌کار');
    }
  };

  const handleSubmitLeaveSwap = async (e: FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    setLsSubmitting(true);
    try {
      await api.saveLeaveSwap({
        personnel_id: currentUser.id,
        replacement_personnel_id: lsReplacementId ? Number(lsReplacementId) : null,
        request_type: lsType,
        start_date: lsStartDate,
        end_date: lsEndDate || lsStartDate,
        start_time: lsStartTime,
        end_time: lsEndTime,
        reason: lsReason.trim(),
      });
      setLsReason('');
      setLsReplacementId('');
      onNotifySaved(
        lsType === 'swap'
          ? 'درخواست جابه‌جایی شیفت با هم‌ردیف واحد ثبت شد.'
          : 'درخواست مرخصی با موفقیت ثبت شد.',
      );
      await refreshAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت مرخصی یا جابه‌جایی');
    } finally {
      setLsSubmitting(false);
    }
  };

  const handleLeaveSwapDecision = async (id: number, status: 'approved' | 'rejected') => {
    try {
      await api.updateLeaveSwapStatus(id, status);
      onNotifySaved(status === 'approved' ? 'درخواست مرخصی/جابه‌جایی تایید شد.' : 'درخواست رد شد.');
      await refreshAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بررسی درخواست');
    }
  };

  const handleDeleteLeaveSwap = async (id: number) => {
    try {
      await api.deleteLeaveSwap(id);
      onNotifySaved('درخواست حذف شد.');
      await refreshAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در حذف درخواست');
    }
  };

  const myRow = useMemo(() => {
    if (!summary?.rows?.length) return null;
    if (selectedPersonId) {
      return summary.rows.find((r) => r.personnel_id === selectedPersonId) ?? summary.rows[0];
    }
    return summary.rows.find((r) => r.personnel_id === currentUser?.id) ?? summary.rows[0];
  }, [summary, selectedPersonId, currentUser?.id]);

  const yearOptions = useMemo(() => {
    const arr: number[] = [];
    for (let y = nowJY - 2; y <= nowJY + 1; y++) arr.push(y);
    return arr;
  }, [nowJY]);

  return (
    <div className="space-y-5 text-xs">
      {/* Header Identity + Jalali Period Strip */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5">
        <div className="space-y-0.5">
          <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
            رویدادهای پرسنل {currentUser?.full_name || 'کاربر'}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            کد پرسنلی: <span className="font-mono-tabular">{d(currentUser?.personnel_code || '—')}</span>
            {currentUser?.role_title ? ` · سمت: ${currentUser.role_title}` : ''}
            {currentUser?.org_unit_name ? ` · واحد: ${currentUser.org_unit_name}` : ''}
            {currentUser?.shift_code ? ` · کد شیفت: ${d(currentUser.shift_code)}` : ''}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5">
            <span className="text-slate-500 dark:text-slate-400">سال شمسی:</span>
            <select
              value={jYear}
              onChange={(e) => setJYear(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {d(y)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-slate-500 dark:text-slate-400">ماه:</span>
            <select
              value={jMonth}
              onChange={(e) => setJMonth(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {JALALI_MONTHS_FA.map((mName, idx) => (
                <option key={idx + 1} value={idx + 1}>
                  {d(idx + 1)} - {mName}
                </option>
              ))}
            </select>
          </label>
          {canApprove && summary?.rows && summary.rows.length > 1 && (
            <select
              value={selectedPersonId ?? ''}
              onChange={(e) => setSelectedPersonId(e.target.value ? Number(e.target.value) : undefined)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="">همه پرسنل مجاز</option>
              {summary.rows.map((r) => (
                <option key={r.personnel_id} value={r.personnel_id}>
                  {r.full_name} ({r.personnel_code})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {loading ? 'در حال دریافت...' : 'به‌روزرسانی'}
          </button>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="no-print flex flex-wrap gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80">
        <button
          type="button"
          onClick={() => setActiveTab('overtime')}
          className={`flex-1 min-w-[130px] py-2 px-3 rounded-lg font-semibold transition-colors cursor-pointer ${
            activeTab === 'overtime'
              ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          ثبت و سوابق اضافه‌کار ({d(overtimeItems.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('leave_swap')}
          className={`flex-1 min-w-[130px] py-2 px-3 rounded-lg font-semibold transition-colors cursor-pointer ${
            activeTab === 'leave_swap'
              ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          مرخصی و جابه‌جایی شیفت ({d(leaveSwaps.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('my_requests')}
          className={`flex-1 min-w-[150px] py-2 px-3 rounded-lg font-semibold transition-colors cursor-pointer ${
            activeTab === 'my_requests'
              ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          پیگیری همه درخواست‌های من ({d(myRequests?.summary?.total ?? 0)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('summary')}
          className={`flex-1 min-w-[130px] py-2 px-3 rounded-lg font-semibold transition-colors cursor-pointer ${
            activeTab === 'summary'
              ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          خلاصه کارکرد ماهانه و خروجی / چاپ PDF
        </button>
      </div>

      {/* TAB 1: OVERTIME */}
      {activeTab === 'overtime' && (
        <div className="space-y-5">
          {canCreateEvent && (
          <form
            onSubmit={handleSubmitOvertime}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
          >
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              ثبت درخواست اضافه‌کار جدید
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="space-y-1">
                <label className="block text-slate-600 dark:text-slate-300">تاریخ اضافه‌کار *</label>
                <JalaliDatePicker value={otDate} onChange={setOtDate} prefs={prefs} required />
              </div>
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 flex items-center justify-between gap-1">
                  <span>ساعت شروع *</span>
                  <button
                    type="button"
                    onClick={() => {
                      setOtDate(getCurrentTehranDateIso());
                      setOtStart(getCurrentTehranTimeHm());
                    }}
                    className="text-[10px] text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    هم‌اکنون
                  </button>
                </span>
                <input
                  type="time"
                  required
                  value={otStart}
                  onChange={(e) => setOtStart(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">ساعت پایان *</span>
                <input
                  type="time"
                  required
                  value={otEnd}
                  onChange={(e) => setOtEnd(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">مدت (ساعت) *</span>
                <input
                  type="number"
                  step="0.25"
                  min="0.25"
                  max="24"
                  required
                  value={otHours}
                  onChange={(e) => setOtHours(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">نوع اضافه‌کار</span>
                <select
                  value={otType}
                  onChange={(e) => setOtType(e.target.value as typeof otType)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {overtimeTypes.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">شرح فعالیت / علت اضافه‌کار</span>
                <input
                  type="text"
                  value={otReason}
                  onChange={(e) => setOtReason(e.target.value)}
                  placeholder="مثلاً: رفع عیب تابلو برق یا اورهال پمپ خط ۲"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <SectionActionFooter
                submitType="submit"
                submitLabel="ثبت تغییرات"
                cancelLabel="لغو تغییرات"
                isSaving={otSubmitting}
                onCancel={() => {
                  setOtDate(todayIso);
                  setOtStart('16:00');
                  setOtEnd('19:00');
                  setOtHours('3');
                  setOtType('regular');
                  setOtReason('');
                }}
              />
            </div>
          </form>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold">
              فهرست درخواست‌های اضافه‌کار
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 text-right">پرسنل</th>
                    <th className="py-2.5 px-3 text-right">تاریخ</th>
                    <th className="py-2.5 px-3 text-right">ساعت</th>
                    <th className="py-2.5 px-3 text-right">نوع</th>
                    <th className="py-2.5 px-3 text-right">شرح</th>
                    <th className="py-2.5 px-3 text-right">وضعیت</th>
                    <th className="py-2.5 px-3 text-left">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {overtimeItems.map((item) => {
                    const st = STATUS_BADGE[item.status] ?? STATUS_BADGE.pending;
                    const isOwner = item.personnel_id === currentUser?.id;
                    const canReviewThis = canApprove && (!isOwner || currentUser?.is_developer);
                    return (
                      <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3">
                          <div className="font-medium">{item.person_name}</div>
                          <div className="text-[10px] font-mono-tabular text-slate-400">
                            {d(item.personnel_code)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                          {formatDate(item.work_date, prefs)}
                        </td>
                        <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                          {d(item.start_time)} - {d(item.end_time)} ({d(item.hours)} ساعت)
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {OVERTIME_TYPE_LABELS[item.overtime_type] ?? item.overtime_type}
                        </td>
                        <td className="py-2.5 px-3 max-w-xs truncate">{item.reason || '—'}</td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${st.cls}`}>
                            {st.label}
                          </span>
                          {item.approver_name && (
                            <div className="text-[10px] text-slate-400 mt-0.5">{item.approver_name}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-left whitespace-nowrap space-x-1 space-x-reverse">
                          {canReviewThis && item.status === 'pending' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleOvertimeDecision(item.id, 'approved')}
                                className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] cursor-pointer"
                              >
                                تایید
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleOvertimeDecision(item.id, 'rejected')}
                                className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-[10px] cursor-pointer"
                              >
                                رد
                              </button>
                            </>
                          )}
                          {((isOwner && item.status === 'pending' && canCreateEvent) ||
                            canDeleteEvent ||
                            currentUser?.is_developer) && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteOvertime(item.id)}
                              className="px-2 py-1 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 text-[10px] cursor-pointer"
                            >
                              حذف
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {overtimeItems.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400">
                        رکورد اضافه‌کاری برای این بازه ثبت نشده است.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: LEAVE & SHIFT SWAP (WITH GUARDRAILS) */}
      {activeTab === 'leave_swap' && (
        <div className="space-y-5">
          {canCreateEvent && (
          <form
            onSubmit={handleSubmitLeaveSwap}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                ثبت مرخصی یا جابه‌جایی شیفت
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                درخواست‌دهنده قفل‌شده روی حساب شما:{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {currentUser?.full_name} ({d(currentUser?.personnel_code)})
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">نوع درخواست *</span>
                <select
                  value={lsType}
                  onChange={(e) => setLsType(e.target.value as 'leave' | 'swap')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="leave">مرخصی</option>
                  <option value="swap">جابه‌جایی شیفت</option>
                </select>
              </label>

              <div className="space-y-1">
                <label className="block text-slate-600 dark:text-slate-300">از تاریخ *</label>
                <JalaliDatePicker value={lsStartDate} onChange={setLsStartDate} prefs={prefs} required />
              </div>

              <div className="space-y-1">
                <label className="block text-slate-600 dark:text-slate-300">تا تاریخ *</label>
                <JalaliDatePicker value={lsEndDate} onChange={setLsEndDate} prefs={prefs} required />
              </div>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">
                  همکار جایگزین (هم‌واحد و هم‌ردیف)
                </span>
                <select
                  value={lsReplacementId}
                  onChange={(e) => setLsReplacementId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">بدون جایگزین / انتخاب کنید</option>
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.full_name} ({c.personnel_code}) · {c.role_title || 'همکار'}
                      {c.shift_code ? ` · شیفت ${c.shift_code}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 flex items-center justify-between gap-1">
                  <span>ساعت شروع</span>
                  <button
                    type="button"
                    onClick={() => {
                      const nowD = getCurrentTehranDateIso();
                      setLsStartDate(nowD);
                      setLsEndDate(nowD);
                      setLsStartTime(getCurrentTehranTimeHm());
                    }}
                    className="text-[10px] text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    هم‌اکنون
                  </button>
                </span>
                <input
                  type="time"
                  value={lsStartTime}
                  onChange={(e) => setLsStartTime(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">ساعت پایان</span>
                <input
                  type="time"
                  value={lsEndTime}
                  onChange={(e) => setLsEndTime(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>

              <label className="sm:col-span-2 space-y-1">
                <span className="text-slate-600 dark:text-slate-300">علت و توضیحات</span>
                <input
                  type="text"
                  value={lsReason}
                  onChange={(e) => setLsReason(e.target.value)}
                  placeholder="مثلاً: مرخصی استحقاقی یا جابه‌جایی شیفت با همکار هم‌واحد"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
            </div>

            <SectionActionFooter
              submitType="submit"
              submitLabel="ثبت تغییرات"
              cancelLabel="لغو تغییرات"
              isSaving={lsSubmitting}
              onCancel={() => {
                setLsType('leave');
                setLsStartDate(todayIso);
                setLsEndDate(todayIso);
                setLsReplacementId('');
                setLsReason('');
              }}
              hint="فهرست جایگزین فقط همکاران هم‌واحد و هم‌ردیف شما را نمایش می‌دهد."
            />
          </form>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold">
              سوابق مرخصی و جابه‌جایی شیفت
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 text-right">نوع / پرسنل</th>
                    <th className="py-2.5 px-3 text-right">بازه تاریخ</th>
                    <th className="py-2.5 px-3 text-right">ساعات / جمع</th>
                    <th className="py-2.5 px-3 text-right">جایگزین</th>
                    <th className="py-2.5 px-3 text-right">وضعیت</th>
                    <th className="py-2.5 px-3 text-left">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {leaveSwaps.map((ls) => {
                    const st = STATUS_BADGE[ls.status] ?? STATUS_BADGE.pending;
                    const isOwner = ls.personnel_id === currentUser?.id;
                    const canReviewThis = canApprove && (!isOwner || currentUser?.is_developer);
                    return (
                      <tr key={ls.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3">
                          <div className="font-medium">
                            {ls.request_type === 'swap' ? 'جابه‌جایی شیفت' : 'مرخصی'} · {ls.person_name}
                          </div>
                          <div className="text-[10px] text-slate-400">{ls.reason || '—'}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                          {formatDate(ls.start_date, prefs)} تا {formatDate(ls.end_date, prefs)}
                        </td>
                        <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                          {d(ls.start_time)} - {d(ls.end_time)} ({d(ls.total_hours ?? 0)} ساعت)
                        </td>
                        <td className="py-2.5 px-3">
                          {ls.replacement_name ? `${ls.replacement_name} (${d(ls.replacement_code)})` : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${st.cls}`}>
                            {st.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-left whitespace-nowrap space-x-1 space-x-reverse">
                          {canReviewThis && ls.status === 'pending' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleLeaveSwapDecision(ls.id, 'approved')}
                                className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] cursor-pointer"
                              >
                                تایید
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleLeaveSwapDecision(ls.id, 'rejected')}
                                className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-[10px] cursor-pointer"
                              >
                                رد
                              </button>
                            </>
                          )}
                          {((isOwner && ls.status === 'pending' && canCreateEvent) ||
                            canDeleteEvent ||
                            currentUser?.is_developer) && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteLeaveSwap(ls.id)}
                              className="px-2 py-1 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 text-[10px] cursor-pointer"
                            >
                              حذف
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {leaveSwaps.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        درخواست مرخصی یا جابه‌جایی ثبت نشده است.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: UNIFIED PERSONAL REQUESTS & PARTS TRACKING */}
      {activeTab === 'my_requests' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] text-slate-500">کل درخواست‌ها</div>
              <div className="text-lg font-bold font-mono-tabular mt-0.5">{d(myRequests?.summary?.total ?? 0)}</div>
            </div>
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-3">
              <div className="text-[11px] text-amber-800 dark:text-amber-300">در حال پیگیری</div>
              <div className="text-lg font-bold font-mono-tabular text-amber-700 dark:text-amber-300 mt-0.5">
                {d(myRequests?.summary?.pending ?? 0)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] text-slate-500">درخواست‌های انبار</div>
              <div className="text-lg font-bold font-mono-tabular mt-0.5">
                {d(myRequests?.summary?.part_requisitions_count ?? 0)}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-3">
              <div className="text-[11px] text-emerald-800 dark:text-emerald-300">قطعات تحویل‌شده</div>
              <div className="text-lg font-bold font-mono-tabular text-emerald-700 dark:text-emerald-300 mt-0.5">
                {d(myRequests?.summary?.delivered_parts_count ?? 0)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] text-slate-500">درخواست‌های خرید</div>
              <div className="text-lg font-bold font-mono-tabular mt-0.5">
                {d(myRequests?.summary?.purchase_requests_count ?? 0)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] text-slate-500">مرخصی / اضافه‌کار</div>
              <div className="text-lg font-bold font-mono-tabular mt-0.5">
                {d((myRequests?.summary?.leave_swaps_count ?? 0) + (myRequests?.summary?.overtime_count ?? 0))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'all', label: 'همه درخواست‌ها' },
                  { key: 'part_requisitions', label: `انبار (${d(myRequests?.part_requisitions?.length ?? 0)})` },
                  { key: 'delivered_parts', label: `تحویل‌شده (${d(myRequests?.delivered_parts?.length ?? 0)})` },
                  { key: 'purchase_requests', label: `خرید (${d(myRequests?.purchase_requests?.length ?? 0)})` },
                  { key: 'leave_swaps', label: `مرخصی و جابه‌جایی (${d(myRequests?.leave_swaps?.length ?? 0)})` },
                  { key: 'overtime', label: `اضافه‌کار (${d(myRequests?.overtime?.length ?? 0)})` },
                ] as const
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setMyReqSection(item.key)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer ${
                    myReqSection === item.key
                      ? 'bg-blue-700 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={myReqSearch}
              onChange={(e) => setMyReqSearch(e.target.value)}
              placeholder="جستجو بر اساس شماره درخواست، کد/نام قطعه، دستگاه یا شرح..."
              className="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
          </div>

          {(() => {
            const q = myReqSearch.trim().toLowerCase();
            const matchQ = (fields: Array<string | number | null | undefined>) =>
              !q || fields.some((f) => String(f ?? '').toLowerCase().includes(q));

            const reqs = (myRequests?.part_requisitions ?? []).filter((r) =>
              matchQ([r.req_number, r.part_code, r.part_name, r.asset_name, r.wo_number, r.notes, r.warehouse_doc_number]),
            );
            const deliv = (myRequests?.delivered_parts ?? []).filter((r) =>
              matchQ([r.req_number, r.part_code, r.part_name, r.asset_name, r.warehouse_doc_number, r.delivered_by_name]),
            );
            const prs = (myRequests?.purchase_requests ?? []).filter((pr) =>
              matchQ([pr.pr_number, pr.part_code, pr.part_name, pr.asset_name, pr.justification, pr.warehouse_doc_number]),
            );
            const lss = (myRequests?.leave_swaps ?? []).filter((ls) =>
              matchQ([ls.request_type, ls.reason, ls.replacement_name, ls.start_date_jalali, ls.start_date]),
            );
            const ots = (myRequests?.overtime ?? []).filter((ot) =>
              matchQ([ot.overtime_type, ot.reason, ot.work_order_number, ot.wo_number, ot.overtime_date_jalali]),
            );

            return (
              <div className="space-y-4">
                {(myReqSection === 'all' || myReqSection === 'part_requisitions') && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2.5">
                    <div className="font-bold text-slate-900 dark:text-white">
                      درخواست‌های قطعه و انبار من ({d(reqs.length)})
                    </div>
                    {reqs.length === 0 ? (
                      <div className="text-slate-400 py-3 text-center">موردی یافت نشد.</div>
                    ) : (
                      <div className="space-y-2">
                        {reqs.map((r) => (
                          <div key={r.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-tabular font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                                  {r.req_number}
                                </span>
                                <span className="font-semibold">
                                  {r.part_name} ({r.part_code})
                                </span>
                                <span className="text-[11px] text-slate-500">
                                  تعداد: {d(r.requested_qty)} {r.part_unit || 'عدد'}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                {r.warehouse_doc_number && (
                                  <span className="font-mono-tabular text-[11px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                                    حواله: {r.warehouse_doc_number}
                                  </span>
                                )}
                                <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300 text-[11px]">
                                  {r.status === 'delivered'
                                    ? 'تحویل‌شده'
                                    : r.status === 'ready_for_store'
                                      ? 'آماده تحویل انبار'
                                      : r.status === 'rejected'
                                        ? 'ردشده'
                                        : 'در انتظار تایید'}
                                </span>
                              </div>
                            </div>
                            <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                              {r.asset_name && <span>دستگاه: {r.asset_name}</span>}
                              {r.wo_number && <span>دستور کار: {r.wo_number}</span>}
                              <span>تاریخ: {r.created_at_jalali || formatDateTime(r.created_at, prefs)}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {(myReqSection === 'all' || myReqSection === 'delivered_parts') && (
                  <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 p-3.5 space-y-2.5">
                    <div className="font-bold text-emerald-900 dark:text-emerald-200">
                      قطعات تحویل‌شده به من ({d(deliv.length)})
                    </div>
                    {deliv.length === 0 ? (
                      <div className="text-slate-400 py-3 text-center">مورد تحویل‌شده‌ای ثبت نشده است.</div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                              <th className="py-2 px-2 text-right">شماره حواله</th>
                              <th className="py-2 px-2 text-right">کد و نام قطعه</th>
                              <th className="py-2 px-2 text-right">مقدار تحویلی</th>
                              <th className="py-2 px-2 text-right">دستگاه / دستور کار</th>
                              <th className="py-2 px-2 text-right">تاریخ تحویل</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {deliv.map((r) => (
                              <tr key={r.id}>
                                <td className="py-2 px-2 font-mono-tabular font-semibold">
                                  {r.warehouse_doc_number || r.req_number}
                                </td>
                                <td className="py-2 px-2">
                                  {r.part_name} ({r.part_code})
                                </td>
                                <td className="py-2 px-2 font-mono-tabular text-emerald-700 dark:text-emerald-300 font-semibold">
                                  {d(r.delivered_qty || r.requested_qty)} {r.part_unit || 'عدد'}
                                </td>
                                <td className="py-2 px-2 text-slate-500">
                                  {r.asset_name || '—'} {r.wo_number ? `(${r.wo_number})` : ''}
                                </td>
                                <td className="py-2 px-2 font-mono-tabular text-slate-500">
                                  {r.delivered_at_jalali || formatDateTime(r.delivered_at || r.created_at, prefs)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {(myReqSection === 'all' || myReqSection === 'purchase_requests') && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2.5">
                    <div className="font-bold text-slate-900 dark:text-white">
                      درخواست‌های خرید من ({d(prs.length)})
                    </div>
                    {prs.length === 0 ? (
                      <div className="text-slate-400 py-3 text-center">درخواست خریدی ثبت نشده است.</div>
                    ) : (
                      <div className="space-y-2">
                        {prs.map((pr) => (
                          <div key={pr.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-tabular font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                                  {pr.pr_number}
                                </span>
                                <span className="font-semibold">
                                  {pr.part_name} {pr.part_code ? `(${pr.part_code})` : ''}
                                </span>
                                <span className="text-[11px] text-slate-500">
                                  تعداد: {d(pr.requested_qty)} {pr.unit}
                                </span>
                              </div>
                              <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 text-[11px]">
                                {pr.status === 'received'
                                  ? `دریافت شده (${pr.warehouse_doc_number || ''})`
                                  : pr.status === 'ready_for_receive'
                                    ? 'آماده دریافت در انبار'
                                    : pr.status === 'rejected'
                                      ? 'رد شده'
                                      : 'در جریان تایید'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                              {pr.asset_name && <span>دستگاه: {pr.asset_name}</span>}
                              {pr.justification && <span>توجیه: {pr.justification}</span>}
                              <span>تاریخ: {pr.created_at_jalali || formatDateTime(pr.created_at, prefs)}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {(myReqSection === 'all' || myReqSection === 'leave_swaps') && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2.5">
                    <div className="font-bold text-slate-900 dark:text-white">
                      مرخصی و جابه‌جایی شیفت من ({d(lss.length)})
                    </div>
                    {lss.length === 0 ? (
                      <div className="text-slate-400 py-3 text-center">موردی ثبت نشده است.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {lss.map((ls) => {
                          const st = STATUS_BADGE[ls.status] ?? STATUS_BADGE.pending;
                          return (
                            <div
                              key={ls.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2"
                            >
                              <div>
                                <span className="font-semibold">
                                  {ls.request_type === 'swap' ? 'جابه‌جایی شیفت' : 'مرخصی'}
                                </span>{' '}
                                ·{' '}
                                <span className="font-mono-tabular">
                                  {ls.start_date_jalali || formatDate(ls.start_date, prefs)} تا{' '}
                                  {ls.end_date_jalali || formatDate(ls.end_date, prefs)}
                                </span>
                                {ls.replacement_name && (
                                  <span className="text-[11px] text-slate-500 mr-2">
                                    جایگزین: {ls.replacement_name}
                                  </span>
                                )}
                                {ls.reason && <span className="text-[11px] text-slate-500 mr-2">— {ls.reason}</span>}
                              </div>
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${st.cls}`}>
                                {st.label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {(myReqSection === 'all' || myReqSection === 'overtime') && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2.5">
                    <div className="font-bold text-slate-900 dark:text-white">
                      درخواست‌های اضافه‌کار من ({d(ots.length)})
                    </div>
                    {ots.length === 0 ? (
                      <div className="text-slate-400 py-3 text-center">موردی ثبت نشده است.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {ots.map((ot) => {
                          const st = STATUS_BADGE[ot.status] ?? STATUS_BADGE.pending;
                          return (
                            <div
                              key={ot.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2"
                            >
                              <div>
                                <span className="font-semibold">
                                  {OVERTIME_TYPE_LABELS[ot.overtime_type] ?? ot.overtime_type}
                                </span>{' '}
                                ·{' '}
                                <span className="font-mono-tabular">
                                  {ot.overtime_date_jalali || formatDate(ot.overtime_date || ot.work_date, prefs)}
                                </span>{' '}
                                · <span className="font-mono-tabular">{d(ot.hours)} ساعت</span>
                                {ot.reason && <span className="text-[11px] text-slate-500 mr-2">— {ot.reason}</span>}
                              </div>
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${st.cls}`}>
                                {st.label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* TAB 4: MONTHLY SUMMARY, MULTI-FORMAT EXPORT & PRINT PDF */}
      {activeTab === 'summary' && (
        <div className="space-y-5">
          {/* Print Header (visible on print/PDF) */}
          <div className="print-only border-b border-slate-400 pb-3 mb-4">
            <h1 className="text-lg font-bold">
              گزارش ماهانه کارکرد، مرخصی و اضافه‌کار — {summary?.jalali_month_name || ''} {d(jYear)}
            </h1>
            <div className="text-xs text-slate-700 mt-1">
              بازه: {formatDate(summary?.period_start_iso, prefs)} تا {formatDate(summary?.period_end_iso, prefs)} ·
              تهیه‌کننده: {currentUser?.full_name} ({d(currentUser?.personnel_code)}) ·
              تاریخ چاپ: {formatDateTime(new Date().toISOString(), prefs, true)}
            </div>
          </div>

          <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                کارنامه تجمیعی ماه {summary?.jalali_month_name || JALALI_MONTHS_FA[jMonth - 1]} {d(jYear)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular mt-0.5">
                بازه: {formatDate(summary?.period_start_iso, prefs)} تا {formatDate(summary?.period_end_iso, prefs)}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canExportReport && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      void api.exportPersonalEventsReport({
                        format: 'xlsx',
                        personnel_id: canApprove ? selectedPersonId : currentUser?.id,
                        year: jYear,
                        month: jMonth,
                      })
                    }
                    className="px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer"
                  >
                    اکسل چندشیتی (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void api.exportPersonalEventsReport({
                        format: 'csv',
                        personnel_id: canApprove ? selectedPersonId : currentUser?.id,
                        year: jYear,
                        month: jMonth,
                      })
                    }
                    className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 font-medium cursor-pointer"
                  >
                    خروجی CSV
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
              >
                چاپ / خروجی PDF
              </button>
            </div>
          </div>

          {myRow && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-[11px] text-slate-500">ساعات کارکرد ثبت‌شده</div>
                <div className="text-xl font-bold font-mono-tabular mt-1">{d(myRow.work_hours_total)} ساعت</div>
                <div className="text-[11px] text-slate-400 mt-1">{d(myRow.work_reports_count)} گزارش کار</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-[11px] text-slate-500">اضافه‌کار تاییدشده</div>
                <div className="text-xl font-bold font-mono-tabular text-blue-700 dark:text-blue-400 mt-1">
                  {d(myRow.overtime_approved_hours)} ساعت
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  در انتظار تایید: {d(myRow.overtime_pending_hours)} ساعت
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-[11px] text-slate-500">مرخصی تاییدشده</div>
                <div className="text-xl font-bold font-mono-tabular text-amber-700 dark:text-amber-400 mt-1">
                  {d(myRow.leave_approved_hours)} ساعت
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  معادل {d(myRow.leave_approved_days)} روز · در انتظار: {d(myRow.leave_pending_hours)} ساعت
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="text-[11px] text-slate-500">جابه‌جایی شیفت</div>
                <div className="text-xl font-bold font-mono-tabular mt-1">{d(myRow.swap_approved_count)} مورد</div>
                <div className="text-[11px] text-slate-400 mt-1">
                  در انتظار: {d(myRow.swap_pending_count)} مورد
                </div>
              </div>
            </div>
          )}

          {/* Monthly Consolidated Table */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold">
              جدول خلاصه کارکرد ماهانه پرسنل
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 text-right">نام و کد پرسنلی</th>
                    <th className="py-2.5 px-3 text-right">واحد / شیفت</th>
                    <th className="py-2.5 px-3 text-right">کارکرد (ساعت)</th>
                    <th className="py-2.5 px-3 text-right">اضافه‌کار تاییدشده</th>
                    <th className="py-2.5 px-3 text-right">اضافه‌کار منتظر</th>
                    <th className="py-2.5 px-3 text-right">مرخصی (ساعت / روز)</th>
                    <th className="py-2.5 px-3 text-right">جابه‌جایی</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(summary?.rows ?? []).map((r) => (
                    <tr key={r.personnel_id}>
                      <td className="py-2.5 px-3">
                        <div className="font-medium">{r.full_name}</div>
                        <div className="text-[10px] font-mono-tabular text-slate-400">{d(r.personnel_code)}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        {r.org_unit_name || '—'} · شیفت {d(r.shift_code || '—')}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">{d(r.work_hours_total)}</td>
                      <td className="py-2.5 px-3 font-mono-tabular text-blue-700 dark:text-blue-400 font-semibold">
                        {d(r.overtime_approved_hours)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">{d(r.overtime_pending_hours)}</td>
                      <td className="py-2.5 px-3 font-mono-tabular">
                        {d(r.leave_approved_hours)} س ({d(r.leave_approved_days)} روز)
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">{d(r.swap_approved_count)}</td>
                    </tr>
                  ))}
                  {(summary?.rows ?? []).length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400">
                        اطلاعاتی برای این ماه یافت نشد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="print-only pt-8 grid grid-cols-3 gap-8 text-center text-xs text-slate-700">
            <div className="border-t border-slate-400 pt-2">امضای پرسنل</div>
            <div className="border-t border-slate-400 pt-2">تایید سرپرست واحد</div>
            <div className="border-t border-slate-400 pt-2">تایید مدیریت کارخانه / اداری</div>
          </div>
        </div>
      )}
    </div>
  );
}
