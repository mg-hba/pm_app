import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import type {
  ActionTemplateItem,
  AssetNode,
  AssetResponsibility,
  ConsumedPartRef,
  EquipmentTypeItem,
  PersonnelMember,
  PmSchedule,
  SparePart,
  WorkOrder,
} from '../../types/pm';
import { SectionDataTools } from '../SectionDataTools';
import { TreeBrowser } from '../TreeBrowser';

interface WorkOrdersBodyProps {
  initialWorkOrders: WorkOrder[];
  initialSchedules: PmSchedule[];
  initialActionTemplates: ActionTemplateItem[];
  equipmentTypes: EquipmentTypeItem[];
  assets: AssetNode[];
  assetsTree?: AssetNode[];
  personnel?: PersonnelMember[];
  spareParts: SparePart[];
  currentUser?: PersonnelMember | null;
  prefillAssetId?: number | string | null;
  hidePartsDetail?: boolean;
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

export function WorkOrdersBody({
  initialWorkOrders,
  initialSchedules,
  initialActionTemplates,
  equipmentTypes,
  assets,
  assetsTree: propAssetsTree,
  personnel: initialPersonnel = [],
  spareParts,
  currentUser = null,
  prefillAssetId,
  hidePartsDetail = false,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: WorkOrdersBodyProps) {
  const resolvedAssetsTree = useMemo(
    () => (propAssetsTree && propAssetsTree.length > 0 ? propAssetsTree : buildAssetsTreeFromFlat(assets)),
    [propAssetsTree, assets],
  );

  const [tab, setTab] = useState<'work_orders' | 'pm_schedules' | 'action_templates'>('work_orders');
  const [workOrders, setWorkOrders] = useState<WorkOrder[]>(initialWorkOrders);
  const [schedules, setSchedules] = useState<PmSchedule[]>(initialSchedules);
  const [actionTemplates, setActionTemplates] = useState<ActionTemplateItem[]>(initialActionTemplates);
  const [personnelList, setPersonnelList] = useState<PersonnelMember[]>(initialPersonnel);
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const defaultAssetId = Number(prefillAssetId) || assets.find((a) => a.level >= 3)?.id || assets[0]?.id || 1;

  // Draft for Work Order
  const [woAssetId, setWoAssetId] = useState<number>(defaultAssetId);
  const [woType, setWoType] = useState<'PM' | 'CM' | 'EM'>('PM');
  const [woPriority, setWoPriority] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [woTitle, setWoTitle] = useState('');
  const [woAssigned, setWoAssigned] = useState('');
  const [woAssignedCustom, setWoAssignedCustom] = useState('');
  const [woDueDate, setWoDueDate] = useState(new Date().toISOString().slice(0, 10));
  const [woDesc, setWoDesc] = useState('');
  const [selectedActions, setSelectedActions] = useState<string[]>([]);
  const [selectedPartId, setSelectedPartId] = useState<number | ''>('');
  const [selectedPartQty, setSelectedPartQty] = useState<number>(1);
  const [consumedParts, setConsumedParts] = useState<ConsumedPartRef[]>([]);
  const [assetResps, setAssetResps] = useState<AssetResponsibility[]>([]);

  // Draft for PM Schedule
  const [pmAssetId, setPmAssetId] = useState<number>(defaultAssetId);
  const [pmTitle, setPmTitle] = useState('');
  const [pmFreq, setPmFreq] = useState<'daily' | 'weekly' | 'monthly' | 'quarterly' | 'runtime_hours'>('monthly');
  const [pmAssigned, setPmAssigned] = useState('');
  const [pmAssignedCustom, setPmAssignedCustom] = useState('');
  const [pmNextDate, setPmNextDate] = useState(new Date().toISOString().slice(0, 10));
  const [pmChecklist, setPmChecklist] = useState('');

  // Draft for Default Action Template
  const [tplEquipmentType, setTplEquipmentType] = useState<string>(equipmentTypes[0]?.name || 'موتور');
  const [tplTitle, setTplTitle] = useState('');
  const [tplMinutes, setTplMinutes] = useState<number>(30);
  const [tplNotes, setTplNotes] = useState('');

  const selectedAsset = assets.find((a) => a.id === woAssetId);
  const selectedAssetEqType = selectedAsset?.equipment_type || 'تجهیز عمومی';
  const matchingTemplates = actionTemplates.filter((t) => t.equipment_type === selectedAssetEqType);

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
    if (woAssetId) {
      void api
        .listResponsibilities(woAssetId, true)
        .then((res) => setAssetResps(res.items))
        .catch(() => setAssetResps([]));
    }
  }, [woAssetId]);

  const refreshLists = async () => {
    const [woRes, pmRes, tplRes] = await Promise.all([
      api.listWorkOrders(statusFilter),
      api.listPmSchedules(),
      api.listActionTemplates(),
    ]);
    setWorkOrders(woRes.items);
    setSchedules(pmRes.items);
    setActionTemplates(tplRes.items);
  };

  useEffect(() => {
    void refreshLists();
  }, [statusFilter]);

  useEffect(() => {
    onRegisterSave(async () => {
      if (tab === 'work_orders') {
        if (!woTitle.trim()) {
          onNotifyError('عنوان دستور کار را وارد کنید.');
          return;
        }
        const combinedDesc = [
          woDesc.trim(),
          selectedActions.length > 0 ? `اقدامات انتخاب‌شده:\n- ${selectedActions.join('\n- ')}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');

        const finalAssigned = woAssigned === '__custom__' ? woAssignedCustom.trim() : woAssigned;

        await api.createWorkOrder({
          asset_node_id: woAssetId,
          wo_type: woType,
          priority: woPriority,
          title: woTitle,
          assigned_to: finalAssigned,
          due_date: woDueDate,
          description: combinedDesc,
          consumed_parts: consumedParts,
          selected_actions: selectedActions,
        });
        setWoTitle('');
        setWoDesc('');
        setSelectedActions([]);
        setConsumedParts([]);
        await refreshLists();
        onDataMutated();
        onNotifySaved('دستور کار جدید همراه با اقدامات انتخاب‌شده ثبت شد.');
      } else if (tab === 'pm_schedules') {
        if (!pmTitle.trim()) {
          onNotifyError('عنوان برنامه نت پیشگیرانه را وارد کنید.');
          return;
        }
        const finalPmAssigned = pmAssigned === '__custom__' ? pmAssignedCustom.trim() : pmAssigned;
        await api.createPmSchedule({
          asset_node_id: pmAssetId,
          title: pmTitle,
          frequency_type: pmFreq,
          assigned_to: finalPmAssigned,
          next_due_date: pmNextDate,
          checklist_items: pmChecklist,
        });
        setPmTitle('');
        setPmChecklist('');
        await refreshLists();
        onDataMutated();
        onNotifySaved('برنامه دوره‌ای PM ثبت شد.');
      } else {
        if (!tplTitle.trim()) {
          onNotifyError('عنوان اقدام پیش‌فرض را وارد کنید.');
          return;
        }
        await api.createActionTemplate({
          equipment_type: tplEquipmentType,
          title: tplTitle,
          default_minutes: tplMinutes,
          notes: tplNotes,
        });
        setTplTitle('');
        setTplNotes('');
        await refreshLists();
        onNotifySaved(`اقدام پیش‌فرض برای «${tplEquipmentType}» ذخیره شد.`);
      }
    });

    onRegisterCancel(() => {
      setWoTitle('');
      setWoDesc('');
      setSelectedActions([]);
      setConsumedParts([]);
      setPmTitle('');
      setPmChecklist('');
      setTplTitle('');
      setTplNotes('');
      onNotifySaved('فیلدهای فرم بازنشانی شد.');
    });
  }, [
    tab,
    woAssetId,
    woType,
    woPriority,
    woTitle,
    woAssigned,
    woAssignedCustom,
    woDueDate,
    woDesc,
    selectedActions,
    consumedParts,
    pmAssetId,
    pmTitle,
    pmFreq,
    pmAssigned,
    pmAssignedCustom,
    pmNextDate,
    pmChecklist,
    tplEquipmentType,
    tplTitle,
    tplMinutes,
    tplNotes,
    onRegisterSave,
    onRegisterCancel,
    onNotifySaved,
    onNotifyError,
    onDataMutated,
  ]);

  const toggleAction = (actionTitle: string) => {
    setSelectedActions((prev) =>
      prev.includes(actionTitle) ? prev.filter((a) => a !== actionTitle) : [...prev, actionTitle],
    );
  };

  const addConsumedPart = () => {
    const part = spareParts.find((p) => p.id === Number(selectedPartId));
    if (!part) return;
    setConsumedParts((prev) => [
      ...prev,
      { part_id: part.id, part_code: part.part_code, part_name: part.name, qty: selectedPartQty || 1 },
    ]);
    setSelectedPartId('');
    setSelectedPartQty(1);
  };

  const handleStatusChange = async (woId: number, status: string) => {
    await api.updateWorkOrderStatus(woId, status);
    await refreshLists();
    onDataMutated();
    onNotifySaved(
      status === 'completed'
        ? 'دستور کار تکمیل شد و قطعات مصرفی از انبار کسر گردید.'
        : 'وضعیت دستور کار به‌روزرسانی شد.',
    );
  };

  const createWoFromSchedule = async (pm: PmSchedule) => {
    await api.createWorkOrder({
      asset_node_id: pm.asset_node_id,
      pm_schedule_id: pm.id,
      wo_type: 'PM',
      priority: 'medium',
      title: pm.title,
      assigned_to: pm.assigned_to,
      due_date: pm.next_due_date,
      description: pm.checklist_items.join(' | '),
      selected_actions: pm.checklist_items,
    });
    setTab('work_orders');
    await refreshLists();
    onDataMutated();
    onNotifySaved(`دستور کار PM برای «${pm.asset_name}» صادر شد.`);
  };

  return (
    <div className="space-y-4 text-xs">
      <SectionDataTools
        sectionKey="work_orders"
        moduleKey="work_orders"
        currentUser={currentUser}
        title="خروجی و ایمپورت دستور کارها، برنامه‌های PM و چک‌لیست‌ها"
        onImported={() => {
          onDataMutated();
        }}
        onNotifySaved={onNotifySaved}
        onNotifyError={onNotifyError}
      />

      {/* Segmented Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setTab('work_orders')}
            className={`px-3.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              tab === 'work_orders'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            دستور کارها ({workOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('pm_schedules')}
            className={`px-3.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              tab === 'pm_schedules'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            برنامه‌های دوره‌ای PM ({schedules.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('action_templates')}
            className={`px-3.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              tab === 'action_templates'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            اقدامات پیش‌فرض تجهیزات ({actionTemplates.length})
          </button>
        </div>

        {tab === 'work_orders' && (
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            <option value="all">همه وضعیت‌ها</option>
            <option value="open">باز</option>
            <option value="in_progress">در حال انجام</option>
            <option value="completed">تکمیل‌شده</option>
          </select>
        )}
      </div>

      {/* TAB 1: Work Orders + TreeBrowser + Dynamic Personnel Assignee */}
      {tab === 'work_orders' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">ایجاد دستور کار جدید</h4>

            <TreeBrowser
              items={resolvedAssetsTree}
              selectedId={woAssetId}
              onSelect={(node) => {
                setWoAssetId(node.id);
                setSelectedActions([]);
              }}
              getLabel={(n) => n.name}
              getSubLabel={(n) => n.equipment_type || n.level_label}
              getCode={(n) => n.code}
              title="انتخاب تجهیز / دارایی هدف از ساختار درختی:"
              placeholder="جستجوی بخش، دستگاه یا تجهیز..."
              maxHeightClass="max-h-44"
              defaultExpandDepth={2}
            />

            {/* Quick Responsibility Suggestions for Selected Asset */}
            {assetResps.length > 0 && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 space-y-1">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  مسئولین متصل به این تجهیز (کلیک برای انتخاب مسئول انجام):
                </div>
                <div className="flex flex-wrap gap-1">
                  {assetResps.slice(0, 6).map((r, i) => (
                    <button
                      key={`${r.id}-${i}`}
                      type="button"
                      onClick={() => setWoAssigned(r.full_name)}
                      className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 hover:border-blue-600 text-[11px] cursor-pointer"
                    >
                      {r.full_name} ({r.responsibility_title})
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Default Actions Selector matching Selected Asset's Equipment Type */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  اقدامات پیش‌فرض برای «{selectedAssetEqType}»
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTplEquipmentType(selectedAssetEqType);
                    setTab('action_templates');
                  }}
                  className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  مدیریت لیست اقدامات
                </button>
              </div>
              {matchingTemplates.length > 0 ? (
                <div className="max-h-32 overflow-y-auto space-y-1.5">
                  {matchingTemplates.map((tpl) => (
                    <label key={tpl.id} className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedActions.includes(tpl.title)}
                        onChange={() => toggleAction(tpl.title)}
                        className="mt-0.5"
                      />
                      <span className="text-slate-700 dark:text-slate-300">
                        {tpl.title}{' '}
                        <span className="text-[11px] font-mono-tabular text-slate-400">
                          ({tpl.default_minutes} دقیقه)
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-slate-400">
                  اقدام پیش‌فرضی برای «{selectedAssetEqType}» ثبت نشده است.
                </div>
              )}
            </div>

            <label className="block space-y-1">
              <span className="text-slate-600 dark:text-slate-300">عنوان دستور کار *</span>
              <input
                type="text"
                value={woTitle}
                onChange={(e) => setWoTitle(e.target.value)}
                placeholder="مثلاً: بازرسی دوره‌ای الکتروموتور اصلی"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">نوع دستور کار</span>
                <select
                  value={woType}
                  onChange={(e) => setWoType(e.target.value as 'PM' | 'CM' | 'EM')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="PM">نت پیشگیرانه (PM)</option>
                  <option value="CM">تعمیرات اصلاحی (CM)</option>
                  <option value="EM">خرابی اضطراری (EM)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">اولویت</span>
                <select
                  value={woPriority}
                  onChange={(e) => setWoPriority(e.target.value as 'low' | 'medium' | 'high' | 'critical')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="low">عادی</option>
                  <option value="medium">متوسط</option>
                  <option value="high">بالا</option>
                  <option value="critical">بحرانی</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <span className="text-slate-600 dark:text-slate-300 block">مسئول انجام (از پرسنل)</span>
                <select
                  value={woAssigned}
                  onChange={(e) => setWoAssigned(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">انتخاب فرد یا تیم...</option>
                  {personnelList.map((p) => (
                    <option key={p.id} value={p.full_name}>
                      {p.full_name} ({p.role_title || '—'}
                      {p.org_unit_name ? ` · ${p.org_unit_name}` : ''})
                    </option>
                  ))}
                  <option value="__custom__">سایر / ورود نام دلخواه...</option>
                </select>
                {woAssigned === '__custom__' && (
                  <input
                    type="text"
                    value={woAssignedCustom}
                    onChange={(e) => setWoAssignedCustom(e.target.value)}
                    placeholder="نام تکنسین یا تیم..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 mt-1"
                  />
                )}
              </div>
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300">موعد انجام</span>
                <input
                  type="date"
                  value={woDueDate}
                  onChange={(e) => setWoDueDate(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
            </div>

            {!hidePartsDetail && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <span className="font-medium text-slate-700 dark:text-slate-200">
                قطعات مصرفی (کسر خودکار هنگام تکمیل)
              </span>
              <div className="flex gap-2">
                <select
                  value={selectedPartId}
                  onChange={(e) => setSelectedPartId(e.target.value ? Number(e.target.value) : '')}
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">انتخاب قطعه از انبار...</option>
                  {spareParts.map((sp) => (
                    <option key={sp.id} value={sp.id}>
                      {sp.name} (موجودی: {sp.quantity})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  value={selectedPartQty}
                  onChange={(e) => setSelectedPartQty(Number(e.target.value))}
                  className="w-16 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
                <button
                  type="button"
                  onClick={addConsumedPart}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 cursor-pointer"
                >
                  افزودن
                </button>
              </div>
              {consumedParts.length > 0 && (
                <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                  {consumedParts.map((p, idx) => (
                    <li key={`${p.part_id}-${idx}`} className="flex items-center justify-between">
                      <span>
                        {p.part_name} × {p.qty}
                      </span>
                      <button
                        type="button"
                        onClick={() => setConsumedParts((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-red-600 cursor-pointer"
                      >
                        حذف
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            )}

            <textarea
              rows={2}
              value={woDesc}
              onChange={(e) => setWoDesc(e.target.value)}
              placeholder="توضیحات تکمیلی..."
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 text-right font-medium">شماره</th>
                  <th className="py-2.5 px-3 text-right font-medium">عنوان / تجهیز</th>
                  <th className="py-2.5 px-3 text-right font-medium">مسئول / موعد</th>
                  <th className="py-2.5 px-3 text-right font-medium">وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {workOrders.map((wo) => (
                  <tr key={wo.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                      {wo.wo_number}
                      <div className="text-[11px] text-slate-400">{wo.wo_type}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{wo.title}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {wo.asset_name} ({wo.equipment_type || 'عمومی'})
                        {wo.selected_actions?.length ? ` · ${wo.selected_actions.length} اقدام انتخابی` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                      <div>{wo.assigned_to || '—'}</div>
                      <div className="font-mono-tabular text-[11px] text-slate-400">{wo.due_date}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <select
                        value={wo.status}
                        onChange={(e) => void handleStatusChange(wo.id, e.target.value)}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      >
                        <option value="open">باز</option>
                        <option value="in_progress">در حال انجام</option>
                        <option value="completed">تکمیل‌شده</option>
                        <option value="cancelled">لغو</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: PM Schedules with TreeBrowser & Personnel Selector */}
      {tab === 'pm_schedules' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">تعریف برنامه دوره‌ای PM</h4>

            <TreeBrowser
              items={resolvedAssetsTree}
              selectedId={pmAssetId}
              onSelect={(node) => setPmAssetId(node.id)}
              getLabel={(n) => n.name}
              getSubLabel={(n) => n.equipment_type || n.level_label}
              getCode={(n) => n.code}
              title="انتخاب تجهیز هدف از درخت:"
              maxHeightClass="max-h-40"
              defaultExpandDepth={2}
            />

            <label className="block space-y-1">
              <span>عنوان سرویس دوره‌ای *</span>
              <input
                type="text"
                value={pmTitle}
                onChange={(e) => setPmTitle(e.target.value)}
                placeholder="مثلاً: بازرسی ماهانه پمپ هیدرولیک"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>تناوب</span>
                <select
                  value={pmFreq}
                  onChange={(e) => setPmFreq(e.target.value as PmSchedule['frequency_type'])}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="daily">روزانه</option>
                  <option value="weekly">هفتگی</option>
                  <option value="monthly">ماهانه</option>
                  <option value="quarterly">فصلی</option>
                  <option value="runtime_hours">کارکرد ساعتی</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span>سررسید بعدی</span>
                <input
                  type="date"
                  value={pmNextDate}
                  onChange={(e) => setPmNextDate(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
            </div>
            <div className="space-y-1">
              <span>مسئول اجرایی</span>
              <select
                value={pmAssigned}
                onChange={(e) => setPmAssigned(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">انتخاب فرد یا تیم...</option>
                {personnelList.map((p) => (
                  <option key={p.id} value={p.full_name}>
                    {p.full_name} ({p.role_title || '—'})
                  </option>
                ))}
                <option value="__custom__">سایر / ورود نام دلخواه...</option>
              </select>
              {pmAssigned === '__custom__' && (
                <input
                  type="text"
                  value={pmAssignedCustom}
                  onChange={(e) => setPmAssignedCustom(e.target.value)}
                  placeholder="نام مسئول اجرایی..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              )}
            </div>
            <label className="block space-y-1">
              <span>موارد چک‌لیست (هر مورد در یک خط)</span>
              <textarea
                rows={3}
                value={pmChecklist}
                onChange={(e) => setPmChecklist(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
          </div>

          <div className="lg:col-span-7 space-y-3">
            {schedules.map((pm) => (
              <div
                key={pm.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-start justify-between gap-3 bg-white dark:bg-slate-900"
              >
                <div className="space-y-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">{pm.title}</div>
                  <div className="text-slate-500 dark:text-slate-400">
                    {pm.asset_name} · {pm.assigned_to || 'تیم نت'} · سررسید:{' '}
                    <span className="font-mono-tabular">{pm.next_due_date}</span>
                  </div>
                  {pm.checklist_items.length > 0 && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      چک‌لیست: {pm.checklist_items.join(' · ')}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void createWoFromSchedule(pm)}
                  className="px-3 py-1.5 rounded-lg border border-blue-600 text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 whitespace-nowrap cursor-pointer"
                >
                  صدور دستور کار
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Default Actions Library per Equipment Type */}
      {tab === 'action_templates' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
              افزودن اقدام پیش‌فرض به نوع تجهیز
            </h4>
            <p className="text-slate-500 dark:text-slate-400">
              اقدامات ثبت‌شده در اینجا هنگام صدور دستور کار برای تجهیزات هم‌دسته (مثلاً موتور یا کنتاکتور) جهت انتخاب سریع نمایش داده می‌شوند.
            </p>
            <label className="block space-y-1">
              <span>نوع تجهیز</span>
              <select
                value={tplEquipmentType}
                onChange={(e) => setTplEquipmentType(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {equipmentTypes.map((et) => (
                  <option key={et.id} value={et.name}>
                    {et.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span>شرح اقدام پیش‌فرض *</span>
              <input
                type="text"
                value={tplTitle}
                onChange={(e) => setTplTitle(e.target.value)}
                placeholder="مثلاً: اندازه‌گیری جریان سه‌فاز و تست عایق سیم‌پیچ"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <label className="block space-y-1">
              <span>زمان استاندارد (دقیقه)</span>
              <input
                type="number"
                min={5}
                value={tplMinutes}
                onChange={(e) => setTplMinutes(Number(e.target.value) || 30)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
              />
            </label>
            <label className="block space-y-1">
              <span>ملاحظات فنی</span>
              <input
                type="text"
                value={tplNotes}
                onChange={(e) => setTplNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 text-right font-medium">نوع تجهیز</th>
                  <th className="py-2.5 px-3 text-right font-medium">اقدام پیش‌فرض</th>
                  <th className="py-2.5 px-3 text-left font-medium">زمان</th>
                  <th className="py-2.5 px-3 text-center font-medium">حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {actionTemplates.map((tpl) => (
                  <tr key={tpl.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 font-medium text-blue-700 dark:text-blue-400 whitespace-nowrap">
                      {tpl.equipment_type}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{tpl.title}</div>
                      {tpl.notes && <div className="text-[11px] text-slate-400">{tpl.notes}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono-tabular whitespace-nowrap">
                      {tpl.default_minutes} دقیقه
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteActionTemplate(tpl.id);
                          await refreshLists();
                          onNotifySaved('اقدام پیش‌فرض حذف شد.');
                        }}
                        className="text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                      >
                        حذف
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
