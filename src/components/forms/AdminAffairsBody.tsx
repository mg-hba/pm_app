import { useCallback, useEffect, useMemo, useState } from 'react';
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
  AdminAffairsSettings,
  AttachmentItem,
  LeaveSwapItem,
  OvertimeRecord,
  PersonnelDossierItem,
  PersonnelMember,
} from '../../types/pm';
import { JalaliDatePicker } from '../JalaliDatePicker';

interface AdminAffairsBodyProps {
  initialDossiers: PersonnelDossierItem[];
  personnel: PersonnelMember[];
  initialLeaveSwaps: LeaveSwapItem[];
  initialOvertimeItems: OvertimeRecord[];
  initialAttachments?: AttachmentItem[];
  initialSettings: AdminAffairsSettings;
  initialTab?: string;
  currentUser?: PersonnelMember | null;
  prefs?: UserLocalePrefs;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

type AdminTab = 'approvals' | 'dossiers' | 'settings';

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  pending: {
    label: 'در انتظار تایید',
    cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  },
  approved: {
    label: 'تایید شده',
    cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  },
  rejected: {
    label: 'رد شده',
    cls: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300',
  },
};

const OVERTIME_TYPE_LABELS: Record<string, string> = {
  regular: 'عادی',
  holiday: 'تعطیل‌کاری',
  night: 'شب‌کاری',
  emergency: 'اضطراری (EM)',
};

export function AdminAffairsBody({
  initialDossiers,
  personnel,
  initialLeaveSwaps,
  initialOvertimeItems,
  initialAttachments = [],
  initialSettings,
  initialTab,
  currentUser = null,
  prefs = DEFAULT_PREFS,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: AdminAffairsBodyProps) {
  const canApprove = canUserDo(currentUser, 'admin_affairs', 'approve');
  const canEdit =
    canUserDo(currentUser, 'admin_affairs', 'edit') || canUserDo(currentUser, 'admin_affairs', 'create');
  const canDelete = canUserDo(currentUser, 'admin_affairs', 'delete');

  const resolvedInitialTab: AdminTab =
    initialTab === 'dossiers' || initialTab === 'settings' ? initialTab : 'approvals';

  const [tab, setTab] = useState<AdminTab>(resolvedInitialTab);
  const [dossiers, setDossiers] = useState<PersonnelDossierItem[]>(initialDossiers);
  const [leaveSwaps, setLeaveSwaps] = useState<LeaveSwapItem[]>(initialLeaveSwaps);
  const [overtimeItems, setOvertimeItems] = useState<OvertimeRecord[]>(initialOvertimeItems);
  const [settings, setSettings] = useState<AdminAffairsSettings>(initialSettings);
  const [busy, setBusy] = useState(false);

  // Approvals Inbox state
  const [approvalStatusFilter, setApprovalStatusFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>(
    'pending',
  );
  const [approvalCategoryFilter, setApprovalCategoryFilter] = useState<'all' | 'leave_swaps' | 'overtime'>('all');
  const [approvalSearch, setApprovalSearch] = useState('');
  const [otReviewNotes, setOtReviewNotes] = useState<Record<number, string>>({});

  // Dossiers state
  const [dossierSearch, setDossierSearch] = useState('');
  const [selectedPersonId, setSelectedPersonId] = useState<number>(
    initialDossiers[0]?.personnel_id ?? personnel[0]?.id ?? 0,
  );
  const [dossierDraft, setDossierDraft] = useState<Partial<PersonnelDossierItem>>({});
  const [attachments, setAttachments] = useState<AttachmentItem[]>(initialAttachments);

  // Settings extensions helper
  const [allowedExtText, setAllowedExtText] = useState(
    (initialSettings.allowed_dossier_attachments || ['pdf', 'jpg', 'png', 'docx']).join(', '),
  );

  const selectedDossier = useMemo(
    () => dossiers.find((d) => d.personnel_id === selectedPersonId) ?? null,
    [dossiers, selectedPersonId],
  );

  useEffect(() => {
    if (selectedDossier) {
      setDossierDraft({ ...selectedDossier });
    } else if (selectedPersonId) {
      const p = personnel.find((x) => x.id === selectedPersonId);
      setDossierDraft({
        personnel_id: selectedPersonId,
        first_name: p?.first_name || '',
        last_name: p?.last_name || '',
        full_name: p?.full_name || '',
        personnel_code: p?.personnel_code || '',
        national_code: '',
        insurance_no: '',
        contract_type: '',
        hire_date: '',
        education: '',
        job_grade: '',
        bank_account: '',
        emergency_contact: '',
        admin_notes: '',
        disciplinary_notes: '',
      });
    }
  }, [selectedDossier, selectedPersonId, personnel]);

  const loadPersonAttachments = useCallback(
    async (pid: number) => {
      if (!pid) {
        setAttachments([]);
        return;
      }
      try {
        const res = await api.listAttachments('personnel_dossier', pid);
        setAttachments(res.items);
      } catch {
        // Fallback filter if initial attachments exist
        setAttachments(initialAttachments.filter((a) => a.entity_id === pid));
      }
    },
    [initialAttachments],
  );

  useEffect(() => {
    if (tab === 'dossiers' && selectedPersonId) {
      void loadPersonAttachments(selectedPersonId);
    }
  }, [tab, selectedPersonId, loadPersonAttachments]);

  const reloadAll = useCallback(async () => {
    try {
      const [dosRes, lsRes, otRes, setRes] = await Promise.all([
        api.listPersonnelDossiers(),
        api.listLeaveSwaps(),
        api.listOvertime(),
        api.getAdminAffairsSettings(),
      ]);
      setDossiers(dosRes.items);
      setLeaveSwaps(lsRes.items);
      setOvertimeItems(otRes.items);
      setSettings(setRes.settings);
      setAllowedExtText(
        (setRes.settings.allowed_dossier_attachments || ['pdf', 'jpg', 'png', 'docx']).join(', '),
      );
      if (selectedPersonId) {
        await loadPersonAttachments(selectedPersonId);
      }
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بارگذاری اطلاعات امور اداری');
    }
  }, [selectedPersonId, loadPersonAttachments, onNotifyError]);

  const handleSaveDossier = useCallback(async () => {
    if (!canEdit) {
      onNotifyError('دسترسی ویرایش پرونده پرسنلی را ندارید.');
      return;
    }
    if (!selectedPersonId) {
      onNotifyError('لطفاً یک پرسنل انتخاب کنید.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.savePersonnelDossier({
        ...dossierDraft,
        personnel_id: selectedPersonId,
      });
      setDossiers((prev) => {
        const exists = prev.some((d) => d.personnel_id === res.item.personnel_id);
        return exists
          ? prev.map((d) => (d.personnel_id === res.item.personnel_id ? res.item : d))
          : [...prev, res.item];
      });
      onNotifySaved('پرونده پرسنلی با موفقیت ذخیره شد.');
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره پرونده پرسنلی');
    } finally {
      setBusy(false);
    }
  }, [canEdit, selectedPersonId, dossierDraft, onNotifySaved, onNotifyError, onDataMutated]);

  const handleSaveSettings = useCallback(async () => {
    if (!canEdit) {
      onNotifyError('دسترسی ویرایش تنظیمات امور اداری را ندارید.');
      return;
    }
    setBusy(true);
    try {
      const allowedList = allowedExtText
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean);
      const res = await api.saveAdminAffairsSettings({
        ...settings,
        allowed_dossier_attachments: allowedList.length > 0 ? allowedList : ['pdf', 'jpg', 'png'],
      });
      setSettings(res.settings);
      onNotifySaved('تنظیمات امور اداری با موفقیت ذخیره شد.');
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره تنظیمات امور اداری');
    } finally {
      setBusy(false);
    }
  }, [canEdit, settings, allowedExtText, onNotifySaved, onNotifyError, onDataMutated]);

  useEffect(() => {
    onRegisterSave(async () => {
      if (tab === 'dossiers') {
        await handleSaveDossier();
      } else if (tab === 'settings') {
        await handleSaveSettings();
      } else {
        onNotifySaved('تایید و رد درخواست‌ها در لحظه ثبت می‌شود.');
      }
    });
    onRegisterCancel(() => {
      if (selectedDossier) setDossierDraft({ ...selectedDossier });
    });
  }, [tab, handleSaveDossier, handleSaveSettings, selectedDossier, onRegisterSave, onRegisterCancel, onNotifySaved]);

  const pendingLeaveCount = leaveSwaps.filter((x) => x.status === 'pending').length;
  const pendingOtCount = overtimeItems.filter((x) => x.status === 'pending').length;

  const filteredLeaveSwaps = useMemo(() => {
    const q = approvalSearch.trim().toLowerCase();
    return leaveSwaps.filter((item) => {
      if (approvalStatusFilter !== 'all' && item.status !== approvalStatusFilter) return false;
      if (!q) return true;
      return (
        (item.person_name || '').toLowerCase().includes(q) ||
        (item.personnel_code || '').toLowerCase().includes(q) ||
        (item.replacement_name || '').toLowerCase().includes(q) ||
        (item.reason || '').toLowerCase().includes(q)
      );
    });
  }, [leaveSwaps, approvalStatusFilter, approvalSearch]);

  const filteredOvertime = useMemo(() => {
    const q = approvalSearch.trim().toLowerCase();
    return overtimeItems.filter((item) => {
      if (approvalStatusFilter !== 'all' && item.status !== approvalStatusFilter) return false;
      if (!q) return true;
      return (
        (item.person_name || '').toLowerCase().includes(q) ||
        (item.personnel_code || '').toLowerCase().includes(q) ||
        (item.reason || '').toLowerCase().includes(q) ||
        (item.org_unit_name || '').toLowerCase().includes(q)
      );
    });
  }, [overtimeItems, approvalStatusFilter, approvalSearch]);

  const filteredDossiers = useMemo(() => {
    const q = dossierSearch.trim().toLowerCase();
    if (!q) return dossiers;
    return dossiers.filter(
      (d) =>
        d.full_name.toLowerCase().includes(q) ||
        d.personnel_code.toLowerCase().includes(q) ||
        (d.national_code || '').toLowerCase().includes(q) ||
        (d.org_unit_name || '').toLowerCase().includes(q) ||
        (d.role_title || '').toLowerCase().includes(q),
    );
  }, [dossiers, dossierSearch]);

  const handleLeaveStatus = async (item: LeaveSwapItem, status: 'approved' | 'rejected') => {
    setBusy(true);
    try {
      const res = await api.updateLeaveSwapStatus(item.id, status);
      setLeaveSwaps((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
      onNotifySaved(
        status === 'approved' ? 'درخواست مرخصی/جابه‌جایی تایید شد.' : 'درخواست مرخصی/جابه‌جایی رد شد.',
      );
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت درخواست');
    } finally {
      setBusy(false);
    }
  };

  const handleOvertimeStatus = async (item: OvertimeRecord, status: 'approved' | 'rejected') => {
    setBusy(true);
    try {
      const res = await api.updateOvertimeStatus(item.id, status, otReviewNotes[item.id] || '');
      setOvertimeItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
      onNotifySaved(status === 'approved' ? 'اضافه‌کاری تایید شد.' : 'اضافه‌کاری رد شد.');
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت اضافه‌کاری');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadAttachment = async (file: File) => {
    if (!selectedPersonId) return;
    setBusy(true);
    try {
      const res = await api.uploadAttachment('personnel_dossier', selectedPersonId, file);
      setAttachments((prev) => [res.item, ...prev]);
      onNotifySaved('فایل ضمیمه به پرونده پرسنلی اضافه شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بارگذاری پیوست پرونده');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAttachment = async (attId: number) => {
    setBusy(true);
    try {
      await api.deleteAttachment(attId);
      setAttachments((prev) => prev.filter((a) => a.id !== attId));
      onNotifySaved('فایل پیوست حذف شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در حذف پیوست');
    } finally {
      setBusy(false);
    }
  };

  const canActOnPerson = (personId: number) => {
    if (!canApprove) return false;
    if (currentUser?.is_developer) return true;
    return currentUser?.id !== personId;
  };

  return (
    <div className="space-y-4">
      {/* Top Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab('approvals')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
              tab === 'approvals'
                ? 'bg-blue-700 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <span>کارتابل تایید مرخصی و اضافه‌کار</span>
            {pendingLeaveCount + pendingOtCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 font-mono-tabular text-[10px] font-bold">
                {formatDigits(pendingLeaveCount + pendingOtCount, prefs.digits)}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('dossiers')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              tab === 'dossiers'
                ? 'bg-blue-700 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            پرونده پرسنلی ({formatDigits(dossiers.length, prefs.digits)})
          </button>
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
              tab === 'settings'
                ? 'bg-blue-700 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            تنظیمات امور اداری
          </button>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void reloadAll()}
          className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          بروزرسانی
        </button>
      </div>

      {/* TAB 1: Leave/Swap & Overtime Approval Inbox */}
      {tab === 'approvals' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={approvalSearch}
              onChange={(e) => setApprovalSearch(e.target.value)}
              placeholder="جستجوی پرسنل، کد پرسنلی، واحد یا شرح..."
              className="flex-1 min-w-[220px] px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            />
            <select
              value={approvalCategoryFilter}
              onChange={(e) =>
                setApprovalCategoryFilter(e.target.value as 'all' | 'leave_swaps' | 'overtime')
              }
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="all">همه موارد (مرخصی، جابه‌جایی و اضافه‌کار)</option>
              <option value="leave_swaps">فقط مرخصی و جابه‌جایی ({formatDigits(pendingLeaveCount, prefs.digits)})</option>
              <option value="overtime">فقط اضافه‌کاری ({formatDigits(pendingOtCount, prefs.digits)})</option>
            </select>
            <select
              value={approvalStatusFilter}
              onChange={(e) =>
                setApprovalStatusFilter(e.target.value as 'pending' | 'approved' | 'rejected' | 'all')
              }
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
            >
              <option value="pending">در انتظار تایید</option>
              <option value="approved">تایید شده</option>
              <option value="rejected">رد شده</option>
              <option value="all">همه وضعیت‌ها</option>
            </select>
          </div>

          {(approvalCategoryFilter === 'all' || approvalCategoryFilter === 'leave_swaps') && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-2.5">
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                درخواست‌های مرخصی و جابه‌جایی شیفت ({formatDigits(filteredLeaveSwaps.length, prefs.digits)})
              </div>
              {filteredLeaveSwaps.length === 0 ? (
                <div className="text-xs text-slate-500 py-4 text-center">موردی یافت نشد.</div>
              ) : (
                <div className="space-y-2">
                  {filteredLeaveSwaps.map((item) => {
                    const badge = STATUS_BADGE[item.status] || STATUS_BADGE.pending;
                    return (
                      <div
                        key={item.id}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900 dark:text-white">
                              {item.person_name} ({item.personnel_code})
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">
                              {item.request_type === 'swap' ? 'جابه‌جایی / جایگزینی شیفت' : 'مرخصی'}
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>
                              از {formatDate(item.start_date, prefs)} ({item.start_time || '00:00'}) تا{' '}
                              {formatDate(item.end_date, prefs)} ({item.end_time || '23:59'})
                            </span>
                            {item.replacement_name && <span>جایگزین: {item.replacement_name}</span>}
                            {item.approver_name && <span>تاییدکننده: {item.approver_name}</span>}
                          </div>
                          {item.reason && <div className="text-slate-600 dark:text-slate-300">{item.reason}</div>}
                        </div>

                        {item.status === 'pending' && canActOnPerson(item.personnel_id) && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleLeaveStatus(item, 'approved')}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 cursor-pointer"
                            >
                              تایید
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleLeaveStatus(item, 'rejected')}
                              className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 cursor-pointer"
                            >
                              رد
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {(approvalCategoryFilter === 'all' || approvalCategoryFilter === 'overtime') && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-2.5">
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                درخواست‌های اضافه‌کاری ({formatDigits(filteredOvertime.length, prefs.digits)})
              </div>
              {filteredOvertime.length === 0 ? (
                <div className="text-xs text-slate-500 py-4 text-center">موردی یافت نشد.</div>
              ) : (
                <div className="space-y-2">
                  {filteredOvertime.map((ot) => {
                    const badge = STATUS_BADGE[ot.status] || STATUS_BADGE.pending;
                    return (
                      <div
                        key={ot.id}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-1 flex-1 min-w-[240px]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900 dark:text-white">
                              {ot.person_name} ({ot.personnel_code})
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">
                              {OVERTIME_TYPE_LABELS[ot.overtime_type] || ot.overtime_type}
                            </span>
                            <span className="font-mono-tabular font-semibold text-blue-700 dark:text-blue-300">
                              {formatDigits(ot.hours, prefs.digits)} ساعت
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>
                              تاریخ: {formatDate(ot.work_date, prefs)} ({ot.start_time} تا {ot.end_time})
                            </span>
                            {ot.org_unit_name && <span>واحد: {ot.org_unit_name}</span>}
                            {ot.wo_number && <span>دستور کار: {ot.wo_number}</span>}
                            {ot.approver_name && <span>بررسی‌کننده: {ot.approver_name}</span>}
                          </div>
                          {ot.reason && <div className="text-slate-600 dark:text-slate-300">{ot.reason}</div>}
                          {ot.review_notes && (
                            <div className="text-[11px] text-slate-500">یادداشت تایید: {ot.review_notes}</div>
                          )}
                        </div>

                        {ot.status === 'pending' && canActOnPerson(ot.personnel_id) && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="text"
                              value={otReviewNotes[ot.id] ?? ''}
                              onChange={(e) => setOtReviewNotes((m) => ({ ...m, [ot.id]: e.target.value }))}
                              placeholder="یادداشت اداری..."
                              className="w-40 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleOvertimeStatus(ot, 'approved')}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 cursor-pointer"
                            >
                              تایید
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleOvertimeStatus(ot, 'rejected')}
                              className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 cursor-pointer"
                            >
                              رد
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Personnel Dossiers & Attachments */}
      {tab === 'dossiers' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Scoped Personnel List */}
          <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3 space-y-2.5 h-fit">
            <input
              type="text"
              value={dossierSearch}
              onChange={(e) => setDossierSearch(e.target.value)}
              placeholder="جستجوی پرسنل، کد ملی یا واحد..."
              className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
            <div className="space-y-1 max-h-[460px] overflow-y-auto">
              {filteredDossiers.length === 0 ? (
                <div className="text-xs text-slate-500 py-6 text-center">پرسنلی در محدوده دسترسی یافت نشد.</div>
              ) : (
                filteredDossiers.map((d) => {
                  const active = d.personnel_id === selectedPersonId;
                  return (
                    <button
                      key={d.personnel_id}
                      type="button"
                      onClick={() => setSelectedPersonId(d.personnel_id)}
                      className={`w-full text-right p-2.5 rounded-lg border transition-colors cursor-pointer ${
                        active
                          ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-900 dark:text-white">{d.full_name}</span>
                        <span className="font-mono-tabular text-[11px] text-slate-500">
                          {d.personnel_code}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {d.role_title || 'بدون سمت'} • {d.org_unit_name || 'بدون واحد'}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Selected Dossier Editor & Attachments */}
          <div className="lg:col-span-8 space-y-4">
            {selectedPersonId ? (
              <>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        پرونده پرسنلی: {dossierDraft.full_name || '—'}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        کد پرسنلی: {dossierDraft.personnel_code || '—'} • آخرین بروزرسانی:{' '}
                        {dossierDraft.updated_at ? formatDateTime(dossierDraft.updated_at, prefs) : 'ثبت نشده'}
                      </div>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveDossier()}
                        className="px-4 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800 cursor-pointer"
                      >
                        ذخیره پرونده پرسنلی
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">کد ملی</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={dossierDraft.national_code || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, national_code: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">شماره بیمه</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={dossierDraft.insurance_no || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, insurance_no: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">نوع قرارداد</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={dossierDraft.contract_type || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, contract_type: e.target.value }))}
                        placeholder="رسمی / قراردادی / پیمانی..."
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">تاریخ استخدام (جلالی)</label>
                      <JalaliDatePicker
                        value={dossierDraft.hire_date || ''}
                        onChange={(iso) => setDossierDraft((d) => ({ ...d, hire_date: iso }))}
                        prefs={prefs}
                        disabled={!canEdit}
                        clearable
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">مدرک و رشته تحصیلی</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={dossierDraft.education || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, education: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">گروه شغلی / پایه</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={dossierDraft.job_grade || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, job_grade: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">شماره حساب / شبا</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={dossierDraft.bank_account || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, bank_account: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-slate-500 mb-1">تماس اضطراری</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={dossierDraft.emergency_contact || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, emergency_contact: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] text-slate-500 mb-1">توضیحات اداری</label>
                      <textarea
                        rows={2}
                        disabled={!canEdit}
                        value={dossierDraft.admin_notes || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, admin_notes: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] text-slate-500 mb-1">سوابق تشویق / تذکر انضباطی</label>
                      <textarea
                        rows={2}
                        disabled={!canEdit}
                        value={dossierDraft.disciplinary_notes || ''}
                        onChange={(e) => setDossierDraft((d) => ({ ...d, disciplinary_notes: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>
                </div>

                {/* Attachments Panel */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      مدارک و فایل‌های پیوست پرونده ({formatDigits(attachments.length, prefs.digits)})
                    </div>
                    {canEdit && (
                      <label className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer">
                        <span>+ پیوست مدرک جدید</span>
                        <input
                          type="file"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadAttachment(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                  </div>

                  {attachments.length === 0 ? (
                    <div className="text-xs text-slate-500 py-3">مدرکی پیوست نشده است.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {attachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs"
                        >
                          <div>
                            <div className="font-medium text-slate-800 dark:text-slate-100">
                              {att.original_name}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {formatDigits(Math.max(1, Math.round(att.size_bytes / 1024)), prefs.digits)} کیلوبایت •{' '}
                              {formatDateTime(att.created_at, prefs)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void api.downloadFile(att.download_url, att.original_name)}
                              className="px-2.5 py-1 rounded bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 cursor-pointer"
                            >
                              دانلود
                            </button>
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteAttachment(att.id)}
                                className="px-2.5 py-1 rounded bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300 cursor-pointer"
                              >
                                حذف
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
                یک پرسنل از لیست سمت راست انتخاب کنید.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Administrative Affairs Settings */}
      {tab === 'settings' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-4">
          <div className="text-xs font-bold text-slate-900 dark:text-white">
            تنظیمات اختصاصی امور اداری و کارکرد
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">ساعت کار روزانه پیش‌فرض</label>
              <input
                type="number"
                min={1}
                max={24}
                step="0.5"
                disabled={!canEdit}
                value={settings.default_daily_work_hours}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, default_daily_work_hours: Number(e.target.value) }))
                }
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">سقف مجاز اضافه‌کاری ماهانه (ساعت)</label>
              <input
                type="number"
                min={0}
                step="1"
                disabled={!canEdit}
                value={settings.monthly_overtime_cap_hours}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, monthly_overtime_cap_hours: Number(e.target.value) }))
                }
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">بایگانی خودکار موارد ردشده (روز)</label>
              <input
                type="number"
                min={1}
                step="1"
                disabled={!canEdit}
                value={settings.auto_archive_rejected_days}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, auto_archive_rejected_days: Number(e.target.value) }))
                }
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={settings.require_supervisor_before_hr}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, require_supervisor_before_hr: e.target.checked }))
                }
              />
              <span>الزام تایید سرپرست مستقیم پیش از تایید نهایی امور اداری</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={settings.require_replacement_for_swap}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, require_replacement_for_swap: e.target.checked }))
                }
              />
              <span>الزامی بودن انتخاب پرسنل جایگزین در جابه‌جایی شیفت</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 text-xs">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">
                پسوندهای مجاز پیوست مدارک پرسنلی (با کاما جدا شود)
              </label>
              <input
                type="text"
                dir="ltr"
                disabled={!canEdit}
                value={allowedExtText}
                onChange={(e) => setAllowedExtText(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">یادداشت / آیین‌نامه امور اداری</label>
              <textarea
                rows={3}
                disabled={!canEdit}
                value={settings.hr_notes || ''}
                onChange={(e) => setSettings((s) => ({ ...s, hr_notes: e.target.value }))}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          {canEdit && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveSettings()}
                className="px-4 py-2 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800 cursor-pointer"
              >
                ذخیره تنظیمات امور اداری
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
