import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { canUserDo, DEFAULT_PREFS, formatDate, formatDateTime, formatDigits, type UserLocalePrefs } from '../../i18n';
import type {
  ActionTemplateItem,
  AssetNode,
  AssetResponsibility,
  ClosureChainStage,
  ClosureSettings,
  ConsumedPartRef,
  DocumentEditHistoryEntry,
  EmLog,
  EquipmentTypeItem,
  FormId,
  PartRequisitionItem,
  PersonnelMember,
  PmSchedule,
  PurchaseRequestItem,
  SparePart,
  WorkOrder,
} from '../../types/pm';
import { getCurrentTehranDateIso } from '../../utils/jalali';
import { JalaliDatePicker } from '../JalaliDatePicker';
import { SectionActionFooter } from '../SectionActionFooter';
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
  emLogs?: EmLog[];
  initialPartRequisitions?: PartRequisitionItem[];
  initialPurchaseRequests?: PurchaseRequestItem[];
  initialClosureSettings?: ClosureSettings;
  currentUser?: PersonnelMember | null;
  prefs?: UserLocalePrefs;
  prefillAssetId?: number | string | null;
  prefillWorkOrderId?: number | string | null;
  prefillEmLogId?: number | string | null;
  hidePartsDetail?: boolean;
  onOpenRelatedForm?: (formId: FormId, params?: Record<string, string | number>) => void;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

const CLOSURE_APPROVER_MODES: Array<{ key: ClosureChainStage['approver_mode']; label: string }> = [
  { key: 'creator_supervisor', label: 'سرپرست ایجادکننده' },
  { key: 'resolver_supervisor', label: 'سرپرست مجری / رفع‌کننده' },
  { key: 'pm_manager', label: 'مسئول نت (PM)' },
  { key: 'direct_supervisor', label: 'سرپرست مستقیم' },
  { key: 'unit_manager', label: 'مدیر واحد سازمانی' },
  { key: 'upper_manager', label: 'مدیر بالادستی' },
  { key: 'role', label: 'سمت مشخص' },
  { key: 'person', label: 'فرد مشخص' },
];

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
  emLogs = [],
  initialPartRequisitions = [],
  initialPurchaseRequests = [],
  initialClosureSettings,
  currentUser = null,
  prefs = DEFAULT_PREFS,
  prefillAssetId,
  prefillWorkOrderId,
  prefillEmLogId,
  hidePartsDetail = false,
  onOpenRelatedForm,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: WorkOrdersBodyProps) {
  const canCreateWo = canUserDo(currentUser, 'work_orders', 'create');
  const canEditWo = canUserDo(currentUser, 'work_orders', 'edit');
  const canDeleteWo = canUserDo(currentUser, 'work_orders', 'delete');
  const canConfigureClosure =
    Boolean(currentUser?.permissions?.is_admin) ||
    canUserDo(currentUser, 'work_orders', 'approve') ||
    canEditWo;
  const canRequestParts =
    !hidePartsDetail &&
    (canCreateWo ||
      canEditWo ||
      canUserDo(currentUser, 'storekeeper', 'create') ||
      canUserDo(currentUser, 'spare_parts', 'create'));
  const canViewStorekeeper = canUserDo(currentUser, 'storekeeper', 'view');

  const resolvedAssetsTree = useMemo(
    () => (propAssetsTree && propAssetsTree.length > 0 ? propAssetsTree : buildAssetsTreeFromFlat(assets)),
    [propAssetsTree, assets],
  );

  const [tab, setTab] = useState<'work_orders' | 'pm_schedules' | 'action_templates' | 'closure_settings'>(
    'work_orders',
  );
  const [workOrders, setWorkOrders] = useState<WorkOrder[]>(initialWorkOrders);
  const [schedules, setSchedules] = useState<PmSchedule[]>(initialSchedules);
  const [actionTemplates, setActionTemplates] = useState<ActionTemplateItem[]>(initialActionTemplates);
  const [personnelList, setPersonnelList] = useState<PersonnelMember[]>(initialPersonnel);
  const [partRequisitions, setPartRequisitions] = useState<PartRequisitionItem[]>(initialPartRequisitions);
  const [purchaseRequests, setPurchaseRequests] = useState<PurchaseRequestItem[]>(initialPurchaseRequests);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [includeArchived, setIncludeArchived] = useState<boolean>(false);

  const initialSelectedWoId = useMemo(() => {
    const byId = Number(prefillWorkOrderId);
    if (byId && initialWorkOrders.some((w) => w.id === byId)) return byId;
    const byEm = Number(prefillEmLogId);
    if (byEm) {
      const found = initialWorkOrders.find((w) => w.em_log_id === byEm);
      if (found) return found.id;
    }
    return initialWorkOrders[0]?.id ?? null;
  }, [prefillWorkOrderId, prefillEmLogId, initialWorkOrders]);

  const [selectedWoId, setSelectedWoId] = useState<number | null>(initialSelectedWoId);
  const [reqPartId, setReqPartId] = useState<number | ''>('');
  const [reqQty, setReqQty] = useState<number>(1);
  const [reqPriority, setReqPriority] = useState<'normal' | 'urgent' | 'critical'>('normal');
  const [reqNotes, setReqNotes] = useState('');
  const [reqSubmitting, setReqSubmitting] = useState(false);

  // Inline Purchase Request modal/panel for missing/low-stock part
  const [showPurchaseBox, setShowPurchaseBox] = useState(false);
  const [purPartName, setPurPartName] = useState('');
  const [purPartCode, setPurPartCode] = useState('');
  const [purQty, setPurQty] = useState<number>(1);
  const [purUnit, setPurUnit] = useState('عدد');
  const [purUrgency, setPurUrgency] = useState<'normal' | 'urgent' | 'critical'>('urgent');
  const [purJustification, setPurJustification] = useState('');
  const [purLinkedPartId, setPurLinkedPartId] = useState<number | null>(null);
  const [purLinkedReqId, setPurLinkedReqId] = useState<number | null>(null);

  const defaultAssetId = Number(prefillAssetId) || assets.find((a) => a.level >= 3)?.id || assets[0]?.id || 1;

  // Draft for Work Order
  const [woAssetId, setWoAssetId] = useState<number>(defaultAssetId);
  const [woType, setWoType] = useState<'PM' | 'CM' | 'EM'>('PM');
  const [woPriority, setWoPriority] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [woTitle, setWoTitle] = useState('');
  const [woAssigned, setWoAssigned] = useState('');
  const [woAssignedCustom, setWoAssignedCustom] = useState('');
  const [woDueDate, setWoDueDate] = useState(() => getCurrentTehranDateIso());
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
  const [pmNextDate, setPmNextDate] = useState(() => getCurrentTehranDateIso());
  const [pmChecklist, setPmChecklist] = useState('');

  // Draft for Default Action Template
  const [tplEquipmentType, setTplEquipmentType] = useState<string>(equipmentTypes[0]?.name || 'موتور');
  const [tplTitle, setTplTitle] = useState('');
  const [tplMinutes, setTplMinutes] = useState<number>(30);
  const [tplNotes, setTplNotes] = useState('');

  // Edit WO / Progress / Edit Audit History / Closure Workflow State
  const [submittingDraft, setSubmittingDraft] = useState(false);
  const [editModeOpen, setEditModeOpen] = useState(false);
  const [editWoTitle, setEditWoTitle] = useState('');
  const [editWoType, setEditWoType] = useState<'PM' | 'CM' | 'EM'>('PM');
  const [editWoPriority, setEditWoPriority] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [editWoAssigned, setEditWoAssigned] = useState('');
  const [editWoDueDate, setEditWoDueDate] = useState('');
  const [editWoDesc, setEditWoDesc] = useState('');
  const [savingWoEdit, setSavingWoEdit] = useState(false);

  const [progOpen, setProgOpen] = useState(false);
  const [progNote, setProgNote] = useState('');
  const [progHours, setProgHours] = useState<number>(0.5);
  const [savingProg, setSavingProg] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [woHistory, setWoHistory] = useState<Record<number, DocumentEditHistoryEntry[]>>({});
  const [historyBusy, setHistoryBusy] = useState(false);

  const [submitClosureOpen, setSubmitClosureOpen] = useState(false);
  const [closureCompleteNotes, setClosureCompleteNotes] = useState('');
  const [closureActualHours, setClosureActualHours] = useState<number>(1);
  const [closureReviewNote, setClosureReviewNote] = useState('');
  const [closureBusy, setClosureBusy] = useState(false);

  const [closureSettings, setClosureSettings] = useState<ClosureSettings>(
    initialClosureSettings ?? {
      closure_approval_enabled: true,
      default_closure_chain: [
        { order: 1, stage_title: 'تایید سرپرست ایجادکننده', approver_mode: 'creator_supervisor' },
        { order: 2, stage_title: 'تایید سرپرست مجری', approver_mode: 'resolver_supervisor' },
        { order: 3, stage_title: 'تایید نهایی مسئول نت (PM)', approver_mode: 'pm_manager' },
      ],
    },
  );
  const [savingClosureSettings, setSavingClosureSettings] = useState(false);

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
    if (!initialClosureSettings) {
      void api
        .getClosureSettings()
        .then((res) => setClosureSettings(res.settings))
        .catch(() => {
          // ignore
        });
    }
  }, [initialClosureSettings]);

  useEffect(() => {
    if (woAssetId) {
      void api
        .listResponsibilities(woAssetId, true)
        .then((res) => setAssetResps(res.items))
        .catch(() => setAssetResps([]));
    }
  }, [woAssetId]);

  const refreshLists = async (withArchived = includeArchived) => {
    const [woRes, pmRes, tplRes, reqRes, purRes] = await Promise.all([
      api.listWorkOrders(statusFilter, withArchived),
      api.listPmSchedules(),
      api.listActionTemplates(),
      hidePartsDetail ? Promise.resolve({ items: [] as PartRequisitionItem[] }) : api.listPartRequisitions(),
      hidePartsDetail ? Promise.resolve({ items: [] as PurchaseRequestItem[] }) : api.listPurchaseRequests(),
    ]);
    setWorkOrders(woRes.items);
    setSchedules(pmRes.items);
    setActionTemplates(tplRes.items);
    setPartRequisitions(reqRes.items);
    setPurchaseRequests(purRes.items);
  };

  useEffect(() => {
    void refreshLists(includeArchived);
  }, [statusFilter, includeArchived]);

  const handleSaveNewWorkOrder = async () => {
    if (!canCreateWo) {
      onNotifyError('شما مجوز ثبت دستور کار جدید را ندارید.');
      return;
    }
    if (!woTitle.trim()) {
      onNotifyError('عنوان دستور کار را وارد کنید.');
      return;
    }
    setSubmittingDraft(true);
    try {
      const combinedDesc = [
        woDesc.trim(),
        selectedActions.length > 0 ? `اقدامات انتخاب‌شده:\n- ${selectedActions.join('\n- ')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const finalAssigned = woAssigned === '__custom__' ? woAssignedCustom.trim() : woAssigned;

      const res = await api.createWorkOrder({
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
      setSelectedWoId(res.item.id);
      onDataMutated();
      onNotifySaved(`دستور کار جدید (${res.item.doc_number || res.item.wo_number}) ثبت شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت دستور کار');
    } finally {
      setSubmittingDraft(false);
    }
  };

  const handleSaveNewPmSchedule = async () => {
    if (!canCreateWo) {
      onNotifyError('شما مجوز ثبت برنامه PM را ندارید.');
      return;
    }
    if (!pmTitle.trim()) {
      onNotifyError('عنوان برنامه نت پیشگیرانه را وارد کنید.');
      return;
    }
    setSubmittingDraft(true);
    try {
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
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت برنامه PM');
    } finally {
      setSubmittingDraft(false);
    }
  };

  const handleSaveNewActionTemplate = async () => {
    if (!canCreateWo) {
      onNotifyError('شما مجوز ثبت اقدام پیش‌فرض را ندارید.');
      return;
    }
    if (!tplTitle.trim()) {
      onNotifyError('عنوان اقدام پیش‌فرض را وارد کنید.');
      return;
    }
    setSubmittingDraft(true);
    try {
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
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت اقدام پیش‌فرض');
    } finally {
      setSubmittingDraft(false);
    }
  };

  const handleSaveClosureSettings = async () => {
    setSavingClosureSettings(true);
    try {
      const res = await api.saveClosureSettings({
        closure_approval_enabled: closureSettings.closure_approval_enabled,
        default_closure_chain: closureSettings.default_closure_chain.map((st, idx) => ({
          ...st,
          order: idx + 1,
        })),
      });
      setClosureSettings(res.settings);
      onDataMutated();
      onNotifySaved('تنظیمات سلسله‌مراتب تایید بستن دستور کار و EM ذخیره شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره تنظیمات تایید بستن');
    } finally {
      setSavingClosureSettings(false);
    }
  };

  useEffect(() => {
    onRegisterSave(async () => {
      if (tab === 'work_orders') {
        await handleSaveNewWorkOrder();
      } else if (tab === 'pm_schedules') {
        await handleSaveNewPmSchedule();
      } else if (tab === 'action_templates') {
        await handleSaveNewActionTemplate();
      } else {
        await handleSaveClosureSettings();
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
    closureSettings,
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

  const selectedWo = useMemo(
    () => workOrders.find((w) => w.id === selectedWoId) ?? workOrders[0] ?? null,
    [workOrders, selectedWoId],
  );

  useEffect(() => {
    setEditModeOpen(false);
    setProgOpen(false);
    setHistoryOpen(false);
    setSubmitClosureOpen(false);
  }, [selectedWo?.id]);

  const startEditSelectedWo = () => {
    if (!selectedWo) return;
    setEditWoTitle(selectedWo.title);
    setEditWoType(selectedWo.wo_type);
    setEditWoPriority(selectedWo.priority);
    setEditWoAssigned(selectedWo.assigned_to || '');
    setEditWoDueDate(selectedWo.due_date || getCurrentTehranDateIso());
    setEditWoDesc(selectedWo.description || '');
    setEditModeOpen(true);
  };

  const handleSaveSelectedWoEdit = async () => {
    if (!selectedWo) return;
    if (!editWoTitle.trim()) {
      onNotifyError('عنوان دستور کار نمی‌تواند خالی باشد.');
      return;
    }
    setSavingWoEdit(true);
    try {
      await api.updateWorkOrder(selectedWo.id, {
        title: editWoTitle.trim(),
        wo_type: editWoType,
        priority: editWoPriority,
        assigned_to: editWoAssigned.trim(),
        due_date: editWoDueDate,
        description: editWoDesc.trim(),
      });
      setEditModeOpen(false);
      await refreshLists();
      if (historyOpen) {
        const h = await api.getEditHistory('work_order', selectedWo.id);
        setWoHistory((prev) => ({ ...prev, [selectedWo.id]: h.items }));
      }
      onDataMutated();
      onNotifySaved(`ویرایش سند ${selectedWo.doc_number || selectedWo.wo_number} با تاریخچه تغییرات ثبت شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ویرایش دستور کار');
    } finally {
      setSavingWoEdit(false);
    }
  };

  const handleLogWoProgress = async () => {
    if (!selectedWo) return;
    if (!progNote.trim()) {
      onNotifyError('شرح پیشرفت انجام‌شده را وارد کنید.');
      return;
    }
    setSavingProg(true);
    try {
      await api.logWorkOrderProgress(selectedWo.id, {
        note: progNote.trim(),
        hours_spent: progHours || 0,
      });
      setProgNote('');
      setProgOpen(false);
      await refreshLists();
      onDataMutated();
      onNotifySaved(`پیشرفت کار برای ${selectedWo.doc_number || selectedWo.wo_number} ثبت شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت پیشرفت کار');
    } finally {
      setSavingProg(false);
    }
  };

  const toggleWoHistory = async () => {
    if (!selectedWo) return;
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    setHistoryBusy(true);
    try {
      const res = await api.getEditHistory('work_order', selectedWo.id);
      setWoHistory((prev) => ({ ...prev, [selectedWo.id]: res.items }));
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در دریافت تاریخچه ویرایش‌ها');
    } finally {
      setHistoryBusy(false);
    }
  };

  const handleSubmitWoClosure = async () => {
    if (!selectedWo) return;
    setClosureBusy(true);
    try {
      const res = await api.submitWorkOrderClosure(selectedWo.id, {
        completion_notes: closureCompleteNotes.trim(),
        actual_work_hours: closureActualHours,
      });
      setSubmitClosureOpen(false);
      setClosureCompleteNotes('');
      await refreshLists();
      onDataMutated();
      if (res.item.is_archived) {
        onNotifySaved(`دستور کار ${selectedWo.doc_number || selectedWo.wo_number} تکمیل، در گزارش کار ثبت و بایگانی شد.`);
      } else {
        onNotifySaved(`دستور کار ${selectedWo.doc_number || selectedWo.wo_number} برای تایید سلسله‌مراتب ارسال شد.`);
      }
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ارسال برای تایید بستن');
    } finally {
      setClosureBusy(false);
    }
  };

  const handleReviewWoClosure = async (decision: 'approve' | 'reject') => {
    if (!selectedWo) return;
    setClosureBusy(true);
    try {
      const res = await api.reviewWorkOrderClosure(selectedWo.id, decision, closureReviewNote.trim());
      setClosureReviewNote('');
      await refreshLists();
      onDataMutated();
      if (decision === 'reject') {
        onNotifySaved(`دستور کار ${selectedWo.doc_number || selectedWo.wo_number} برای تکمیل/اصلاح عودت داده شد.`);
      } else if (res.item.is_archived) {
        onNotifySaved(`تایید نهایی انجام شد؛ سند ${selectedWo.doc_number || selectedWo.wo_number} به گزارش کار و بایگانی منتقل شد.`);
      } else {
        onNotifySaved(`مرحله تایید بستن سند ${selectedWo.doc_number || selectedWo.wo_number} ثبت شد.`);
      }
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بررسی تایید بستن');
    } finally {
      setClosureBusy(false);
    }
  };

  const selectedWoEm = useMemo(
    () => (selectedWo?.em_log_id ? emLogs.find((e) => e.id === selectedWo.em_log_id) ?? null : null),
    [selectedWo, emLogs],
  );

  const selectedWoParts = useMemo(() => {
    if (!selectedWo || hidePartsDetail) return [];
    const direct = spareParts.filter((sp) => sp.asset_node_id === selectedWo.asset_node_id);
    return direct.length > 0 ? direct : spareParts;
  }, [selectedWo, spareParts, hidePartsDetail]);

  const selectedWoRequisitions = useMemo(
    () => (selectedWo ? partRequisitions.filter((r) => r.work_order_id === selectedWo.id) : []),
    [selectedWo, partRequisitions],
  );

  const handleCreateRequisition = async (partId?: number) => {
    if (!selectedWo) return;
    const pid = partId || Number(reqPartId);
    if (!pid) {
      onNotifyError('ابتدا قطعه مورد نیاز تجهیز را انتخاب کنید.');
      return;
    }
    setReqSubmitting(true);
    try {
      const res = await api.createPartRequisition({
        asset_node_id: selectedWo.asset_node_id,
        spare_part_id: pid,
        requested_qty: reqQty || 1,
        work_order_id: selectedWo.id,
        em_log_id: selectedWo.em_log_id ?? null,
        priority: reqPriority,
        notes: reqNotes.trim() || `درخواست برای دستور کار ${selectedWo.wo_number}`,
      });
      setReqNotes('');
      setReqQty(1);
      await refreshLists();
      onDataMutated();
      onNotifySaved(`درخواست قطعه ${res.item.req_number} ثبت و در مسیر تایید سلسله‌مراتبی/انبار قرار گرفت.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت درخواست قطعه');
    } finally {
      setReqSubmitting(false);
    }
  };

  const handleReviewReq = async (reqId: number, decision: 'approve' | 'reject') => {
    try {
      await api.reviewPartRequisition(reqId, decision, '');
      await refreshLists();
      onDataMutated();
      onNotifySaved(decision === 'approve' ? 'مرحله تایید درخواست قطعه انجام شد.' : 'درخواست قطعه رد شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بررسی درخواست قطعه');
    }
  };

  const handleSubmitPurchaseRequest = async () => {
    if (!purPartName.trim()) {
      onNotifyError('نام قطعه یا کالای درخواستی برای خرید را وارد کنید.');
      return;
    }
    try {
      const res = await api.createPurchaseRequest({
        spare_part_id: purLinkedPartId,
        part_code: purPartCode.trim(),
        part_name: purPartName.trim(),
        unit: purUnit.trim() || 'عدد',
        requested_qty: purQty || 1,
        asset_node_id: selectedWo?.asset_node_id ?? null,
        part_requisition_id: purLinkedReqId,
        urgency: purUrgency,
        justification: purJustification.trim() || (selectedWo ? `مورد نیاز برای ${selectedWo.wo_number}` : ''),
      });
      setShowPurchaseBox(false);
      setPurPartName('');
      setPurPartCode('');
      setPurJustification('');
      setPurLinkedPartId(null);
      setPurLinkedReqId(null);
      await refreshLists();
      onDataMutated();
      onNotifySaved(`درخواست خرید ${res.item.pr_number} ثبت و به چرخه تایید ارسال شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت درخواست خرید');
    }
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
            اقدامات پیش‌فرض تجهیزات ({formatDigits(actionTemplates.length, prefs.digits)})
          </button>
          {canConfigureClosure && (
            <button
              type="button"
              onClick={() => setTab('closure_settings')}
              className={`px-3.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                tab === 'closure_settings'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              زنجیره تایید بستن
            </button>
          )}
        </div>

        {tab === 'work_orders' && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
              />
              <span>نمایش بایگانی‌شده‌ها</span>
            </label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="all">همه وضعیت‌ها</option>
              <option value="open">باز</option>
              <option value="in_progress">در حال انجام</option>
              <option value="pending_closure">در انتظار تایید بستن</option>
              <option value="completed">تکمیل‌شده</option>
            </select>
          </div>
        )}
      </div>

      {/* TAB 1: Work Orders + TreeBrowser + Dynamic Personnel Assignee */}
      {tab === 'work_orders' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {canCreateWo && (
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
              <div className="space-y-1">
                <span className="text-slate-600 dark:text-slate-300 block">موعد انجام</span>
                <JalaliDatePicker value={woDueDate} onChange={setWoDueDate} prefs={prefs} />
              </div>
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

            <SectionActionFooter
              submitLabel="ثبت دستور کار"
              isSaving={submittingDraft}
              onSubmit={() => void handleSaveNewWorkOrder()}
              onCancel={() => {
                setWoTitle('');
                setWoDesc('');
                setSelectedActions([]);
                setConsumedParts([]);
              }}
            />
          </div>
          )}

          <div className={`${canCreateWo ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-4`}>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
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
                  {workOrders.map((wo) => {
                    const isSel = selectedWo?.id === wo.id;
                    return (
                      <tr
                        key={wo.id}
                        onClick={() => setSelectedWoId(wo.id)}
                        className={`cursor-pointer transition-colors ${
                          isSel
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                          <div className="font-semibold text-blue-800 dark:text-blue-300">
                            {wo.doc_number || wo.wo_number}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {wo.wo_type}
                            {(wo.edit_count ?? 0) > 0 ? ` · ${formatDigits(wo.edit_count ?? 0, prefs.digits)} ویرایش` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{wo.title}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {wo.asset_name} ({wo.equipment_type || 'عمومی'})
                            {wo.selected_actions?.length ? ` · ${formatDigits(wo.selected_actions.length, prefs.digits)} اقدام` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                          <div>{wo.assigned_to || '—'}</div>
                          <div className="font-mono-tabular text-[11px] text-slate-400">
                            {formatDate(wo.due_date, prefs)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                          {canEditWo && !wo.is_archived && wo.closure_status !== 'pending_closure' ? (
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
                          ) : (
                            <span className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px]">
                              {wo.closure_status === 'closed_archived' || wo.is_archived
                                ? 'بسته‌شده و بایگانی'
                                : wo.closure_status === 'pending_closure'
                                  ? 'در انتظار تایید بستن'
                                  : wo.status === 'completed'
                                    ? 'تکمیل‌شده'
                                    : wo.status === 'in_progress'
                                      ? 'در حال انجام'
                                      : wo.status === 'cancelled'
                                        ? 'لغو'
                                        : 'باز'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {workOrders.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-500">
                        دستور کار فعالی در این فیلتر وجود ندارد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Selected Work Order Detail + Edit + Progress + History + Closure Workflow + Parts */}
            {selectedWo && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-200 font-mono-tabular text-[11px] font-semibold">
                        سند: {selectedWo.doc_number || selectedWo.wo_number}
                      </span>
                      <span className="font-bold text-sm text-slate-900 dark:text-slate-100">
                        {selectedWo.title}
                      </span>
                      {(selectedWo.edit_count ?? 0) > 0 && (
                        <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300 text-[10px]">
                          {formatDigits(selectedWo.edit_count ?? 0, prefs.digits)} ویرایش
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      تجهیز: <strong>{selectedWo.asset_name}</strong> ({selectedWo.asset_code}) · مسئول:{' '}
                      {selectedWo.assigned_to || '—'}
                      {selectedWoEm ? ` · مرتبط با توقف EM: ${selectedWoEm.title}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(selectedWo.can_user_edit ?? canEditWo) && (
                      <button
                        type="button"
                        onClick={() => (editModeOpen ? setEditModeOpen(false) : startEditSelectedWo())}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] cursor-pointer"
                      >
                        {editModeOpen ? 'بستن ویرایش' : 'ویرایش دستور کار'}
                      </button>
                    )}
                    {!selectedWo.is_archived && (selectedWo.can_user_progress ?? canEditWo) && (
                      <button
                        type="button"
                        onClick={() => setProgOpen((v) => !v)}
                        className="px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-[11px] cursor-pointer"
                      >
                        ثبت پیشرفت
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void toggleWoHistory()}
                      className="px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800 text-purple-700 dark:text-purple-300 text-[11px] cursor-pointer"
                    >
                      {historyOpen ? 'بستن تاریخچه' : 'تاریخچه ویرایش‌ها'}
                    </button>
                    {!selectedWo.is_archived &&
                      selectedWo.closure_status !== 'pending_closure' &&
                      selectedWo.closure_status !== 'closed_archived' &&
                      (selectedWo.can_user_progress ?? canEditWo) && (
                        <button
                          type="button"
                          onClick={() => {
                            setClosureActualHours(selectedWo.actual_work_hours || 1);
                            setSubmitClosureOpen((v) => !v);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-medium cursor-pointer"
                        >
                          ارسال برای تایید بستن
                        </button>
                      )}
                    {canViewStorekeeper && onOpenRelatedForm && (
                      <button
                        type="button"
                        onClick={() => onOpenRelatedForm('storekeeper', { tab: 'requisitions' })}
                        className="px-2.5 py-1 rounded-lg border border-blue-600 text-blue-700 dark:text-blue-400 text-[11px] cursor-pointer"
                      >
                        کارتابل انباردار
                      </button>
                    )}
                  </div>
                </div>

                {selectedWo.description && (
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-950/50 p-2.5 text-slate-700 dark:text-slate-300 whitespace-pre-line">
                    {selectedWo.description}
                  </div>
                )}

                {/* Inline Edit Selected WO */}
                {editModeOpen && (
                  <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 p-3 space-y-2.5">
                    <div className="font-semibold text-blue-900 dark:text-blue-200">
                      ویرایش دستور کار ({selectedWo.doc_number || selectedWo.wo_number})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="block space-y-1 sm:col-span-2">
                        <span>عنوان دستور کار *</span>
                        <input
                          type="text"
                          value={editWoTitle}
                          onChange={(e) => setEditWoTitle(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>نوع</span>
                        <select
                          value={editWoType}
                          onChange={(e) => setEditWoType(e.target.value as 'PM' | 'CM' | 'EM')}
                          className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          <option value="PM">PM</option>
                          <option value="CM">CM</option>
                          <option value="EM">EM</option>
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span>اولویت</span>
                        <select
                          value={editWoPriority}
                          onChange={(e) => setEditWoPriority(e.target.value as typeof editWoPriority)}
                          className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          <option value="low">عادی</option>
                          <option value="medium">متوسط</option>
                          <option value="high">بالا</option>
                          <option value="critical">بحرانی</option>
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span>مسئول انجام</span>
                        <input
                          type="text"
                          value={editWoAssigned}
                          onChange={(e) => setEditWoAssigned(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                      <div className="block space-y-1">
                        <span>موعد انجام</span>
                        <JalaliDatePicker value={editWoDueDate} onChange={setEditWoDueDate} prefs={prefs} />
                      </div>
                      <label className="block space-y-1 sm:col-span-2">
                        <span>شرح و توضیحات</span>
                        <textarea
                          rows={2}
                          value={editWoDesc}
                          onChange={(e) => setEditWoDesc(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </label>
                    </div>
                    <SectionActionFooter
                      submitLabel="ثبت تغییرات ویرایش"
                      isSaving={savingWoEdit}
                      onSubmit={() => void handleSaveSelectedWoEdit()}
                      onCancel={() => setEditModeOpen(false)}
                    />
                  </div>
                )}

                {/* Inline Progress Logging */}
                {progOpen && (
                  <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      ثبت پیشرفت کار دستور کار
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={progNote}
                        onChange={(e) => setProgNote(e.target.value)}
                        placeholder="شرح اقدامات انجام‌شده در این مرحله..."
                        className="sm:col-span-3 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <input
                        type="number"
                        min={0}
                        step={0.25}
                        value={progHours}
                        onChange={(e) => setProgHours(Number(e.target.value) || 0)}
                        placeholder="ساعت کار"
                        className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                    </div>
                    <SectionActionFooter
                      submitLabel="ثبت پیشرفت"
                      isSaving={savingProg}
                      onSubmit={() => void handleLogWoProgress()}
                      onCancel={() => setProgOpen(false)}
                    />
                  </div>
                )}

                {/* Progress Timeline */}
                {selectedWo.progress_notes && selectedWo.progress_notes.length > 0 && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2.5 space-y-1">
                    <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      گزارش پیشرفت‌ها ({formatDigits(selectedWo.progress_notes.length, prefs.digits)}):
                    </div>
                    {selectedWo.progress_notes.map((pn, idx) => (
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

                {/* Submit for Closure Panel */}
                {submitClosureOpen && (
                  <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2">
                    <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                      ارسال دستور کار جهت تایید بستن و بایگانی
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={closureCompleteNotes}
                        onChange={(e) => setClosureCompleteNotes(e.target.value)}
                        placeholder="گزارش نهایی انجام کار..."
                        className="sm:col-span-3 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <input
                        type="number"
                        min={0.25}
                        step={0.25}
                        value={closureActualHours}
                        onChange={(e) => setClosureActualHours(Number(e.target.value) || 0.5)}
                        placeholder="ساعت کار کل"
                        className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                    </div>
                    <SectionActionFooter
                      submitLabel="تایید و ارسال به سلسله‌مراتب"
                      isSaving={closureBusy}
                      onSubmit={() => void handleSubmitWoClosure()}
                      onCancel={() => setSubmitClosureOpen(false)}
                    />
                  </div>
                )}

                {/* Closure Steps Pipeline */}
                {selectedWo.closure_steps && selectedWo.closure_steps.length > 0 && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50/40 dark:bg-amber-950/20 p-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                      مراحل تایید بستن دستور کار و انتقال به بایگانی:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedWo.closure_steps.map((st) => (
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
                    {selectedWo.can_approve_closure_stage && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={closureReviewNote}
                          onChange={(e) => setClosureReviewNote(e.target.value)}
                          placeholder="یادداشت تایید یا دلیل عودت..."
                          className="flex-1 min-w-[160px] px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                        />
                        <button
                          type="button"
                          disabled={closureBusy}
                          onClick={() => void handleReviewWoClosure('approve')}
                          className="px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-medium cursor-pointer"
                        >
                          تایید بستن
                        </button>
                        <button
                          type="button"
                          disabled={closureBusy}
                          onClick={() => void handleReviewWoClosure('reject')}
                          className="px-3 py-1 rounded-lg bg-red-700 hover:bg-red-800 text-white text-[11px] font-medium cursor-pointer"
                        >
                          عودت برای اصلاح
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Edit Audit Trail History */}
                {historyOpen && (
                  <div className="rounded-lg border border-purple-200 dark:border-purple-900 bg-purple-50/30 dark:bg-purple-950/20 p-3 space-y-2">
                    <div className="font-semibold text-purple-900 dark:text-purple-200">
                      تاریخچه ویرایش‌های سند {selectedWo.doc_number || selectedWo.wo_number}
                    </div>
                    {historyBusy ? (
                      <div className="text-[11px] text-slate-500">در حال بارگذاری...</div>
                    ) : (woHistory[selectedWo.id] ?? []).length === 0 ? (
                      <div className="text-[11px] text-slate-500">هنوز ویرایشی روی این سند ثبت نشده است.</div>
                    ) : (
                      <div className="space-y-2 max-h-56 overflow-y-auto">
                        {(woHistory[selectedWo.id] ?? []).map((h) => (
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

                {selectedWo.consumed_parts && selectedWo.consumed_parts.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                      قطعات تحویلی / مصرف‌شده در این دستور کار:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedWo.consumed_parts.map((cp, i) => (
                        <span
                          key={`${cp.part_id}-${i}`}
                          className="px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 text-[11px]"
                        >
                          {cp.part_name} × {formatDigits(cp.qty, prefs.digits)}
                          {cp.doc_number ? ` (سند ${cp.doc_number})` : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {!hidePartsDetail && (
                  <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        قطعات یدکی تجهیز و ثبت درخواست قطعه به انباردار ({selectedWoParts.length})
                      </span>
                      {canRequestParts && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPurchaseBox((v) => !v);
                            setPurLinkedPartId(null);
                            setPurLinkedReqId(null);
                          }}
                          className="px-2.5 py-1 rounded-lg border border-amber-500 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-[11px] font-medium cursor-pointer"
                        >
                          + فرم درخواست خرید به انبار
                        </button>
                      )}
                    </div>

                    {canRequestParts && (
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3">
                        <label className="sm:col-span-5 block space-y-1">
                          <span>انتخاب قطعه تجهیز / انبار *</span>
                          <select
                            value={reqPartId}
                            onChange={(e) => setReqPartId(e.target.value ? Number(e.target.value) : '')}
                            className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            <option value="">انتخاب قطعه...</option>
                            {selectedWoParts.map((sp) => (
                              <option key={sp.id} value={sp.id}>
                                {sp.name} ({sp.part_code}) · موجودی: {sp.quantity} {sp.unit}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="sm:col-span-2 block space-y-1">
                          <span>تعداد</span>
                          <input
                            type="number"
                            min={1}
                            value={reqQty}
                            onChange={(e) => setReqQty(Number(e.target.value) || 1)}
                            className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                          />
                        </label>
                        <label className="sm:col-span-2 block space-y-1">
                          <span>اولویت</span>
                          <select
                            value={reqPriority}
                            onChange={(e) => setReqPriority(e.target.value as typeof reqPriority)}
                            className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            <option value="normal">عادی</option>
                            <option value="urgent">فوری</option>
                            <option value="critical">اضطراری</option>
                          </select>
                        </label>
                        <div className="sm:col-span-3">
                          <button
                            type="button"
                            disabled={reqSubmitting}
                            onClick={() => void handleCreateRequisition()}
                            className="w-full py-1.5 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {reqSubmitting ? 'در حال ثبت...' : 'ثبت درخواست قطعه'}
                          </button>
                        </div>
                        <input
                          type="text"
                          value={reqNotes}
                          onChange={(e) => setReqNotes(e.target.value)}
                          placeholder="توضیح یا کد فنی مورد نیاز..."
                          className="sm:col-span-12 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    )}

                    {/* Quick shortage purchase form */}
                    {showPurchaseBox && canRequestParts && (
                      <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 p-3 space-y-2">
                        <div className="font-semibold text-amber-900 dark:text-amber-200">
                          فرم درخواست خرید کالا به انبار (تایید سلسله‌مراتبی و تحویل به انباردار)
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                          <input
                            type="text"
                            value={purPartName}
                            onChange={(e) => setPurPartName(e.target.value)}
                            placeholder="نام قطعه / کالا *"
                            className="sm:col-span-2 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <input
                            type="text"
                            value={purPartCode}
                            onChange={(e) => setPurPartCode(e.target.value)}
                            placeholder="کد فنی (اختیاری)"
                            className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                          />
                          <div className="flex gap-1">
                            <input
                              type="number"
                              min={1}
                              value={purQty}
                              onChange={(e) => setPurQty(Number(e.target.value) || 1)}
                              className="w-16 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                            />
                            <input
                              type="text"
                              value={purUnit}
                              onChange={(e) => setPurUnit(e.target.value)}
                              placeholder="واحد"
                              className="flex-1 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                            />
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={purUrgency}
                            onChange={(e) => setPurUrgency(e.target.value as typeof purUrgency)}
                            className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            <option value="normal">فوریت عادی</option>
                            <option value="urgent">فوری</option>
                            <option value="critical">توقف خط (بحرانی)</option>
                          </select>
                          <input
                            type="text"
                            value={purJustification}
                            onChange={(e) => setPurJustification(e.target.value)}
                            placeholder="دلیل نیاز و توضیح جهت تایید مدیران..."
                            className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSubmitPurchaseRequest()}
                            className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
                          >
                            ارسال درخواست خرید
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Equipment Spare Parts BOM cards with shortage quick buttons */}
                    {selectedWoParts.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto">
                        {selectedWoParts.map((sp) => (
                          <div
                            key={sp.id}
                            className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2 bg-slate-50/40 dark:bg-slate-950/30"
                          >
                            <div className="min-w-0">
                              <div className="font-medium truncate">{sp.name}</div>
                              <div className="text-[11px] font-mono-tabular text-slate-500">
                                {sp.part_code} · موجودی: {formatDigits(sp.quantity, prefs.digits)} {sp.unit}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {canRequestParts && sp.quantity > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void handleCreateRequisition(sp.id)}
                                  className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[10px] cursor-pointer"
                                >
                                  درخواست
                                </button>
                              )}
                              {canRequestParts && sp.quantity <= sp.min_stock && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPurLinkedPartId(sp.id);
                                    setPurPartName(sp.name);
                                    setPurPartCode(sp.part_code);
                                    setPurUnit(sp.unit);
                                    setShowPurchaseBox(true);
                                  }}
                                  className="px-2 py-1 rounded border border-amber-500 text-amber-700 dark:text-amber-300 text-[10px] cursor-pointer"
                                >
                                  خرید
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Work Order Part Requisitions & Multi-Stage Status */}
                    {selectedWoRequisitions.length > 0 && (
                      <div className="space-y-2">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          درخواست‌های قطعه ثبت‌شده برای این دستور کار ({selectedWoRequisitions.length})
                        </div>
                        {selectedWoRequisitions.map((req) => (
                          <div
                            key={req.id}
                            className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <span className="font-mono-tabular font-semibold">{req.req_number}</span> ·{' '}
                                <strong>{req.part_name}</strong> ({formatDigits(req.requested_qty, prefs.digits)}{' '}
                                {req.part_unit || 'عدد'})
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">
                                  {req.status === 'delivered'
                                    ? `تحویل شد (${req.warehouse_doc_number || ''})`
                                    : req.status === 'ready_for_store'
                                      ? 'تایید کامل · در صف تحویل انباردار'
                                      : req.status === 'rejected'
                                        ? 'ردشده'
                                        : 'در انتظار تایید سلسله‌مراتب'}
                                </span>
                                {req.can_approve_current_stage && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleReviewReq(req.id, 'approve')}
                                      className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] cursor-pointer"
                                    >
                                      تایید مرحله
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleReviewReq(req.id, 'reject')}
                                      className="px-2 py-0.5 rounded bg-red-600 text-white text-[10px] cursor-pointer"
                                    >
                                      رد
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            {req.approval_steps.length > 0 && (
                              <div className="flex flex-wrap gap-1 text-[10px]">
                                {req.approval_steps.map((st) => (
                                  <span
                                    key={st.order}
                                    className={`px-2 py-0.5 rounded border ${
                                      st.status === 'approved'
                                        ? 'border-emerald-300 text-emerald-700 dark:text-emerald-300'
                                        : st.status === 'rejected'
                                          ? 'border-red-300 text-red-700 dark:text-red-300'
                                          : 'border-slate-300 text-slate-500'
                                    }`}
                                  >
                                    {st.order}. {st.stage_title} (
                                    {st.actor_name || st.candidate_names.join(' / ') || 'مدیر'})
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {purchaseRequests.filter((pu) => pu.asset_node_id === selectedWo.asset_node_id).length > 0 && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        تعداد درخواست خرید مرتبط با این تجهیز:{' '}
                        {formatDigits(
                          purchaseRequests.filter((pu) => pu.asset_node_id === selectedWo.asset_node_id).length,
                          prefs.digits,
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: PM Schedules with TreeBrowser & Personnel Selector */}
      {tab === 'pm_schedules' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {canCreateWo && (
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
              <div className="space-y-1">
                <span className="block">سررسید بعدی</span>
                <JalaliDatePicker value={pmNextDate} onChange={setPmNextDate} prefs={prefs} />
              </div>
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

            <SectionActionFooter
              submitLabel="ثبت برنامه PM"
              isSaving={submittingDraft}
              onSubmit={() => void handleSaveNewPmSchedule()}
              onCancel={() => {
                setPmTitle('');
                setPmChecklist('');
              }}
            />
          </div>
          )}

          <div className={`${canCreateWo ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-3`}>
            {schedules.map((pm) => (
              <div
                key={pm.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-start justify-between gap-3 bg-white dark:bg-slate-900"
              >
                <div className="space-y-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">{pm.title}</div>
                  <div className="text-slate-500 dark:text-slate-400">
                    {pm.asset_name} · {pm.assigned_to || 'تیم نت'} · سررسید:{' '}
                    <span className="font-mono-tabular">{formatDate(pm.next_due_date, prefs)}</span>
                  </div>
                  {pm.checklist_items.length > 0 && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      چک‌لیست: {pm.checklist_items.join(' · ')}
                    </div>
                  )}
                </div>
                {canCreateWo && (
                  <button
                    type="button"
                    onClick={() => void createWoFromSchedule(pm)}
                    className="px-3 py-1.5 rounded-lg border border-blue-600 text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 whitespace-nowrap cursor-pointer"
                  >
                    صدور دستور کار
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Default Actions Library per Equipment Type */}
      {tab === 'action_templates' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {canCreateWo && (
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

            <SectionActionFooter
              submitLabel="ثبت اقدام پیش‌فرض"
              isSaving={submittingDraft}
              onSubmit={() => void handleSaveNewActionTemplate()}
              onCancel={() => {
                setTplTitle('');
                setTplNotes('');
              }}
            />
          </div>
          )}

          <div className={`${canCreateWo ? 'lg:col-span-7' : 'lg:col-span-12'} rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900`}>
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 text-right font-medium">نوع تجهیز</th>
                  <th className="py-2.5 px-3 text-right font-medium">اقدام پیش‌فرض</th>
                  <th className="py-2.5 px-3 text-left font-medium">زمان</th>
                  {canDeleteWo && <th className="py-2.5 px-3 text-center font-medium">حذف</th>}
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
                    {canDeleteWo && (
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
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: Configurable Closure Approval Hierarchy Settings */}
      {tab === 'closure_settings' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                تنظیمات سلسله‌مراتب تایید بستن دستور کار و خرابی اضطراری (پیش از بایگانی)
              </h4>
              <p className="text-[11px] text-slate-500 mt-0.5">
                پس از ثبت پایان کار، سند ابتدا مراحل تایید زیر را طی کرده و سپس در گزارش کار و بایگانی ثبت می‌شود.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={closureSettings.closure_approval_enabled}
                onChange={(e) =>
                  setClosureSettings((s) => ({ ...s, closure_approval_enabled: e.target.checked }))
                }
              />
              <span>فعال بودن تایید سلسله‌مراتبی پیش از بایگانی</span>
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                مراحل تایید پیش‌فرض ({formatDigits(closureSettings.default_closure_chain.length, prefs.digits)} مرحله):
              </span>
              <button
                type="button"
                onClick={() =>
                  setClosureSettings((s) => ({
                    ...s,
                    default_closure_chain: [
                      ...s.default_closure_chain,
                      {
                        order: s.default_closure_chain.length + 1,
                        stage_title: `مرحله تایید ${s.default_closure_chain.length + 1}`,
                        approver_mode: 'direct_supervisor',
                      },
                    ],
                  }))
                }
                className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                + افزودن مرحله تایید
              </button>
            </div>

            {closureSettings.default_closure_chain.map((st, idx) => (
              <div
                key={idx}
                className="grid grid-cols-12 gap-2 items-center rounded-lg border border-slate-200 dark:border-slate-800 p-2 bg-slate-50/50 dark:bg-slate-950/40"
              >
                <span className="col-span-1 font-mono-tabular text-center font-semibold">
                  {formatDigits(idx + 1, prefs.digits)}
                </span>
                <input
                  type="text"
                  value={st.stage_title}
                  onChange={(e) =>
                    setClosureSettings((s) => ({
                      ...s,
                      default_closure_chain: s.default_closure_chain.map((x, i) =>
                        i === idx ? { ...x, stage_title: e.target.value } : x,
                      ),
                    }))
                  }
                  placeholder="عنوان مرحله..."
                  className="col-span-5 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <select
                  value={st.approver_mode}
                  onChange={(e) =>
                    setClosureSettings((s) => ({
                      ...s,
                      default_closure_chain: s.default_closure_chain.map((x, i) =>
                        i === idx
                          ? { ...x, approver_mode: e.target.value as ClosureChainStage['approver_mode'] }
                          : x,
                      ),
                    }))
                  }
                  className="col-span-5 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {CLOSURE_APPROVER_MODES.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setClosureSettings((s) => ({
                      ...s,
                      default_closure_chain: s.default_closure_chain.filter((_, i) => i !== idx),
                    }))
                  }
                  className="col-span-1 text-red-700 text-center cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <SectionActionFooter
            submitLabel="ثبت تنظیمات زنجیره تایید بستن"
            isSaving={savingClosureSettings}
            onSubmit={() => void handleSaveClosureSettings()}
            onCancel={() => {
              if (initialClosureSettings) setClosureSettings(initialClosureSettings);
            }}
          />
        </div>
      )}
    </div>
  );
}
