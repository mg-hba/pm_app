import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { api } from '../../api/client';
import type {
  AssetNode,
  AttachmentItem,
  CustomFieldDefinition,
  EmDispatchPreview,
  EmLog,
  FormId,
  PersonnelMember,
  SparePart,
} from '../../types/pm';
import { canUserDo, DEFAULT_PREFS, formatDateTime, type UserLocalePrefs } from '../../i18n';
import { getCurrentTehranDateTimeLocal } from '../../utils/jalali';
import { JalaliDatePicker, JalaliDateTimePicker } from '../JalaliDatePicker';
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

  const reload = async () => {
    const [res, attRes] = await Promise.all([api.listEmLogs(), api.listAttachments('em_log')]);
    setLogs(res.items);
    setAttachments(attRes.items);
  };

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

  useEffect(() => {
    onRegisterSave(async () => {
      if (!canCreateEm) {
        onNotifyError('شما مجوز ثبت خرابی جدید در این بخش را ندارید.');
        return;
      }
      if (!title.trim()) {
        onNotifyError('شرح خرابی اضطراری را وارد کنید.');
        return;
      }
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
      const notifMsg = res.item.notifications_sent
        ? ` و برای ${res.item.notifications_sent} نفر (تکنیسین‌های تگ‌شده و مدیران بالادستی) اعلان ارسال شد.`
        : '';
      onNotifySaved(`گزارش توقف اضطراری ثبت و دستور کار تعمیرات صادر شد${notifMsg}`);
    });

    onRegisterCancel(() => {
      setTitle('');
      setFailureMode('');
      setRootCause('');
      setActionTaken('');
      setEndedAt('');
      setCustomValues({});
      setTxKey(generateTxKey());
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
    await api.resolveEmLog(em.id, {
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
    onNotifySaved(`فرم پایان توقف «${em.title}» ثبت، وضعیت تجهیز فعال و گزارش کار صادر شد.`);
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
        </div>
        )}

        <div className={`${canCreateEm ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-3`}>
          {logs.map((em) => {
            const isResolvingThis = resolvingId === em.id;
            return (
              <div
                key={em.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-white dark:bg-slate-900 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">{em.title}</div>
                    <div className="text-slate-500 dark:text-slate-400">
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
                      {em.downtime_minutes} دقیقه توقف
                      {em.work_hours ? ` · ${em.work_hours} ساعت تعمیر` : ''}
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

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span className="font-mono-tabular text-[11px] text-slate-400">
                    شروع: {formatDateTime(em.started_at, prefs, true)}
                    {em.ended_at ? ` · پایان: ${formatDateTime(em.ended_at, prefs, true)}` : ''}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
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
                    {canEditEm && (
                      <button
                        type="button"
                        onClick={() => {
                          setUploadTargetId(em.id);
                          emFileRef.current?.click();
                        }}
                        className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        + پیوست عکس/فایل ({attachments.filter((a) => a.entity_id === em.id).length})
                      </button>
                    )}
                    {!em.ended_at && canEditEm && (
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

                {isResolvingThis && (
                  <div className="mt-2 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2.5">
                    <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                      فرم پایان توقف و ثبت در گزارش کار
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
                    <button
                      type="button"
                      onClick={() => void handleConfirmResolve(em)}
                      className="px-4 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer"
                    >
                      تایید پایان توقف و صدور گزارش کار
                    </button>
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
