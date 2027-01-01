import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { api } from '../../api/client';
import type {
  AssetNode,
  AttachmentItem,
  ClosureSettings,
  CustomFieldDefinition,
  DocumentEditHistoryEntry,
  EmDispatchPreview,
  EmLog,
  FormId,
  PersonnelMember,
  SparePart,
} from '../../types/pm';
import { canUserDo, DEFAULT_PREFS, formatDateTime, formatDigits, type UserLocalePrefs } from '../../i18n';
import { getCurrentTehranDateTimeLocal } from '../../utils/jalali';
import { JalaliDatePicker, JalaliDateTimePicker } from '../JalaliDatePicker';
import { SectionActionFooter } from '../SectionActionFooter';
import { SectionDataTools } from '../SectionDataTools';
import { TreeBrowser } from '../TreeBrowser';

interface EmLogsBodyProps {
  initialLogs: EmLog[];
  assets: AssetNode[];
  assetsTree?: AssetNode[];
  personnel?: PersonnelMember[];
  spareParts?: SparePart[];
  initialAttachments?: AttachmentItem[];
  customFields?: CustomFieldDefinition[];
  initialClosureSettings?: ClosureSettings;
  currentUser?: PersonnelMember | null;
  disciplines?: string[];
  hidePartsDetail?: boolean;
  prefillAssetId?: number | string | null;
  prefs?: UserLocalePrefs;
  onOpenRelatedForm?: (formId: FormId, params?: Record<string, string | number>) => void;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

function generateTxKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `em-${crypto.randomUUID()}`;
  }
  return `em-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const DEFAULT_DISCIPLINES = ['برقی', 'مکانیکی', 'هیدرولیک', 'ابزار دقیق', 'تاسیسات', 'نرم‌افزار / PLC', 'سایر'];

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

export function EmLogsBody({
  initialLogs,
  assets,
  assetsTree: propAssetsTree,
  personnel: initialPersonnel = [],
  initialAttachments = [],
  customFields = [],
  currentUser = null,
  disciplines: propDisciplines = DEFAULT_DISCIPLINES,
  prefillAssetId,
  prefs = DEFAULT_PREFS,
  onOpenRelatedForm,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: EmLogsBodyProps) {
  const canCreateEm = canUserDo(currentUser, 'em_logs', 'create');
  const canEditEm = canUserDo(currentUser, 'em_logs', 'edit');
  const canViewWorkOrders = canUserDo(currentUser, 'work_orders', 'view');

  const resolvedAssetsTree = useMemo(
    () => (propAssetsTree && propAssetsTree.length > 0 ? propAssetsTree : buildAssetsTreeFromFlat(assets)),
    [propAssetsTree, assets],
  );
  const availableDisciplines = propDisciplines.length > 0 ? propDisciplines : DEFAULT_DISCIPLINES;

  const [logs, setLogs] = useState<EmLog[]>(initialLogs);
  const [personnelList, setPersonnelList] = useState<PersonnelMember[]>(initialPersonnel);
  const [attachments, setAttachments] = useState<AttachmentItem[]>(initialAttachments);
  const defaultAssetId = Number(prefillAssetId) || assets[0]?.id || 1;

  const [assetNodeId, setAssetNodeId] = useState<number>(defaultAssetId);
  const [selectedDisciplines, setSelectedDisciplines] = useState<string[]>([availableDisciplines[0] ?? 'برقی']);
  const [dispatchPreview, setDispatchPreview] = useState<EmDispatchPreview | null>(null);
  const [taggedIds, setTaggedIds] = useState<number[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  const [txKey, setTxKey] = useState<string>(generateTxKey);
  const [title, setTitle] = useState('');
  const [failureMode, setFailureMode] = useState('');
  const [rootCause, setRootCause] = useState('');
  const [actionTaken, setActionTaken] = useState('');
  const [startedAt, setStartedAt] = useState(getCurrentTehranDateTimeLocal);
  const [endedAt, setEndedAt] = useState('');
  const [reportedBy, setReportedBy] = useState('');
  const [reportedByCustom, setReportedByCustom] = useState('');
  const [createWo, setCreateWo] = useState(true);
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [uploadTargetId, setUploadTargetId] = useState<number | null>(null);
  const emFileRef = useRef<HTMLInputElement | null>(null);

  // Inline Stop Resolution Form per active EM log
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const [resActionTaken, setResActionTaken] = useState('');
  const [resRootCause, setResRootCause] = useState('');
  const [resWorkHours, setResWorkHours] = useState<number>(1);
  const [resEndedAt, setResEndedAt] = useState(getCurrentTehranDateTimeLocal);

  // Archive toggle + Edit / Progress / Audit History / Closure Review per EM
  const [includeArchived, setIncludeArchived] = useState(false);
  const [creatingEm, setCreatingEm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editFailureMode, setEditFailureMode] = useState('');
  const [editRootCause, setEditRootCause] = useState('');
  const [editActionTaken, setEditActionTaken] = useState('');
  const [editReportedBy, setEditReportedBy] = useState('');
  const [editStartedAt, setEditStartedAt] = useState('');
  const [editEndedAt, setEditEndedAt] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [progressId, setProgressId] = useState<number | null>(null);
  const [progressNote, setProgressNote] = useState('');
  const [progressHours, setProgressHours] = useState<number>(0.5);
  const [savingProgress, setSavingProgress] = useState(false);

  const [historyOpenId, setHistoryOpenId] = useState<number | null>(null);
  const [historyItems, setHistoryItems] = useState<Record<number, DocumentEditHistoryEntry[]>>({});
  const [historyLoadingId, setHistoryLoadingId] = useState<number | null>(null);
  const [closureNotesByEm, setClosureNotesByEm] = useState<Record<number, string>>({});
  const [reviewingClosureId, setReviewingClosureId] = useState<number | null>(null);

  useEffect(() => {
    if (personnelList.length === 0) {
      void api
        .listPersonnel()
        .then((res) => setPersonnelList(res.items))
        .catch(() => {
          // ignore
        });
    }
  }, [personnelList.length]);

  useEffect(() => {
    let active = true;
    setPreviewLoading(true);
    void api
      .previewEmDispatch(assetNodeId, selectedDisciplines, startedAt)
      .then((res) => {
        if (!active) return;
        setDispatchPreview(res);
        setTaggedIds(res.auto_tagged_ids);
      })
      .catch(() => {
        if (active) setDispatchPreview(null);
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [assetNodeId, selectedDisciplines, startedAt]);

  const reload = async (withArchived = includeArchived) => {
    const [res, attRes] = await Promise.all([api.listEmLogs(withArchived), api.listAttachments('em_log')]);
    setLogs(res.items);
    setAttachments(attRes.items);
  };

  useEffect(() => {
    void reload(includeArchived);
  }, [includeArchived]);

  const handleUploadAttachment = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !uploadTargetId) return;
    try {
      await api.uploadAttachment('em_log', uploadTargetId, file);
      await reload();
      onNotifySaved(`پیوست «${file.name}» روی دیسک خارجی ذخیره شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در آپلود پیوست');
    }
  };

  const toggleDiscipline = (disc: string) => {
    setSelectedDisciplines((prev) => {
      if (prev.includes(disc)) {
        const next = prev.filter((d) => d !== disc);
        return next.length > 0 ? next : [disc];
      }
      return [...prev, disc];
    });
  };

  const toggleTaggedTech = (pid: number) => {
    setTaggedIds((prev) => (prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid]));
  };

  const submitNewEmLog = async () => {
    if (!canCreateEm) {
      onNotifyError('شما مجوز ثبت خرابی جدید در این بخش را ندارید.');
      return;
    }
    if (!title.trim()) {
      onNotifyError('شرح خرابی اضطراری را وارد کنید.');
      return;
    }
    setCreatingEm(true);
    try {
      const finalReporter = reportedBy === '__custom__' ? reportedByCustom.trim() : reportedBy;
      const res = await api.createEmLog({
        asset_node_id: assetNodeId,
        tx_key: txKey,
        title,
        disciplines: selectedDisciplines,
        tagged_personnel_ids: taggedIds,
        failure_mode: failureMode,
        root_cause: rootCause,
        action_taken: actionTaken,
        started_at: startedAt,
        ended_at: endedAt || null,
        reported_by: finalReporter,
        create_work_order: createWo,
        custom_fields: customValues,
      });
      setTitle('');
      setFailureMode('');
      setRootCause('');
      setActionTaken('');
      setEndedAt('');
      setCustomValues({});
      setTxKey(generateTxKey());
      await reload();
      onDataMutated();
      const docPart = res.item.doc_number ? ` (شماره سند: ${res.item.doc_number})` : '';
      const notifMsg = res.item.notifications_sent
        ? ` و برای ${res.item.notifications_sent} نفر اعلان ارسال شد.`
        : '';
      onNotifySaved(`گزارش توقف اضطراری${docPart} ثبت و دستور کار تعمیرات صادر شد${notifMsg}`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت خرابی اضطراری');
    } finally {
      setCreatingEm(false);
    }
  };

  const resetNewEmForm = () => {
    setTitle('');
    setFailureMode('');
    setRootCause('');
    setActionTaken('');
    setEndedAt('');
    setCustomValues({});
    setTxKey(generateTxKey());
  };

  useEffect(() => {
    onRegisterSave(submitNewEmLog);

    onRegisterCancel(() => {
      resetNewEmForm();
      onNotifySaved('فرم خرابی بازنشانی شد.');
    });
  }, [
    assetNodeId,
    txKey,
    selectedDisciplines,
    taggedIds,
    title,
    failureMode,
    rootCause,
    actionTaken,
    startedAt,
    endedAt,
    reportedBy,
    reportedByCustom,
    createWo,
    customValues,
    onRegisterSave,
    onRegisterCancel,
    onNotifySaved,
    onNotifyError,
    onDataMutated,
  ]);

  const handleConfirmResolve = async (em: EmLog) => {
    if (!resActionTaken.trim()) {
      onNotifyError('شرح اقدام انجام‌شده برای پایان توقف را وارد کنید.');
      return;
    }
    try {
      const res = await api.resolveEmLog(em.id, {
        action_taken: resActionTaken.trim(),
        root_cause: resRootCause.trim(),
        work_hours: resWorkHours,
        ended_at: resEndedAt,
      });
      setResolvingId(null);
      setResActionTaken('');
      setResRootCause('');
      await reload();
      onDataMutated();
      if (res.item.closure_status === 'pending_closure') {
        onNotifySaved(`فرم پایان توقف «${em.title}» ثبت و برای تایید سلسله‌مراتب ارسال شد.`);
      } else {
        onNotifySaved(`فرم پایان توقف «${em.title}» ثبت، وضعیت تجهیز فعال و پرونده بایگانی شد.`);
      }
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت فرم پایان توقف');
    }
  };

  const handleStartEditEm = (em: EmLog) => {
    setEditingId(em.id);
    setEditTitle(em.title);
    setEditFailureMode(em.failure_mode || '');
    setEditRootCause(em.root_cause || '');
    setEditActionTaken(em.action_taken || '');
    setEditReportedBy(em.reported_by || '');
    setEditStartedAt(em.started_at || '');
    setEditEndedAt(em.ended_at || '');
  };

  const handleSaveEditEm = async (em: EmLog) => {
    if (!editTitle.trim()) {
      onNotifyError('عنوان خرابی نمی‌تواند خالی باشد.');
      return;
    }
    setSavingEdit(true);
    try {
      await api.updateEmLog(em.id, {
        title: editTitle.trim(),
        failure_mode: editFailureMode.trim(),
        root_cause: editRootCause.trim(),
        action_taken: editActionTaken.trim(),
        reported_by: editReportedBy.trim(),
        started_at: editStartedAt || em.started_at,
        ended_at: editEndedAt || null,
      });
      setEditingId(null);
      await reload();
      if (historyOpenId === em.id) {
        const hist = await api.getEditHistory('em_log', em.id);
        setHistoryItems((prev) => ({ ...prev, [em.id]: hist.items }));
      }
      onDataMutated();
      onNotifySaved(`تغییرات سند ${em.doc_number || `#${em.id}`} ثبت و در تاریخچه ویرایش ذخیره شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ویرایش گزارش خرابی');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveProgressEm = async (em: EmLog) => {
    if (!progressNote.trim()) {
      onNotifyError('شرح پیشرفت کار انجام‌شده را وارد کنید.');
      return;
    }
    setSavingProgress(true);
    try {
      await api.logEmProgress(em.id, { note: progressNote.trim(), hours_spent: progressHours || 0 });
      setProgressId(null);
      setProgressNote('');
      await reload();
      onDataMutated();
      onNotifySaved(`پیشرفت کار برای سند ${em.doc_number || `#${em.id}`} ثبت شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت پیشرفت کار');
    } finally {
      setSavingProgress(false);
    }
  };

  const toggleEditHistory = async (emId: number) => {
    if (historyOpenId === emId) {
      setHistoryOpenId(null);
      return;
    }
    setHistoryOpenId(emId);
    setHistoryLoadingId(emId);
    try {
      const res = await api.getEditHistory('em_log', emId);
      setHistoryItems((prev) => ({ ...prev, [emId]: res.items }));
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در دریافت تاریخچه ویرایش');
    } finally {
      setHistoryLoadingId(null);
    }
  };

  const handleReviewClosure = async (em: EmLog, decision: 'approve' | 'reject') => {
    setReviewingClosureId(em.id);
    try {
      const res = await api.reviewEmClosure(em.id, decision, closureNotesByEm[em.id] || '');
      await reload();
      onDataMutated();
      if (decision === 'reject') {
        onNotifySaved(`پرونده ${em.doc_number || `#${em.id}`} برای اصلاح عودت داده شد.`);
      } else if (res.item.is_archived) {
        onNotifySaved(`تایید نهایی انجام شد؛ سند ${em.doc_number || `#${em.id}`} به بایگانی و گزارش کار منتقل گردید.`);
      } else {
        onNotifySaved(`مرحله تایید بستن سند ${em.doc_number || `#${em.id}`} ثبت شد.`);
      }
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بررسی تایید بستن');
    } finally {
      setReviewingClosureId(null);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <SectionDataTools
        sectionKey="em_logs"
        moduleKey="em_logs"
        currentUser={currentUser}
        title="خروجی و ایمپورت سوابق خرابی‌ها و توقفات (EM)"
        onImported={() => {
          void reload();
          onDataMutated();
        }}
        onNotifySaved={onNotifySaved}
        onNotifyError={onNotifyError}
      />

      <input ref={emFileRef} type="file" onChange={(e) => void handleUploadAttachment(e)} className="hidden" />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {canCreateEm && (
        <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
          <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
            ثبت توقف / خرابی اضطراری (محافظت‌شده از ثبت تکراری)
          </h4>

          <TreeBrowser
            items={resolvedAssetsTree}
            selectedId={assetNodeId}
            onSelect={(node) => setAssetNodeId(node.id)}
            getLabel={(n) => n.name}
            getSubLabel={(n) => n.equipment_type || n.level_label}
            getCode={(n) => n.code}
            title="انتخاب تجهیز / دستگاه متوقف‌شده از درخت:"
            placeholder="جستجو و انتخاب تجهیز متوقف‌شده..."
            maxHeightClass="max-h-40"
            defaultExpandDepth={2}
          />

          {/* Multi-discipline Selection */}
          <div className="space-y-1.5">
            <span className="font-medium text-slate-700 dark:text-slate-200">
              انتخاب یک یا چند تخصص مورد نیاز برای رفع خرابی:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {availableDisciplines.map((disc) => {
                const active = selectedDisciplines.includes(disc);
                return (
                  <button
                    key={disc}
                    type="button"
                    onClick={() => toggleDiscipline(disc)}
                    className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                      active
                        ? 'border-blue-600 bg-blue-700 text-white'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {disc}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Shift-Aware Auto Dispatch Preview */}
          <div className="rounded-lg border border-blue-200 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/20 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-blue-900 dark:text-blue-200">
                تکنیسین‌های پیشنهادی شیفت حاضر ({taggedIds.length} انتخاب‌شده)
              </span>
              {previewLoading && <span className="text-[11px] text-slate-500">در حال محاسبه شیفت...</span>}
            </div>

            {dispatchPreview && dispatchPreview.active_shift_codes.length > 0 && (
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                کدهای شیفت فعال در این ساعت:{' '}
                <span className="font-mono-tabular font-semibold">
                  {dispatchPreview.active_shift_codes.map((c) => `${c.code} (${c.slot_label})`).join(' · ')}
                </span>
              </div>
            )}

            {dispatchPreview && dispatchPreview.matched_technicians.length > 0 ? (
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {dispatchPreview.matched_technicians.map((tech) => (
                  <label
                    key={tech.id}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={taggedIds.includes(tech.id)}
                        onChange={() => toggleTaggedTech(tech.id)}
                      />
                      <span className="font-medium truncate">{tech.full_name}</span>
                      <span className="text-[11px] text-slate-500">
                        ({tech.role_title} · {tech.discipline_scope})
                      </span>
                    </span>
                    <span
                      className={`text-[11px] shrink-0 font-medium ${
                        tech.on_shift_now
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {tech.on_shift_now
                        ? `حاضر · کد ${tech.shift_code}`
                        : tech.shift_code
                          ? `کد ${tech.shift_code}`
                          : 'بدون کد شیفت'}
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                تکنیسین منطبق با این تخصص روی این تجهیز یافت نشد؛ در صورت ثبت، اعلان بر اساس مسئولین درخت ارسال می‌شود.
              </div>
            )}

            {dispatchPreview && dispatchPreview.upper_managers.length > 0 && (
              <div className="pt-1 border-t border-blue-200/70 dark:border-blue-900/50 text-[11px] text-slate-600 dark:text-slate-300">
                ارسال اعلان خودکار به مدیران بالادستی:{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {dispatchPreview.upper_managers.map((m) => `${m.full_name} (${m.role_title})`).join('، ')}
                </strong>
              </div>
            )}
          </div>

          <label className="block space-y-1">
            <span>عنوان / شرح خرابی *</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثلاً: خطای اینورتر یا افت فشار روغن هیدرولیک"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span>حالت خرابی (Failure Mode)</span>
              <input
                type="text"
                value={failureMode}
                onChange={(e) => setFailureMode(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <div className="space-y-1">
              <span>گزارش‌دهنده</span>
              <select
                value={reportedBy}
                onChange={(e) => setReportedBy(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">کاربر جاری (خودکار)</option>
                {personnelList.map((p) => (
                  <option key={p.id} value={p.full_name}>
                    {p.full_name} ({p.role_title || '—'})
                  </option>
                ))}
                <option value="__custom__">سایر / ورود نام دلخواه...</option>
              </select>
              {reportedBy === '__custom__' && (
                <input
                  type="text"
                  value={reportedByCustom}
                  onChange={(e) => setReportedByCustom(e.target.value)}
                  placeholder="نام گزارش‌دهنده..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="block space-y-1">
              <span>شروع توقف (تقویم شمسی و ساعت)</span>
              <JalaliDateTimePicker value={startedAt} onChange={setStartedAt} prefs={prefs} showNowButton />
            </div>
            <div className="block space-y-1">
              <span>پایان توقف (در صورت رفع فوری)</span>
              <JalaliDateTimePicker value={endedAt} onChange={setEndedAt} prefs={prefs} showNowButton clearable />
            </div>
          </div>

          <label className="block space-y-1">
            <span>علت اولیه یا مشاهده فنی</span>
            <textarea
              rows={2}
              value={rootCause}
              onChange={(e) => setRootCause(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={createWo} onChange={(e) => setCreateWo(e.target.checked)} />
            <span>صدور خودکار ورقه تعمیر / دستور کار (EM) و ارسال اعلان به تکنیسین‌ها و مدیران</span>
          </label>

          {customFields.length > 0 && (
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              {customFields.map((cf) => (
                <div key={cf.id} className="block space-y-1">
                  <span>{cf.label_fa}</span>
                  {cf.field_type === 'date' ? (
                    <JalaliDatePicker
                      value={customValues[cf.field_key] ?? ''}
                      onChange={(iso) => setCustomValues((prev) => ({ ...prev, [cf.field_key]: iso }))}
                      prefs={prefs}
                      clearable
                    />
                  ) : (
                    <input
                      type={cf.field_type === 'number' ? 'number' : 'text'}
                      value={customValues[cf.field_key] ?? ''}
                      onChange={(e) => setCustomValues((prev) => ({ ...prev, [cf.field_key]: e.target.value }))}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          <SectionActionFooter
            submitLabel="ثبت توقف اضطراری"
            isSaving={creatingEm}
            onSubmit={() => void submitNewEmLog()}
            onCancel={resetNewEmForm}
          />
        </div>
        )}

        <div className={`${canCreateEm ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5">
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              لیست ثبت‌نام‌ها و سوابق خرابی اضطراری ({formatDigits(logs.length, prefs.digits)})
            </span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
              />
              <span>نمایش موارد بسته‌شده و بایگانی</span>
            </label>
          </div>

          {logs.length === 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-slate-500">
              توقف یا خرابی بازی در لیست فعال وجود ندارد.
            </div>
          )}

          {logs.map((em) => {
            const isResolvingThis = resolvingId === em.id;
            const isEditingThis = editingId === em.id;
            const isProgressThis = progressId === em.id;
            const isHistoryOpen = historyOpenId === em.id;
            const canEditThis = Boolean(em.can_user_edit ?? canEditEm);
            const canProgressThis = Boolean(em.can_user_progress ?? canEditEm);
            const closureBadge =
              em.closure_status === 'closed_archived' || em.is_archived
                ? { label: 'بسته‌شده و بایگانی', cls: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300' }
                : em.closure_status === 'pending_closure'
                  ? { label: 'در انتظار تایید بستن', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300' }
                  : em.closure_status === 'rejected'
                    ? { label: 'عودت برای اصلاح', cls: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300' }
                    : null;

            return (
              <div
                key={em.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-white dark:bg-slate-900 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {em.doc_number && (
                        <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-200 font-mono-tabular text-[11px] font-semibold">
                          سند: {em.doc_number}
                        </span>
                      )}
                      <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">{em.title}</span>
                      {(em.edit_count ?? 0) > 0 && (
                        <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300 text-[10px] font-medium">
                          {formatDigits(em.edit_count ?? 0, prefs.digits)} بار ویرایش
                        </span>
                      )}
                      {closureBadge && (
                        <span className={`px-2 py-0.5 rounded text-[10px] font-medium ${closureBadge.cls}`}>
                          {closureBadge.label}
                        </span>
                      )}
                    </div>
                    <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                      {em.asset_name} (<span className="font-mono-tabular">{em.asset_code}</span>) · گزارش‌دهنده:{' '}
                      {em.reported_by || 'نامشخص'}
                      {em.wo_number ? ` · دستور کار: ${em.wo_number}` : ''}
                    </div>
                  </div>
                  <div className="text-left">
                    <span
                      className={`font-semibold ${
                        em.ended_at ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {em.ended_at ? 'رفع‌شده' : 'توقف فعال'}
                    </span>
                    <div className="font-mono-tabular text-slate-500 dark:text-slate-400">
                      {formatDigits(em.downtime_minutes, prefs.digits)} دقیقه توقف
                      {em.work_hours ? ` · ${formatDigits(em.work_hours, prefs.digits)} ساعت تعمیر` : ''}
                    </div>
                  </div>
                </div>

                {em.disciplines && em.disciplines.length > 0 && (
                  <div className="text-[11px] text-blue-700 dark:text-blue-400">
                    تخصص‌ها: {em.disciplines.join('، ')}
                    {em.tagged_personnel_names && em.tagged_personnel_names.length > 0 && (
                      <span className="text-slate-600 dark:text-slate-300 mr-2">
                        · تکنیسین‌های تگ‌شده: {em.tagged_personnel_names.join('، ')}
                      </span>
                    )}
                  </div>
                )}

                {em.root_cause && (
                  <div className="text-slate-600 dark:text-slate-300">علت ریشه‌ای: {em.root_cause}</div>
                )}
                {em.action_taken && (
                  <div className="text-slate-500 dark:text-slate-400">
                    اقدام: {em.action_taken}
                    {em.resolved_by_name ? ` (توسط: ${em.resolved_by_name})` : ''}
                  </div>
                )}

                {/* Progress Notes Timeline */}
                {em.progress_notes && em.progress_notes.length > 0 && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-2.5 space-y-1">
                    <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      گزارش پیشرفت کارها ({formatDigits(em.progress_notes.length, prefs.digits)}):
                    </div>
                    {em.progress_notes.map((pn, idx) => (
                      <div key={idx} className="text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap gap-2">
                        <span className="font-medium">{pn.actor_name}</span>
                        <span>· {pn.note}</span>
                        {pn.hours_spent ? (
                          <span className="font-mono-tabular text-blue-700 dark:text-blue-400">
                            ({formatDigits(pn.hours_spent, prefs.digits)} ساعت)
                          </span>
                        ) : null}
                        <span className="font-mono-tabular text-slate-400">
                          {pn.created_at_jalali || formatDateTime(pn.created_at, prefs, true)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Closure Approval Chain Pipeline */}
                {em.closure_steps && em.closure_steps.length > 0 && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50/40 dark:bg-amber-950/20 p-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                      مراحل تایید بستن پرونده و ارسال به بایگانی:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {em.closure_steps.map((st) => (
                        <span
                          key={st.order}
                          className={`px-2 py-0.5 rounded border text-[10px] ${
                            st.status === 'approved'
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : st.status === 'rejected'
                                ? 'border-red-300 bg-red-50 text-red-800 dark:bg-red-950/50 dark:text-red-300'
                                : 'border-slate-300 bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300'
                          }`}
                        >
                          {formatDigits(st.order, prefs.digits)}. {st.stage_title} (
                          {st.actor_name || st.candidate_names.join(' / ') || 'مدیر مربوطه'})
                        </span>
                      ))}
                    </div>
                    {em.can_approve_closure_stage && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={closureNotesByEm[em.id] ?? ''}
                          onChange={(e) =>
                            setClosureNotesByEm((prev) => ({ ...prev, [em.id]: e.target.value }))
                          }
                          placeholder="یادداشت تایید یا دلیل عودت..."
                          className="flex-1 min-w-[160px] px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                        />
                        <button
                          type="button"
                          disabled={reviewingClosureId === em.id}
                          onClick={() => void handleReviewClosure(em, 'approve')}
                          className="px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-medium cursor-pointer"
                        >
                          تایید بستن پرونده
                        </button>
                        <button
                          type="button"
                          disabled={reviewingClosureId === em.id}
                          onClick={() => void handleReviewClosure(em, 'reject')}
                          className="px-3 py-1 rounded-lg bg-red-700 hover:bg-red-800 text-white text-[11px] font-medium cursor-pointer"
                        >
                          عودت برای اصلاح
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span className="font-mono-tabular text-[11px] text-slate-400">
                    شروع: {formatDateTime(em.started_at, prefs, true)}
                    {em.ended_at ? ` · پایان: ${formatDateTime(em.ended_at, prefs, true)}` : ''}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {em.work_order_id && canViewWorkOrders && onOpenRelatedForm && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenRelatedForm('work_orders', {
                            work_order_id: em.work_order_id!,
                            em_log_id: em.id,
                            asset_node_id: em.asset_node_id,
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-medium cursor-pointer"
                      >
                        دستور کار ({em.wo_number || `#${em.work_order_id}`}) و درخواست قطعه
                      </button>
                    )}
                    {canEditThis && (
                      <button
                        type="button"
                        onClick={() => (isEditingThis ? setEditingId(null) : handleStartEditEm(em))}
                        className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {isEditingThis ? 'بستن ویرایش' : 'ویرایش سند'}
                      </button>
                    )}
                    {canProgressThis && !em.is_archived && (
                      <button
                        type="button"
                        onClick={() => {
                          setProgressId(isProgressThis ? null : em.id);
                          setProgressNote('');
                          setProgressHours(0.5);
                        }}
                        className="px-2.5 py-1 rounded border border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
                      >
                        ثبت پیشرفت
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void toggleEditHistory(em.id)}
                      className="px-2.5 py-1 rounded border border-purple-300 dark:border-purple-800 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/30 cursor-pointer"
                    >
                      {isHistoryOpen ? 'بستن تاریخچه' : 'تاریخچه ویرایش‌ها'}
                    </button>
                    {canEditEm && (
                      <button
                        type="button"
                        onClick={() => {
                          setUploadTargetId(em.id);
                          emFileRef.current?.click();
                        }}
                        className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        + پیوست ({formatDigits(attachments.filter((a) => a.entity_id === em.id).length, prefs.digits)})
                      </button>
                    )}
                    {!em.ended_at && (canEditEm || canProgressThis) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isResolvingThis) {
                            setResolvingId(null);
                          } else {
                            setResolvingId(em.id);
                            setResEndedAt(getCurrentTehranDateTimeLocal());
                            setResRootCause(em.root_cause || '');
                            setResActionTaken('');
                            setResWorkHours(1);
                          }
                        }}
                        className="px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-medium cursor-pointer"
                      >
                        {isResolvingThis ? 'بستن فرم پایان توقف' : 'ثبت فرم پایان توقف و گزارش کار'}
                      </button>
                    )}
                  </div>
                </div>

                {attachments.filter((a) => a.entity_id === em.id).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {attachments
                      .filter((a) => a.entity_id === em.id)
                      .map((att) => (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => void api.downloadFile(att.download_url, att.original_name)}
                          className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[11px] text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          {att.original_name}
                        </button>
                      ))}
                  </div>
                )}

                {/* Inline Edit Form */}
                {isEditingThis && (
                  <div className="mt-2 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 p-3 space-y-2.5">
                    <div className="font-semibold text-blue-900 dark:text-blue-200">
                      ویرایش گزارش توقف ({em.doc_number || `#${em.id}`}) — با ثبت کامل در تاریخچه تغییرات
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="block space-y-1 sm:col-span-2">
                        <span>عنوان / شرح خرابی *</span>
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>حالت خرابی</span>
                        <input
                          type="text"
                          value={editFailureMode}
                          onChange={(e) => setEditFailureMode(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>گزارش‌دهنده</span>
                        <input
                          type="text"
                          value={editReportedBy}
                          onChange={(e) => setEditReportedBy(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                      <div className="block space-y-1">
                        <span>زمان شروع توقف</span>
                        <JalaliDateTimePicker value={editStartedAt} onChange={setEditStartedAt} prefs={prefs} showNowButton />
                      </div>
                      <div className="block space-y-1">
                        <span>زمان پایان توقف</span>
                        <JalaliDateTimePicker
                          value={editEndedAt}
                          onChange={setEditEndedAt}
                          prefs={prefs}
                          showNowButton
                          clearable
                        />
                      </div>
                      <label className="block space-y-1 sm:col-span-2">
                        <span>علت ریشه‌ای</span>
                        <input
                          type="text"
                          value={editRootCause}
                          onChange={(e) => setEditRootCause(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                      <label className="block space-y-1 sm:col-span-2">
                        <span>اقدام انجام‌شده</span>
                        <textarea
                          rows={2}
                          value={editActionTaken}
                          onChange={(e) => setEditActionTaken(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                    </div>
                    <SectionActionFooter
                      submitLabel="ثبت تغییرات ویرایش"
                      isSaving={savingEdit}
                      onSubmit={() => void handleSaveEditEm(em)}
                      onCancel={() => setEditingId(null)}
                    />
                  </div>
                )}

                {/* Inline Progress Panel */}
                {isProgressThis && (
                  <div className="mt-2 rounded-lg border border-blue-200 dark:border-blue-900 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      ثبت گزارش پیشرفت کار ({em.doc_number || `#${em.id}`})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={progressNote}
                        onChange={(e) => setProgressNote(e.target.value)}
                        placeholder="شرح کارهای انجام‌شده در این مرحله..."
                        className="sm:col-span-3 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <input
                        type="number"
                        min={0}
                        step={0.25}
                        value={progressHours}
                        onChange={(e) => setProgressHours(Number(e.target.value) || 0)}
                        placeholder="ساعت کار"
                        className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                    </div>
                    <SectionActionFooter
                      submitLabel="ثبت پیشرفت کار"
                      isSaving={savingProgress}
                      onSubmit={() => void handleSaveProgressEm(em)}
                      onCancel={() => setProgressId(null)}
                    />
                  </div>
                )}

                {/* Edit Audit Trail History */}
                {isHistoryOpen && (
                  <div className="mt-2 rounded-lg border border-purple-200 dark:border-purple-900 bg-purple-50/30 dark:bg-purple-950/20 p-3 space-y-2">
                    <div className="font-semibold text-purple-900 dark:text-purple-200">
                      تاریخچه کامل ویرایش‌های سند {em.doc_number || `#${em.id}`}
                    </div>
                    {historyLoadingId === em.id ? (
                      <div className="text-[11px] text-slate-500">در حال بارگذاری تاریخچه...</div>
                    ) : (historyItems[em.id] ?? []).length === 0 ? (
                      <div className="text-[11px] text-slate-500">هنوز ویرایشی روی این سند ثبت نشده است.</div>
                    ) : (
                      <div className="space-y-2 max-h-60 overflow-y-auto">
                        {(historyItems[em.id] ?? []).map((h) => (
                          <div
                            key={h.id}
                            className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 space-y-1 text-[11px]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                {h.edited_by_name}
                                {h.editor_role ? ` (${h.editor_role})` : ''}
                              </span>
                              <span className="text-slate-500">
                                روش/بخش: {h.channel_label || h.channel} ·{' '}
                                <span className="font-mono-tabular">
                                  {h.edited_at_jalali || formatDateTime(h.edited_at, prefs, true)}
                                </span>
                              </span>
                            </div>
                            {h.summary && <div className="text-slate-600 dark:text-slate-300">{h.summary}</div>}
                            {h.changes.length > 0 && (
                              <div className="space-y-0.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                                {h.changes.map((c, idx) => (
                                  <div key={idx} className="text-slate-600 dark:text-slate-300">
                                    <strong>{c.label}:</strong>{' '}
                                    <span className="line-through text-red-700 dark:text-red-400">
                                      {c.before || '—'}
                                    </span>{' '}
                                    ← <span className="text-emerald-700 dark:text-emerald-400">{c.after || '—'}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {isResolvingThis && (
                  <div className="mt-2 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2.5">
                    <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                      فرم پایان توقف و ثبت در گزارش کار ({em.doc_number || `#${em.id}`})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="block space-y-1">
                        <span>زمان پایان توقف (شمسی و ساعت)</span>
                        <JalaliDateTimePicker value={resEndedAt} onChange={setResEndedAt} prefs={prefs} showNowButton />
                      </div>
                      <label className="block space-y-1">
                        <span>مدت کار انجام‌شده (ساعت)</span>
                        <input
                          type="number"
                          min={0.25}
                          step={0.25}
                          value={resWorkHours}
                          onChange={(e) => setResWorkHours(Number(e.target.value))}
                          className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                        />
                      </label>
                    </div>
                    <label className="block space-y-1">
                      <span>علت ریشه‌ای</span>
                      <input
                        type="text"
                        value={resRootCause}
                        onChange={(e) => setResRootCause(e.target.value)}
                        className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span>اقدام اصلاحی انجام‌شده *</span>
                      <textarea
                        rows={2}
                        value={resActionTaken}
                        onChange={(e) => setResActionTaken(e.target.value)}
                        className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </label>
                    <SectionActionFooter
                      submitLabel="تایید پایان توقف و صدور گزارش کار"
                      onSubmit={() => void handleConfirmResolve(em)}
                      onCancel={() => setResolvingId(null)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
