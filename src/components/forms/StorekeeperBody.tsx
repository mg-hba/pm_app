import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import {
  canUserDo,
  DEFAULT_PREFS,
  formatDateTime,
  formatDigits,
  type UserLocalePrefs,
} from '../../i18n';
import type {
  ApprovalChainStep,
  AssetNode,
  FormId,
  PartCategory,
  PartRequisitionItem,
  PersonnelMember,
  PurchaseRequestItem,
  SparePart,
  StorekeeperSettings,
  WarehouseAuditItem,
  WarehouseDocumentItem,
} from '../../types/pm';
import { getCurrentTehranDateTimeLocal } from '../../utils/jalali';
import { JalaliDateTimePicker } from '../JalaliDatePicker';
import { SectionActionFooter } from '../SectionActionFooter';
import { SectionDataTools } from '../SectionDataTools';

interface StorekeeperBodyProps {
  initialParts: SparePart[];
  partCategories: PartCategory[];
  assets: AssetNode[];
  initialPartRequisitions: PartRequisitionItem[];
  initialPurchaseRequests: PurchaseRequestItem[];
  initialDocuments: WarehouseDocumentItem[];
  initialAudits: WarehouseAuditItem[];
  initialSettings: StorekeeperSettings;
  personnel: PersonnelMember[];
  initialTab?: string;
  currentUser?: PersonnelMember | null;
  prefs?: UserLocalePrefs;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onOpenRelatedForm?: (formId: FormId, params?: Record<string, string | number>) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

type StoreTab = 'requisitions' | 'purchases' | 'warehouse' | 'audits' | 'settings';

const DOC_TYPE_LABELS: Record<string, string> = {
  receipt: 'رسید ورود به انبار',
  issue: 'حواله خروج از انبار',
  adjust: 'سند تعدیل دستی',
  requisition_issue: 'حواله خروج دستور کار',
  purchase_receipt: 'رسید خرید به انبار',
  audit_adjust: 'سند تعدیل انبارگردانی',
};

const REQ_STATUS_LABELS: Record<string, string> = {
  pending: 'در انتظار بررسی',
  in_approval: 'در جریان تایید',
  ready_for_store: 'آماده تحویل انباردار',
  delivered: 'تحویل شده (سند صادر شد)',
  rejected: 'رد شده',
};

const PR_STATUS_LABELS: Record<string, string> = {
  pending: 'در انتظار بررسی',
  in_approval: 'در جریان تایید',
  ready_for_receive: 'تایید نهایی (آماده دریافت در انبار)',
  received: 'دریافت شده در انبار (WH-IN)',
  rejected: 'رد شده',
};

const APPROVER_MODE_LABELS: Record<ApprovalChainStep['approver_mode'], string> = {
  direct_supervisor: 'سرپرست مستقیم',
  unit_manager: 'مدیر واحد / بخش',
  upper_manager: 'مدیر بالادستی (بر اساس سلسله‌مراتب)',
  role: 'سمت شغلی مشخص',
  person: 'شخص مشخص (مثلاً انباردار / مدیر فنی)',
};

function ChainEditor({
  title,
  steps,
  personnel,
  onChange,
  disabled,
  prefs,
}: {
  title: string;
  steps: ApprovalChainStep[];
  personnel: PersonnelMember[];
  onChange: (next: ApprovalChainStep[]) => void;
  disabled: boolean;
  prefs: UserLocalePrefs;
}) {
  const addStep = () => {
    const nextOrder = steps.length + 1;
    onChange([
      ...steps,
      {
        order: nextOrder,
        stage_title: `مرحله ${nextOrder}`,
        approver_mode: 'upper_manager',
        role_id: null,
        approver_id: null,
      },
    ]);
  };

  const updateStep = (idx: number, patch: Partial<ApprovalChainStep>) => {
    onChange(
      steps.map((s, i) => (i === idx ? { ...s, ...patch, order: i + 1 } : { ...s, order: i + 1 })),
    );
  };

  const removeStep = (idx: number) => {
    onChange(steps.filter((_, i) => i !== idx).map((s, i) => ({ ...s, order: i + 1 })));
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-bold text-slate-800 dark:text-slate-100">{title}</div>
        {!disabled && (
          <button
            type="button"
            onClick={addStep}
            className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700 cursor-pointer"
          >
            + افزودن مرحله تایید
          </button>
        )}
      </div>

      {steps.length === 0 ? (
        <div className="text-xs text-slate-500">مرحله‌ای تعریف نشده است (تایید مستقیم توسط انباردار).</div>
      ) : (
        <div className="space-y-2">
          {steps.map((step, idx) => (
            <div
              key={idx}
              className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center p-2 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
            >
              <div className="md:col-span-1 text-[11px] font-mono-tabular font-bold text-slate-500 text-center">
                #{formatDigits(idx + 1, prefs.digits)}
              </div>
              <div className="md:col-span-4">
                <input
                  type="text"
                  disabled={disabled}
                  value={step.stage_title}
                  onChange={(e) => updateStep(idx, { stage_title: e.target.value })}
                  placeholder="عنوان مرحله تایید"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
              </div>
              <div className="md:col-span-4">
                <select
                  disabled={disabled}
                  value={step.approver_mode}
                  onChange={(e) =>
                    updateStep(idx, {
                      approver_mode: e.target.value as ApprovalChainStep['approver_mode'],
                    })
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  {(Object.keys(APPROVER_MODE_LABELS) as ApprovalChainStep['approver_mode'][]).map((k) => (
                    <option key={k} value={k}>
                      {APPROVER_MODE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                {step.approver_mode === 'person' ? (
                  <select
                    disabled={disabled}
                    value={step.approver_id ?? ''}
                    onChange={(e) =>
                      updateStep(idx, { approver_id: e.target.value ? Number(e.target.value) : null })
                    }
                    className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="">انتخاب شخص...</option>
                    {personnel.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} ({p.personnel_code})
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-[11px] text-slate-400">تشخیص خودکار</span>
                )}
              </div>
              <div className="md:col-span-1 flex justify-end">
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => removeStep(idx)}
                    className="px-2 py-1 rounded bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300 text-[11px] cursor-pointer"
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
  );
}

export function StorekeeperBody({
  initialParts,
  partCategories,
  assets,
  initialPartRequisitions,
  initialPurchaseRequests,
  initialDocuments,
  initialAudits,
  initialSettings,
  personnel,
  initialTab,
  currentUser = null,
  prefs = DEFAULT_PREFS,
  onRegisterSave,
  onRegisterCancel,
  onOpenRelatedForm,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: StorekeeperBodyProps) {
  const canCreateStore = canUserDo(currentUser, 'storekeeper', 'create');
  const canEditStore = canUserDo(currentUser, 'storekeeper', 'edit');
  const canApproveStore = canUserDo(currentUser, 'storekeeper', 'approve');
  const canCreatePart = canUserDo(currentUser, 'spare_parts', 'create') || canCreateStore;
  const canEditPart = canUserDo(currentUser, 'spare_parts', 'edit') || canEditStore;
  const canDeletePart =
    canUserDo(currentUser, 'spare_parts', 'delete') || canUserDo(currentUser, 'storekeeper', 'delete');
  const canExportWarehouse =
    canUserDo(currentUser, 'storekeeper', 'export') || canUserDo(currentUser, 'spare_parts', 'export');

  const resolvedInitialTab: StoreTab =
    initialTab === 'purchases' ||
    initialTab === 'warehouse' ||
    initialTab === 'audits' ||
    initialTab === 'settings'
      ? initialTab
      : 'requisitions';

  const [tab, setTab] = useState<StoreTab>(resolvedInitialTab);
  const [parts, setParts] = useState<SparePart[]>(initialParts);
  const [categories, setCategories] = useState<PartCategory[]>(partCategories);
  const [requisitions, setRequisitions] = useState<PartRequisitionItem[]>(initialPartRequisitions);
  const [purchaseRequests, setPurchaseRequests] = useState<PurchaseRequestItem[]>(initialPurchaseRequests);
  const [documents, setDocuments] = useState<WarehouseDocumentItem[]>(initialDocuments);
  const [audits, setAudits] = useState<WarehouseAuditItem[]>(initialAudits);
  const [settings, setSettings] = useState<StorekeeperSettings>(initialSettings);

  // Filters (Permanent 4-field AND filters + status)
  const [reqFilter, setReqFilter] = useState<string>('all');
  const [reqSearch, setReqSearch] = useState<string>('');
  const [reqPartCode, setReqPartCode] = useState<string>('');
  const [reqPartName, setReqPartName] = useState<string>('');
  const [reqOrgUnit, setReqOrgUnit] = useState<string>('');
  const [reqAssetQuery, setReqAssetQuery] = useState<string>('');
  const [deliverQtyMap, setDeliverQtyMap] = useState<Record<number, number>>({});
  const [deliverNotesMap, setDeliverNotesMap] = useState<Record<number, string>>({});
  const [reviewNotesMap, setReviewNotesMap] = useState<Record<number, string>>({});

  // Purchase Requests state
  const [prFilter, setPrFilter] = useState<string>('all');
  const [prSearch, setPrSearch] = useState<string>('');
  const [prPartCode, setPrPartCode] = useState<string>('');
  const [prPartName, setPrPartName] = useState<string>('');
  const [prOrgUnit, setPrOrgUnit] = useState<string>('');
  const [prAssetQuery, setPrAssetQuery] = useState<string>('');
  const [showPrForm, setShowPrForm] = useState<boolean>(false);
  const [prForm, setPrForm] = useState({
    spare_part_id: '' as string | number,
    part_code: '',
    part_name: '',
    category: categories[0]?.name || '',
    unit: 'عدد',
    requested_qty: 1,
    estimated_unit_cost: 0,
    vendor_name: '',
    asset_node_id: '' as string | number,
    part_requisition_id: null as number | null,
    urgency: 'normal',
    justification: '',
  });
  const [prReviewNotesMap, setPrReviewNotesMap] = useState<Record<number, string>>({});
  const [prReceiveQtyMap, setPrReceiveQtyMap] = useState<Record<number, number>>({});
  const [prReceiveLocMap, setPrReceiveLocMap] = useState<Record<number, string>>({});
  const [prReceiveNotesMap, setPrReceiveNotesMap] = useState<Record<number, string>>({});

  // Warehouse Parts & Numbered Documents state
  const [partSearch, setPartSearch] = useState<string>('');
  const [lowStockOnly, setLowStockOnly] = useState<boolean>(false);
  const [docTypeFilter, setDocTypeFilter] = useState<string>('all');
  const [docSearch, setDocSearch] = useState<string>('');
  const [docPartCode, setDocPartCode] = useState<string>('');
  const [docPartName, setDocPartName] = useState<string>('');
  const [docOrgUnit, setDocOrgUnit] = useState<string>('');
  const [docAssetQuery, setDocAssetQuery] = useState<string>('');
  const [expandedDocId, setExpandedDocId] = useState<number | null>(null);

  const [partModalOpen, setPartModalOpen] = useState<boolean>(false);
  const [partDraft, setPartDraft] = useState({
    id: 0,
    part_code: '',
    name: '',
    category: categories[0]?.name || '',
    unit: 'عدد',
    quantity: 0,
    min_stock: 1,
    location: '',
    unit_cost: 0,
    asset_node_id: '' as string | number,
    notes: '',
  });
  const [newCategoryName, setNewCategoryName] = useState('');

  // Warehouse Document creator
  const [docDraft, setDocDraft] = useState({
    doc_type: 'receipt' as 'receipt' | 'issue' | 'adjust',
    doc_number: '',
    doc_date: getCurrentTehranDateTimeLocal(),
    title: '',
    notes: '',
    lines: [{ spare_part_id: initialParts[0]?.id ?? 0, qty_delta: 1, unit_cost: 0, notes: '' }],
  });

  // Warehouse Audit (Stocktake) state
  const [auditTitle, setAuditTitle] = useState<string>('');
  const [auditDate, setAuditDate] = useState<string>(getCurrentTehranDateTimeLocal());
  const [auditApplyAdjustments, setAuditApplyAdjustments] = useState<boolean>(true);
  const [auditNotes, setAuditNotes] = useState<string>('');
  const [auditSearch, setAuditSearch] = useState<string>('');
  const [countedQtyMap, setCountedQtyMap] = useState<Record<number, number>>(() => {
    const m: Record<number, number> = {};
    for (const p of initialParts) m[p.id] = p.quantity;
    return m;
  });
  const [auditReasonMap, setAuditReasonMap] = useState<Record<number, string>>({});
  const [expandedAuditId, setExpandedAuditId] = useState<number | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const reloadAll = useCallback(async () => {
    try {
      const [partsRes, reqRes, prRes, docsRes, auditsRes, settingsRes] = await Promise.all([
        api.listInventory(false, '', true),
        api.listPartRequisitions({
          for_storekeeper: true,
          part_code: reqPartCode.trim() || undefined,
          part_name: reqPartName.trim() || undefined,
          org_unit: reqOrgUnit.trim() || undefined,
          asset_query: reqAssetQuery.trim() || undefined,
        }),
        api.listPurchaseRequests({
          for_storekeeper: true,
          part_code: prPartCode.trim() || undefined,
          part_name: prPartName.trim() || undefined,
          org_unit: prOrgUnit.trim() || undefined,
          asset_query: prAssetQuery.trim() || undefined,
        }),
        api.listWarehouseDocuments({
          part_code: docPartCode.trim() || undefined,
          part_name: docPartName.trim() || undefined,
          org_unit: docOrgUnit.trim() || undefined,
          asset_query: docAssetQuery.trim() || undefined,
        }),
        api.listWarehouseAudits(),
        api.getStorekeeperSettings(),
      ]);
      setParts(partsRes.items);
      setRequisitions(reqRes.items);
      setPurchaseRequests(prRes.items);
      setDocuments(docsRes.items);
      setAudits(auditsRes.items);
      setSettings(settingsRes.settings);
      setCountedQtyMap((prev) => {
        const next = { ...prev };
        for (const p of partsRes.items) {
          if (next[p.id] === undefined) next[p.id] = p.quantity;
        }
        return next;
      });
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بروزرسانی اطلاعات انبار');
    }
  }, [
    onNotifyError,
    reqPartCode,
    reqPartName,
    reqOrgUnit,
    reqAssetQuery,
    prPartCode,
    prPartName,
    prOrgUnit,
    prAssetQuery,
    docPartCode,
    docPartName,
    docOrgUnit,
    docAssetQuery,
  ]);

  const handleSaveSettings = useCallback(async () => {
    if (!canEditStore) {
      onNotifyError('دسترسی ویرایش تنظیمات انباردار را ندارید.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.saveStorekeeperSettings(settings);
      setSettings(res.settings);
      onNotifySaved('تنظیمات انباردار و زنجیره تایید با موفقیت ذخیره شد.');
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره تنظیمات انباردار');
    } finally {
      setBusy(false);
    }
  }, [canEditStore, settings, onNotifySaved, onNotifyError, onDataMutated]);

  useEffect(() => {
    onRegisterSave(async () => {
      if (tab === 'settings') {
        await handleSaveSettings();
      } else {
        onNotifySaved('عملیات هر بخش به صورت مستقیم و با شماره سند ثبت می‌شود.');
      }
    });
    onRegisterCancel(() => {
      setPartModalOpen(false);
      setShowPrForm(false);
    });
  }, [tab, handleSaveSettings, onRegisterSave, onRegisterCancel, onNotifySaved]);

  const filteredRequisitions = useMemo(() => {
    const q = reqSearch.trim().toLowerCase();
    const fCode = reqPartCode.trim().toLowerCase();
    const fName = reqPartName.trim().toLowerCase();
    const fUnit = reqOrgUnit.trim().toLowerCase();
    const fAsset = reqAssetQuery.trim().toLowerCase();
    return requisitions.filter((r) => {
      if (reqFilter !== 'all' && r.status !== reqFilter) return false;
      if (fCode && !(r.part_code || '').toLowerCase().includes(fCode)) return false;
      if (fName && !(r.part_name || '').toLowerCase().includes(fName)) return false;
      if (fUnit && !(r.org_unit_name || '').toLowerCase().includes(fUnit)) return false;
      if (
        fAsset &&
        !`${r.asset_name || ''} ${r.asset_code || ''} ${r.asset_path || ''}`.toLowerCase().includes(fAsset)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        r.req_number.toLowerCase().includes(q) ||
        (r.part_name || '').toLowerCase().includes(q) ||
        (r.part_code || '').toLowerCase().includes(q) ||
        (r.asset_name || '').toLowerCase().includes(q) ||
        (r.org_unit_name || '').toLowerCase().includes(q) ||
        (r.wo_number || '').toLowerCase().includes(q) ||
        (r.requester_name || '').toLowerCase().includes(q)
      );
    });
  }, [requisitions, reqFilter, reqSearch, reqPartCode, reqPartName, reqOrgUnit, reqAssetQuery]);

  const filteredPurchaseRequests = useMemo(() => {
    const q = prSearch.trim().toLowerCase();
    const fCode = prPartCode.trim().toLowerCase();
    const fName = prPartName.trim().toLowerCase();
    const fUnit = prOrgUnit.trim().toLowerCase();
    const fAsset = prAssetQuery.trim().toLowerCase();
    return purchaseRequests.filter((pr) => {
      if (prFilter !== 'all' && pr.status !== prFilter) return false;
      if (fCode && !(pr.part_code || '').toLowerCase().includes(fCode)) return false;
      if (fName && !(pr.part_name || '').toLowerCase().includes(fName)) return false;
      if (fUnit && !(pr.org_unit_name || '').toLowerCase().includes(fUnit)) return false;
      if (
        fAsset &&
        !`${pr.asset_name || ''} ${pr.asset_code || ''} ${pr.asset_path || ''}`.toLowerCase().includes(fAsset)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        pr.pr_number.toLowerCase().includes(q) ||
        pr.part_name.toLowerCase().includes(q) ||
        pr.part_code.toLowerCase().includes(q) ||
        (pr.org_unit_name || '').toLowerCase().includes(q) ||
        (pr.asset_name || '').toLowerCase().includes(q) ||
        (pr.vendor_name || '').toLowerCase().includes(q) ||
        (pr.requester_name || '').toLowerCase().includes(q)
      );
    });
  }, [purchaseRequests, prFilter, prSearch, prPartCode, prPartName, prOrgUnit, prAssetQuery]);

  const filteredParts = useMemo(() => {
    const q = partSearch.trim().toLowerCase();
    return parts.filter((p) => {
      if (lowStockOnly && !p.is_low_stock) return false;
      if (!q) return true;
      return (
        p.part_code.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.location || '').toLowerCase().includes(q)
      );
    });
  }, [parts, partSearch, lowStockOnly]);

  const filteredDocuments = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    const fCode = docPartCode.trim().toLowerCase();
    const fName = docPartName.trim().toLowerCase();
    const fUnit = docOrgUnit.trim().toLowerCase();
    const fAsset = docAssetQuery.trim().toLowerCase();
    return documents.filter((d) => {
      if (docTypeFilter !== 'all' && d.doc_type !== docTypeFilter) return false;
      if (fUnit && !(d.org_unit_name || '').toLowerCase().includes(fUnit)) return false;
      if (fCode || fName || fAsset) {
        const hasMatchingLine = (d.items || []).some((ln) => {
          if (fCode && !(ln.part_code || '').toLowerCase().includes(fCode)) return false;
          if (fName && !(ln.part_name || '').toLowerCase().includes(fName)) return false;
          if (
            fAsset &&
            !`${ln.asset_name || ''} ${ln.asset_code || ''} ${ln.asset_path || ''}`
              .toLowerCase()
              .includes(fAsset)
          ) {
            return false;
          }
          return true;
        });
        if (!hasMatchingLine) return false;
      }
      if (!q) return true;
      return (
        d.doc_number.toLowerCase().includes(q) ||
        (d.title || '').toLowerCase().includes(q) ||
        (d.notes || '').toLowerCase().includes(q) ||
        (d.created_by_name || '').toLowerCase().includes(q) ||
        (d.org_unit_name || '').toLowerCase().includes(q)
      );
    });
  }, [documents, docTypeFilter, docSearch, docPartCode, docPartName, docOrgUnit, docAssetQuery]);

  const filteredAuditParts = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return parts;
    return parts.filter(
      (p) =>
        p.part_code.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.location || '').toLowerCase().includes(q),
    );
  }, [parts, auditSearch]);

  const pendingReqCount = requisitions.filter((r) => r.status === 'ready_for_store').length;
  const pendingApprovalReqCount = requisitions.filter(
    (r) => r.can_approve_current_stage && (r.status === 'pending' || r.status === 'in_approval'),
  ).length;
  const readyReceivePrCount = purchaseRequests.filter((p) => p.status === 'ready_for_receive').length;

  const handleReviewRequisition = async (reqItem: PartRequisitionItem, decision: 'approve' | 'reject') => {
    setBusy(true);
    try {
      await api.reviewPartRequisition(reqItem.id, decision, reviewNotesMap[reqItem.id] || '');
      onNotifySaved(
        decision === 'approve'
          ? `مرحله تایید درخواست ${reqItem.req_number} ثبت شد.`
          : `درخواست ${reqItem.req_number} رد شد.`,
      );
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بررسی درخواست قطعه');
    } finally {
      setBusy(false);
    }
  };

  const handleDeliverRequisition = async (reqItem: PartRequisitionItem) => {
    setBusy(true);
    try {
      const qty = deliverQtyMap[reqItem.id] ?? reqItem.requested_qty;
      const notes = deliverNotesMap[reqItem.id] ?? '';
      const res = await api.deliverPartRequisition(reqItem.id, { delivered_qty: qty, notes });
      onNotifySaved(
        `قطعه درخواست ${reqItem.req_number} تحویل شد و حواله خروج ${res.item.warehouse_doc_number || ''} صادر گردید.`,
      );
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در تحویل قطعه و صدور حواله');
    } finally {
      setBusy(false);
    }
  };

  const openPurchaseFromShortage = (reqItem: PartRequisitionItem) => {
    const matchedPart = parts.find((p) => p.id === reqItem.spare_part_id);
    const shortage = Math.max(1, Number(reqItem.requested_qty) - Number(reqItem.current_stock ?? 0));
    setPrForm({
      spare_part_id: reqItem.spare_part_id,
      part_code: reqItem.part_code || matchedPart?.part_code || '',
      part_name: reqItem.part_name || matchedPart?.name || '',
      category: matchedPart?.category || categories[0]?.name || '',
      unit: reqItem.part_unit || matchedPart?.unit || 'عدد',
      requested_qty: shortage,
      estimated_unit_cost: matchedPart?.unit_cost || 0,
      vendor_name: '',
      asset_node_id: reqItem.asset_node_id || '',
      part_requisition_id: reqItem.id,
      urgency: reqItem.priority === 'critical' ? 'urgent' : 'high',
      justification: `کسری موجودی برای حواله ${reqItem.req_number}${reqItem.wo_number ? ` / دستور کار ${reqItem.wo_number}` : ''}`,
    });
    setShowPrForm(true);
    setTab('purchases');
  };

  const handleCreatePr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prForm.part_name.trim()) {
      onNotifyError('نام قطعه برای ثبت درخواست خرید الزامی است.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.createPurchaseRequest({
        spare_part_id: prForm.spare_part_id ? Number(prForm.spare_part_id) : null,
        part_code: prForm.part_code.trim(),
        part_name: prForm.part_name.trim(),
        category: prForm.category.trim(),
        unit: prForm.unit.trim() || 'عدد',
        requested_qty: Number(prForm.requested_qty) || 1,
        estimated_unit_cost: Number(prForm.estimated_unit_cost) || 0,
        vendor_name: prForm.vendor_name.trim(),
        asset_node_id: prForm.asset_node_id ? Number(prForm.asset_node_id) : null,
        part_requisition_id: prForm.part_requisition_id,
        urgency: prForm.urgency,
        justification: prForm.justification.trim(),
      });
      onNotifySaved(`درخواست خرید ${res.item.pr_number} با موفقیت ثبت شد.`);
      setShowPrForm(false);
      setPrForm({
        spare_part_id: '',
        part_code: '',
        part_name: '',
        category: categories[0]?.name || '',
        unit: 'عدد',
        requested_qty: 1,
        estimated_unit_cost: 0,
        vendor_name: '',
        asset_node_id: '',
        part_requisition_id: null,
        urgency: 'normal',
        justification: '',
      });
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت درخواست خرید');
    } finally {
      setBusy(false);
    }
  };

  const handleReviewPr = async (pr: PurchaseRequestItem, decision: 'approve' | 'reject') => {
    setBusy(true);
    try {
      await api.reviewPurchaseRequest(pr.id, decision, prReviewNotesMap[pr.id] || '');
      onNotifySaved(
        decision === 'approve' ? `مرحله تایید ${pr.pr_number} انجام شد.` : `درخواست ${pr.pr_number} رد شد.`,
      );
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بررسی درخواست خرید');
    } finally {
      setBusy(false);
    }
  };

  const handleReceivePr = async (pr: PurchaseRequestItem) => {
    setBusy(true);
    try {
      const qty = prReceiveQtyMap[pr.id] ?? pr.requested_qty;
      const res = await api.receivePurchaseRequest(pr.id, {
        received_qty: qty,
        location: prReceiveLocMap[pr.id] || '',
        notes: prReceiveNotesMap[pr.id] || '',
        asset_node_id: pr.asset_node_id,
        category: pr.category,
        unit_cost: pr.estimated_unit_cost,
      });
      onNotifySaved(
        `درخواست خرید ${pr.pr_number} به موجودی انبار اضافه شد (رسید ${res.item.warehouse_doc_number || ''}).`,
      );
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت دریافت کالا به انبار');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partDraft.part_code.trim() || !partDraft.name.trim()) {
      onNotifyError('کد و نام قطعه الزامی است.');
      return;
    }
    setBusy(true);
    try {
      await api.saveSparePart({
        id: partDraft.id || undefined,
        part_code: partDraft.part_code.trim(),
        name: partDraft.name.trim(),
        category: partDraft.category.trim(),
        unit: partDraft.unit.trim() || 'عدد',
        quantity: Number(partDraft.quantity) || 0,
        min_stock: Number(partDraft.min_stock) || 0,
        location: partDraft.location.trim(),
        unit_cost: Number(partDraft.unit_cost) || 0,
        asset_node_id: partDraft.asset_node_id ? Number(partDraft.asset_node_id) : null,
        notes: partDraft.notes.trim(),
      });
      onNotifySaved('اطلاعات قطعه با موفقیت ذخیره شد.');
      setPartModalOpen(false);
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره قطعه');
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePart = async (part: SparePart) => {
    setBusy(true);
    try {
      await api.deleteSparePart(part.id);
      onNotifySaved(`قطعه «${part.name}» از انبار حذف شد.`);
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در حذف قطعه');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWarehouseDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    const validLines = docDraft.lines.filter((l) => l.spare_part_id > 0 && Number(l.qty_delta) !== 0);
    if (validLines.length === 0) {
      onNotifyError('حداقل یک ردیف قطعه با مقدار تغییر غیرصفر انتخاب کنید.');
      return;
    }
    if (settings.require_doc_notes && !docDraft.notes.trim()) {
      onNotifyError('طبق تنظیمات انبار، درج شرح / علت در سند الزامی است.');
      return;
    }
    setBusy(true);
    try {
      const normalizedLines = validLines.map((l) => {
        const raw = Number(l.qty_delta);
        const signed =
          docDraft.doc_type === 'receipt'
            ? Math.abs(raw)
            : docDraft.doc_type === 'issue'
              ? -Math.abs(raw)
              : raw;
        return {
          spare_part_id: Number(l.spare_part_id),
          qty_delta: signed,
          unit_cost: Number(l.unit_cost) || 0,
          notes: l.notes || '',
        };
      });
      const res = await api.createWarehouseDocument({
        doc_type: docDraft.doc_type,
        doc_number: docDraft.doc_number.trim() || undefined,
        doc_date: docDraft.doc_date,
        title: docDraft.title.trim() || DOC_TYPE_LABELS[docDraft.doc_type],
        notes: docDraft.notes.trim(),
        items: normalizedLines,
      });
      onNotifySaved(`سند انبار با شماره ${res.item.doc_number} صادر و در کاردکس ثبت شد.`);
      setDocDraft({
        doc_type: 'receipt',
        doc_number: '',
        doc_date: getCurrentTehranDateTimeLocal(),
        title: '',
        notes: '',
        lines: [{ spare_part_id: parts[0]?.id ?? 0, qty_delta: 1, unit_cost: 0, notes: '' }],
      });
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در صدور سند انبار');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    const auditItems = parts.map((p) => ({
      spare_part_id: p.id,
      counted_qty: countedQtyMap[p.id] ?? p.quantity,
      reason: auditReasonMap[p.id] || '',
    }));
    if (auditItems.length === 0) {
      onNotifyError('هیچ قطعه‌ای برای انبارگردانی موجود نیست.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.createWarehouseAudit({
        title: auditTitle.trim() || `بررسی مجدد و انبارگردانی انبار`,
        audited_at: auditDate,
        apply_adjustments: auditApplyAdjustments,
        notes: auditNotes.trim(),
        items: auditItems,
      });
      onNotifySaved(
        `انبارگردانی ${res.item.audit_number} ثبت شد${res.item.doc_number ? ` (سند تعدیل ${res.item.doc_number})` : ''}.`,
      );
      setAuditTitle('');
      setAuditNotes('');
      await reloadAll();
      onDataMutated();
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت انبارگردانی');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top KPI + Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              {
                key: 'requisitions',
                label: 'حواله‌ها و درخواست قطعات',
                badge: pendingReqCount + pendingApprovalReqCount,
              },
              {
                key: 'purchases',
                label: 'درخواست خرید به انبار',
                badge: readyReceivePrCount,
              },
              { key: 'warehouse', label: 'مدیریت کامل انبار و اسناد', badge: 0 },
              { key: 'audits', label: 'بررسی مجدد و انبارگردانی', badge: 0 },
              { key: 'settings', label: 'تنظیمات انباردار', badge: 0 },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
                tab === item.key
                  ? 'bg-blue-700 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <span>{item.label}</span>
              {item.badge > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 font-mono-tabular text-[10px] font-bold">
                  {formatDigits(item.badge, prefs.digits)}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void reloadAll()}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            بروزرسانی
          </button>
          {canExportWarehouse && (
            <SectionDataTools
              sectionKey="inventory"
              moduleKey="storekeeper"
              currentUser={currentUser}
              onImported={() => void reloadAll()}
              onNotifySaved={onNotifySaved}
              onNotifyError={onNotifyError}
            />
          )}
        </div>
      </div>

      {/* TAB 1: Part Requisitions & Delivery */}
      {tab === 'requisitions' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                فیلترهای ترکیبی درخواست قطعات (با ترکیب چند شرط هم‌زمان به قطعه دقیق برسید)
              </span>
              {(reqPartCode || reqPartName || reqOrgUnit || reqAssetQuery || reqSearch || reqFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setReqPartCode('');
                    setReqPartName('');
                    setReqOrgUnit('');
                    setReqAssetQuery('');
                    setReqSearch('');
                    setReqFilter('all');
                  }}
                  className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  پاک کردن فیلترها
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 text-xs">
              <input
                type="text"
                value={reqPartCode}
                onChange={(e) => setReqPartCode(e.target.value)}
                placeholder="کد قطعه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
              <input
                type="text"
                value={reqPartName}
                onChange={(e) => setReqPartName(e.target.value)}
                placeholder="نام قطعه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="text"
                value={reqOrgUnit}
                onChange={(e) => setReqOrgUnit(e.target.value)}
                placeholder="نام قسمت / واحد..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="text"
                value={reqAssetQuery}
                onChange={(e) => setReqAssetQuery(e.target.value)}
                placeholder="دستگاه مربوطه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="text"
                value={reqSearch}
                onChange={(e) => setReqSearch(e.target.value)}
                placeholder="شماره حواله، دستور کار یا درخواست‌کننده..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={reqFilter}
                onChange={(e) => setReqFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="all">همه وضعیت‌ها</option>
                <option value="pending">در انتظار بررسی</option>
                <option value="in_approval">در جریان تایید</option>
                <option value="ready_for_store">آماده تحویل انباردار</option>
                <option value="delivered">تحویل شده</option>
                <option value="rejected">رد شده</option>
              </select>
            </div>
          </div>

          {filteredRequisitions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
              درخواست قطعه‌ای با فیلتر فعلی ثبت نشده است.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredRequisitions.map((req) => {
                const shortage = (req.current_stock ?? 0) < req.requested_qty;
                return (
                  <div
                    key={req.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular text-xs font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100">
                            {req.req_number}
                          </span>
                          <span className="text-xs font-bold text-slate-900 dark:text-white">
                            {req.part_name} ({req.part_code})
                          </span>
                          <span
                            className={`text-[11px] px-2 py-0.5 rounded font-medium ${
                              req.status === 'delivered'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : req.status === 'rejected'
                                  ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                                  : req.status === 'ready_for_store'
                                    ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                            }`}
                          >
                            {REQ_STATUS_LABELS[req.status] || req.status}
                          </span>
                          {req.warehouse_doc_number && (
                            <span className="font-mono-tabular text-[11px] px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 dark:bg-emerald-950/40 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300">
                              سند خروج: {req.warehouse_doc_number}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                          <span>تجهیز: {req.asset_name} ({req.asset_code})</span>
                          {req.org_unit_name && <span>قسمت: {req.org_unit_name}</span>}
                          {req.wo_number && <span>دستور کار: {req.wo_number}</span>}
                          <span>درخواست‌کننده: {req.requester_name}</span>
                          <span>تاریخ: {formatDateTime(req.created_at, prefs)}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <div className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 font-mono-tabular">
                          درخواستی: <strong>{formatDigits(req.requested_qty, prefs.digits)}</strong> {req.part_unit || 'عدد'}
                        </div>
                        <div
                          className={`px-2.5 py-1 rounded-lg font-mono-tabular ${
                            shortage
                              ? 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300 border border-red-200 dark:border-red-800'
                              : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                          }`}
                        >
                          موجودی انبار: <strong>{formatDigits(req.current_stock ?? 0, prefs.digits)}</strong>
                        </div>
                        {req.work_order_id && onOpenRelatedForm && (
                          <button
                            type="button"
                            onClick={() => onOpenRelatedForm('work_orders', { work_order_id: req.work_order_id! })}
                            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            مشاهده دستور کار
                          </button>
                        )}
                        {shortage && canCreateStore && req.status !== 'delivered' && req.status !== 'rejected' && (
                          <button
                            type="button"
                            onClick={() => openPurchaseFromShortage(req)}
                            className="px-2.5 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-medium hover:bg-amber-700 cursor-pointer"
                          >
                            ثبت درخواست خرید به انبار (کسری موجودی)
                          </button>
                        )}
                      </div>
                    </div>

                    {req.notes && (
                      <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 rounded-lg px-2.5 py-1.5">
                        توضیحات: {req.notes}
                      </div>
                    )}

                    {/* Multi-stage Approval Timeline */}
                    {req.approval_steps.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {req.approval_steps.map((st, idx) => (
                          <div
                            key={idx}
                            className={`rounded-lg border p-2 text-[11px] ${
                              st.status === 'approved'
                                ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30'
                                : st.status === 'rejected'
                                  ? 'border-red-200 bg-red-50/70 dark:border-red-900 dark:bg-red-950/30'
                                  : idx === req.current_stage_index &&
                                      (req.status === 'pending' || req.status === 'in_approval')
                                    ? 'border-blue-300 bg-blue-50/70 dark:border-blue-800 dark:bg-blue-950/30'
                                    : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40'
                            }`}
                          >
                            <div className="font-bold text-slate-800 dark:text-slate-100 flex justify-between">
                              <span>
                                {formatDigits(st.order, prefs.digits)}. {st.stage_title}
                              </span>
                              <span>
                                {st.status === 'approved'
                                  ? 'تایید شد'
                                  : st.status === 'rejected'
                                    ? 'رد شد'
                                    : 'در انتظار'}
                              </span>
                            </div>
                            <div className="text-slate-500 mt-0.5">
                              {st.actor_name
                                ? `اقدام‌کننده: ${st.actor_name}`
                                : `مسئولین مجاز: ${st.candidate_names.join('، ') || 'مدیر ذی‌صلاح'}`}
                            </div>
                            {st.notes && <div className="text-slate-600 dark:text-slate-300 mt-0.5">{st.notes}</div>}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Stage Approval Controls */}
                    {req.can_approve_current_stage && (canApproveStore || canEditStore) && (
                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <input
                          type="text"
                          value={reviewNotesMap[req.id] ?? ''}
                          onChange={(e) => setReviewNotesMap((m) => ({ ...m, [req.id]: e.target.value }))}
                          placeholder="یادداشت تایید یا رد مرحله..."
                          className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleReviewRequisition(req, 'approve')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                        >
                          تایید این مرحله
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleReviewRequisition(req, 'reject')}
                          className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 cursor-pointer disabled:opacity-50"
                        >
                          رد درخواست
                        </button>
                      </div>
                    )}

                    {/* Storekeeper Delivery Control */}
                    {req.can_deliver_storekeeper && (canEditStore || canApproveStore) && (
                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 bg-blue-50/40 dark:bg-blue-950/20 p-2.5 rounded-lg">
                        <div className="flex items-center gap-1.5 text-xs">
                          <span>تعداد تحویلی:</span>
                          <input
                            type="number"
                            min={0.01}
                            step="any"
                            value={deliverQtyMap[req.id] ?? req.requested_qty}
                            onChange={(e) =>
                              setDeliverQtyMap((m) => ({ ...m, [req.id]: Number(e.target.value) }))
                            }
                            className="w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono-tabular text-center"
                          />
                        </div>
                        <input
                          type="text"
                          value={deliverNotesMap[req.id] ?? ''}
                          onChange={(e) => setDeliverNotesMap((m) => ({ ...m, [req.id]: e.target.value }))}
                          placeholder="توضیحات تحویل / نام تحویل‌گیرنده..."
                          className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeliverRequisition(req)}
                          className="px-3.5 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800 cursor-pointer disabled:opacity-50"
                        >
                          تحویل قطعه و صدور حواله خروج (WH-OUT)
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

      {/* TAB 2: Purchase Requests to Store */}
      {tab === 'purchases' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                فیلترهای ترکیبی درخواست خرید (کد قطعه، نام قطعه، قسمت و دستگاه مربوطه)
              </span>
              <div className="flex items-center gap-3">
                {(prPartCode || prPartName || prOrgUnit || prAssetQuery || prSearch || prFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setPrPartCode('');
                      setPrPartName('');
                      setPrOrgUnit('');
                      setPrAssetQuery('');
                      setPrSearch('');
                      setPrFilter('all');
                    }}
                    className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    پاک کردن فیلترها
                  </button>
                )}
                {canCreateStore && (
                  <button
                    type="button"
                    onClick={() => setShowPrForm((v) => !v)}
                    className="px-3 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-medium hover:bg-blue-800 cursor-pointer"
                  >
                    {showPrForm ? 'بستن فرم درخواست خرید' : '+ فرم درخواست خرید به انبار'}
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 text-xs">
              <input
                type="text"
                value={prPartCode}
                onChange={(e) => setPrPartCode(e.target.value)}
                placeholder="کد قطعه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
              />
              <input
                type="text"
                value={prPartName}
                onChange={(e) => setPrPartName(e.target.value)}
                placeholder="نام قطعه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="text"
                value={prOrgUnit}
                onChange={(e) => setPrOrgUnit(e.target.value)}
                placeholder="نام قسمت / واحد..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="text"
                value={prAssetQuery}
                onChange={(e) => setPrAssetQuery(e.target.value)}
                placeholder="دستگاه مربوطه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="text"
                value={prSearch}
                onChange={(e) => setPrSearch(e.target.value)}
                placeholder="شماره خرید یا تامین‌کننده..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={prFilter}
                onChange={(e) => setPrFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="all">همه وضعیت‌ها</option>
                <option value="pending">در انتظار بررسی</option>
                <option value="in_approval">در جریان تایید</option>
                <option value="ready_for_receive">آماده دریافت در انبار</option>
                <option value="received">دریافت شده</option>
                <option value="rejected">رد شده</option>
              </select>
            </div>
          </div>

          {showPrForm && canCreateStore && (
            <form
              onSubmit={handleCreatePr}
              className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 p-3.5 space-y-3"
            >
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                ثبت فرم درخواست خرید به انبار (با جریان تایید چندمرحله‌ای)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">
                    انتخاب از قطعات موجود (اختیاری)
                  </label>
                  <select
                    value={prForm.spare_part_id}
                    onChange={(e) => {
                      const pid = Number(e.target.value);
                      const p = parts.find((x) => x.id === pid);
                      setPrForm((f) => ({
                        ...f,
                        spare_part_id: e.target.value,
                        part_code: p ? p.part_code : f.part_code,
                        part_name: p ? p.name : f.part_name,
                        category: p ? p.category : f.category,
                        unit: p ? p.unit : f.unit,
                        estimated_unit_cost: p ? p.unit_cost : f.estimated_unit_cost,
                      }));
                    }}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="">قطعه جدید / وارد کردن دستی...</option>
                    {parts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.part_code} - {p.name} (موجودی: {p.quantity})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">نام قطعه *</label>
                  <input
                    type="text"
                    required
                    value={prForm.part_name}
                    onChange={(e) => setPrForm((f) => ({ ...f, part_name: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">کد قطعه</label>
                  <input
                    type="text"
                    value={prForm.part_code}
                    onChange={(e) => setPrForm((f) => ({ ...f, part_code: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">تعداد درخواستی *</label>
                  <input
                    type="number"
                    min={0.01}
                    step="any"
                    required
                    value={prForm.requested_qty}
                    onChange={(e) => setPrForm((f) => ({ ...f, requested_qty: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">واحد و دسته‌بندی</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={prForm.unit}
                      onChange={(e) => setPrForm((f) => ({ ...f, unit: e.target.value }))}
                      placeholder="واحد"
                      className="w-24 px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <input
                      type="text"
                      value={prForm.category}
                      onChange={(e) => setPrForm((f) => ({ ...f, category: e.target.value }))}
                      placeholder="دسته‌بندی"
                      className="flex-1 px-2 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">
                    تجهیز مرتبط (اختیاری)
                  </label>
                  <select
                    value={prForm.asset_node_id}
                    onChange={(e) => setPrForm((f) => ({ ...f, asset_node_id: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="">بدون تجهیز خاص / عمومی</option>
                    {assets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} - {a.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">برآورد قیمت واحد</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={prForm.estimated_unit_cost}
                    onChange={(e) => setPrForm((f) => ({ ...f, estimated_unit_cost: Number(e.target.value) }))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">فروشنده / تامین‌کننده پیشنهادی</label>
                  <input
                    type="text"
                    value={prForm.vendor_name}
                    onChange={(e) => setPrForm((f) => ({ ...f, vendor_name: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">فوریت</label>
                  <select
                    value={prForm.urgency}
                    onChange={(e) => setPrForm((f) => ({ ...f, urgency: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="normal">عادی</option>
                    <option value="high">فوری</option>
                    <option value="urgent">اضطراری (توقف خط)</option>
                  </select>
                </div>
                <div className="md:col-span-3">
                  <label className="block text-[11px] text-slate-600 dark:text-slate-300 mb-1">توضیح و توجیه خرید</label>
                  <input
                    type="text"
                    value={prForm.justification}
                    onChange={(e) => setPrForm((f) => ({ ...f, justification: e.target.value }))}
                    placeholder="دلیل نیاز به خرید، شماره حواله کسری یا مشخصات فنی..."
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              </div>
              <SectionActionFooter
                submitType="submit"
                submitLabel="ثبت درخواست خرید"
                cancelLabel="لغو تغییرات"
                isSaving={busy}
                onCancel={() => setShowPrForm(false)}
                hint="پس از ثبت، درخواست وارد مراحل تایید می‌شود."
              />
            </form>
          )}

          {filteredPurchaseRequests.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
              درخواست خریدی ثبت نشده است.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPurchaseRequests.map((pr) => (
                <div
                  key={pr.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular text-xs font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                          {pr.pr_number}
                        </span>
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          {pr.part_name} {pr.part_code ? `(${pr.part_code})` : ''}
                        </span>
                        <span
                          className={`text-[11px] px-2 py-0.5 rounded font-medium ${
                            pr.status === 'received'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : pr.status === 'rejected'
                                ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                                : pr.status === 'ready_for_receive'
                                  ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          }`}
                        >
                          {PR_STATUS_LABELS[pr.status] || pr.status}
                        </span>
                        {pr.warehouse_doc_number && (
                          <span className="font-mono-tabular text-[11px] px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300">
                            رسید ورود: {pr.warehouse_doc_number}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                        <span>تعداد: {formatDigits(pr.requested_qty, prefs.digits)} {pr.unit}</span>
                        {pr.asset_name && <span>دستگاه: {pr.asset_name}{pr.asset_code ? ` (${pr.asset_code})` : ''}</span>}
                        {pr.org_unit_name && <span>قسمت: {pr.org_unit_name}</span>}
                        {pr.vendor_name && <span>فروشنده: {pr.vendor_name}</span>}
                        <span>درخواست‌کننده: {pr.requester_name}</span>
                        <span>تاریخ: {formatDateTime(pr.created_at, prefs)}</span>
                      </div>
                    </div>
                  </div>

                  {pr.justification && (
                    <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 rounded-lg px-2.5 py-1.5">
                      توجیه خرید: {pr.justification}
                    </div>
                  )}

                  {pr.approval_steps.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {pr.approval_steps.map((st, idx) => (
                        <div
                          key={idx}
                          className={`rounded-lg border p-2 text-[11px] ${
                            st.status === 'approved'
                              ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30'
                              : st.status === 'rejected'
                                ? 'border-red-200 bg-red-50/70 dark:border-red-900 dark:bg-red-950/30'
                                : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40'
                          }`}
                        >
                          <div className="font-bold flex justify-between">
                            <span>
                              {formatDigits(st.order, prefs.digits)}. {st.stage_title}
                            </span>
                            <span>
                              {st.status === 'approved'
                                ? 'تایید شد'
                                : st.status === 'rejected'
                                  ? 'رد شد'
                                  : 'در انتظار'}
                            </span>
                          </div>
                          <div className="text-slate-500 mt-0.5">
                            {st.actor_name
                              ? `اقدام‌کننده: ${st.actor_name}`
                              : `مسئولین: ${st.candidate_names.join('، ') || 'مدیر ذی‌صلاح'}`}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {pr.can_approve_current_stage && (canApproveStore || canEditStore) && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <input
                        type="text"
                        value={prReviewNotesMap[pr.id] ?? ''}
                        onChange={(e) => setPrReviewNotesMap((m) => ({ ...m, [pr.id]: e.target.value }))}
                        placeholder="یادداشت بررسی درخواست خرید..."
                        className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleReviewPr(pr, 'approve')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 cursor-pointer"
                      >
                        تایید مرحله
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleReviewPr(pr, 'reject')}
                        className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 cursor-pointer"
                      >
                        رد درخواست
                      </button>
                    </div>
                  )}

                  {pr.can_receive_storekeeper && (canEditStore || canApproveStore) && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 bg-emerald-50/40 dark:bg-emerald-950/20 p-2.5 rounded-lg">
                      <div className="flex items-center gap-1.5 text-xs">
                        <span>تعداد تحویل به انبار:</span>
                        <input
                          type="number"
                          min={0.01}
                          step="any"
                          value={prReceiveQtyMap[pr.id] ?? pr.requested_qty}
                          onChange={(e) =>
                            setPrReceiveQtyMap((m) => ({ ...m, [pr.id]: Number(e.target.value) }))
                          }
                          className="w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono-tabular text-center"
                        />
                      </div>
                      <input
                        type="text"
                        value={prReceiveLocMap[pr.id] ?? ''}
                        onChange={(e) => setPrReceiveLocMap((m) => ({ ...m, [pr.id]: e.target.value }))}
                        placeholder="محل قفسه / انبار..."
                        className="w-36 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                      <input
                        type="text"
                        value={prReceiveNotesMap[pr.id] ?? ''}
                        onChange={(e) => setPrReceiveNotesMap((m) => ({ ...m, [pr.id]: e.target.value }))}
                        placeholder="شماره فاکتور / شرح رسید..."
                        className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleReceivePr(pr)}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 cursor-pointer"
                      >
                        ثبت ورود به انبار و صدور رسید (WH-IN)
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Full Warehouse Management & Numbered Documents */}
      {tab === 'warehouse' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Left: Spare Parts + New Document Creator */}
          <div className="xl:col-span-7 space-y-4">
            {/* Create Numbered Warehouse Document */}
            {(canEditStore || canCreateStore) && (
              <form
                onSubmit={handleCreateWarehouseDoc}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    شارژ، کسر یا تعدیل موجودی انبار با صدور سند شماره‌دار
                  </div>
                  <span className="text-[11px] text-slate-500">تمامی تغییرات در کاردکس انبار ثبت می‌شوند</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">نوع سند</label>
                    <select
                      value={docDraft.doc_type}
                      onChange={(e) =>
                        setDocDraft((d) => ({
                          ...d,
                          doc_type: e.target.value as 'receipt' | 'issue' | 'adjust',
                        }))
                      }
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="receipt">رسید ورود / شارژ انبار ({settings.doc_prefix_in})</option>
                      <option value="issue">حواله خروج / کسر انبار ({settings.doc_prefix_out})</option>
                      <option value="adjust">سند تعدیل دستی ({settings.doc_prefix_adj})</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">شماره سند (خالی = خودکار)</label>
                    <input
                      type="text"
                      value={docDraft.doc_number}
                      onChange={(e) => setDocDraft((d) => ({ ...d, doc_number: e.target.value }))}
                      placeholder="تولید شماره سند خودکار"
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">عنوان سند</label>
                    <input
                      type="text"
                      value={docDraft.title}
                      onChange={(e) => setDocDraft((d) => ({ ...d, title: e.target.value }))}
                      placeholder={DOC_TYPE_LABELS[docDraft.doc_type]}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-[11px] text-slate-500 mb-1">تاریخ و ساعت سند (جلالی)</label>
                    <JalaliDateTimePicker
                      value={docDraft.doc_date}
                      onChange={(val) => setDocDraft((d) => ({ ...d, doc_date: val }))}
                      prefs={prefs}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">شرح / علت سند</label>
                    <input
                      type="text"
                      value={docDraft.notes}
                      onChange={(e) => setDocDraft((d) => ({ ...d, notes: e.target.value }))}
                      placeholder="مثلاً رسید خرید شماره ..."
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>

                {/* Line Items */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    <span>اقلام سند انبار</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDocDraft((d) => ({
                          ...d,
                          lines: [
                            ...d.lines,
                            { spare_part_id: parts[0]?.id ?? 0, qty_delta: 1, unit_cost: 0, notes: '' },
                          ],
                        }))
                      }
                      className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 cursor-pointer"
                    >
                      + ردیف جدید
                    </button>
                  </div>
                  {docDraft.lines.map((line, idx) => (
                    <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center">
                      <select
                        value={line.spare_part_id}
                        onChange={(e) =>
                          setDocDraft((d) => ({
                            ...d,
                            lines: d.lines.map((x, i) =>
                              i === idx ? { ...x, spare_part_id: Number(e.target.value) } : x,
                            ),
                          }))
                        }
                        className="sm:col-span-5 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      >
                        <option value={0}>انتخاب قطعه...</option>
                        {parts.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.part_code} - {p.name} (موجودی: {p.quantity})
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        step="any"
                        value={line.qty_delta}
                        onChange={(e) =>
                          setDocDraft((d) => ({
                            ...d,
                            lines: d.lines.map((x, i) =>
                              i === idx ? { ...x, qty_delta: Number(e.target.value) } : x,
                            ),
                          }))
                        }
                        title={
                          docDraft.doc_type === 'adjust'
                            ? 'مقدار مثبت برای افزایش یا منفی برای کاهش'
                            : 'تعداد'
                        }
                        className="sm:col-span-2 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono-tabular text-center"
                      />
                      <input
                        type="text"
                        value={line.notes}
                        onChange={(e) =>
                          setDocDraft((d) => ({
                            ...d,
                            lines: d.lines.map((x, i) => (i === idx ? { ...x, notes: e.target.value } : x)),
                          }))
                        }
                        placeholder="شرح ردیف..."
                        className="sm:col-span-4 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setDocDraft((d) => ({
                            ...d,
                            lines: d.lines.length > 1 ? d.lines.filter((_, i) => i !== idx) : d.lines,
                          }))
                        }
                        className="sm:col-span-1 px-2 py-1.5 rounded bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300 text-[11px] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>

                <SectionActionFooter
                  submitType="submit"
                  submitLabel="ثبت تغییرات"
                  cancelLabel="لغو تغییرات"
                  isSaving={busy}
                  onCancel={() =>
                    setDocDraft({
                      doc_type: 'receipt',
                      doc_number: '',
                      doc_date: getCurrentTehranDateTimeLocal(),
                      title: '',
                      notes: '',
                      lines: [{ spare_part_id: parts[0]?.id ?? 0, qty_delta: 1, unit_cost: 0, notes: '' }],
                    })
                  }
                  hint="تغییرات موجودی با شماره سند مشخص ثبت می‌شود."
                />
              </form>
            )}

            {/* Full Spare Parts Inventory */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  موجودی کامل اقلام انبار ({formatDigits(filteredParts.length, prefs.digits)})
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lowStockOnly}
                      onChange={(e) => setLowStockOnly(e.target.checked)}
                    />
                    <span>فقط کسری موجودی</span>
                  </label>
                  {canCreatePart && (
                    <button
                      type="button"
                      onClick={() => {
                        setPartDraft({
                          id: 0,
                          part_code: '',
                          name: '',
                          category: categories[0]?.name || '',
                          unit: 'عدد',
                          quantity: 0,
                          min_stock: 1,
                          location: '',
                          unit_cost: 0,
                          asset_node_id: '',
                          notes: '',
                        });
                        setPartModalOpen(true);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 cursor-pointer"
                    >
                      + قطعه جدید در انبار
                    </button>
                  )}
                </div>
              </div>

              <input
                type="text"
                value={partSearch}
                onChange={(e) => setPartSearch(e.target.value)}
                placeholder="جستجوی قطعه بر اساس کد، نام، دسته‌بندی یا قفسه..."
                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />

              {partModalOpen && (canCreatePart || canEditPart) && (
                <form
                  onSubmit={handleSavePart}
                  className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2.5 text-xs"
                >
                  <div className="font-bold">
                    {partDraft.id ? `ویرایش قطعه: ${partDraft.name}` : 'تعریف قطعه جدید در انبار'}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      required
                      value={partDraft.part_code}
                      onChange={(e) => setPartDraft((p) => ({ ...p, part_code: e.target.value }))}
                      placeholder="کد قطعه *"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                    />
                    <input
                      type="text"
                      required
                      value={partDraft.name}
                      onChange={(e) => setPartDraft((p) => ({ ...p, name: e.target.value }))}
                      placeholder="نام قطعه *"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <div className="flex gap-1">
                      <select
                        value={partDraft.category}
                        onChange={(e) => setPartDraft((p) => ({ ...p, category: e.target.value }))}
                        className="flex-1 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value="">بدون دسته</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={newCategoryName}
                        onChange={(e) => setNewCategoryName(e.target.value)}
                        placeholder="دسته جدید"
                        className="w-24 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!newCategoryName.trim()) return;
                          try {
                            const res = await api.addPartCategory(newCategoryName.trim());
                            setCategories((prev) => [...prev, res.item]);
                            setPartDraft((p) => ({ ...p, category: res.item.name }));
                            setNewCategoryName('');
                          } catch (err) {
                            onNotifyError(err instanceof Error ? err.message : 'خطا در افزودن دسته');
                          }
                        }}
                        className="px-2 py-1 rounded bg-slate-200 dark:bg-slate-800 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                    <input
                      type="number"
                      step="any"
                      value={partDraft.quantity}
                      onChange={(e) => setPartDraft((p) => ({ ...p, quantity: Number(e.target.value) }))}
                      placeholder="موجودی اولیه"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                    />
                    <input
                      type="number"
                      step="any"
                      value={partDraft.min_stock}
                      onChange={(e) => setPartDraft((p) => ({ ...p, min_stock: Number(e.target.value) }))}
                      placeholder="نقطه سفارش (حداقل)"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                    />
                    <input
                      type="text"
                      value={partDraft.location}
                      onChange={(e) => setPartDraft((p) => ({ ...p, location: e.target.value }))}
                      placeholder="محل قفسه / انبار"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <input
                      type="text"
                      value={partDraft.unit}
                      onChange={(e) => setPartDraft((p) => ({ ...p, unit: e.target.value }))}
                      placeholder="واحد"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <input
                      type="number"
                      step="any"
                      value={partDraft.unit_cost}
                      onChange={(e) => setPartDraft((p) => ({ ...p, unit_cost: Number(e.target.value) }))}
                      placeholder="قیمت واحد"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                    />
                    <select
                      value={partDraft.asset_node_id}
                      onChange={(e) => setPartDraft((p) => ({ ...p, asset_node_id: e.target.value }))}
                      className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="">تجهیز مرتبط (عمومی)</option>
                      {assets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} - {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <SectionActionFooter
                    submitType="submit"
                    submitLabel="ثبت تغییرات"
                    cancelLabel="لغو تغییرات"
                    isSaving={busy}
                    onCancel={() => setPartModalOpen(false)}
                  />
                </form>
              )}

              <div className="overflow-x-auto max-h-[380px]">
                <table className="w-full text-xs text-right border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-900 sticky top-0 text-[11px] text-slate-500">
                    <tr>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">کد</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">نام قطعه</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">موجودی</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">حداقل</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">محل</th>
                      {(canEditPart || canDeletePart) && (
                        <th className="p-2 border-b border-slate-200 dark:border-slate-800">عملیات</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredParts.map((part) => (
                      <tr
                        key={part.id}
                        className="border-b border-slate-100 dark:border-slate-800/70 hover:bg-slate-50 dark:hover:bg-slate-900/50"
                      >
                        <td className="p-2 font-mono-tabular">{part.part_code}</td>
                        <td className="p-2">
                          <div className="font-medium text-slate-800 dark:text-slate-100">{part.name}</div>
                          <div className="text-[10px] text-slate-400">{part.category}</div>
                        </td>
                        <td
                          className={`p-2 font-mono-tabular font-bold ${
                            part.is_low_stock ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {formatDigits(part.quantity, prefs.digits)} {part.unit}
                        </td>
                        <td className="p-2 font-mono-tabular text-slate-500">
                          {formatDigits(part.min_stock, prefs.digits)}
                        </td>
                        <td className="p-2 text-slate-500">{part.location || '—'}</td>
                        {(canEditPart || canDeletePart) && (
                          <td className="p-2">
                            <div className="flex items-center gap-1">
                              {canEditPart && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPartDraft({
                                      id: part.id,
                                      part_code: part.part_code,
                                      name: part.name,
                                      category: part.category,
                                      unit: part.unit,
                                      quantity: part.quantity,
                                      min_stock: part.min_stock,
                                      location: part.location,
                                      unit_cost: part.unit_cost,
                                      asset_node_id: part.asset_node_id ?? '',
                                      notes: part.notes || '',
                                    });
                                    setPartModalOpen(true);
                                  }}
                                  className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 cursor-pointer"
                                >
                                  ویرایش
                                </button>
                              )}
                              {canDeletePart && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeletePart(part)}
                                  className="px-2 py-0.5 rounded bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300 cursor-pointer"
                                >
                                  حذف
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Right: Numbered Warehouse Document History */}
          <div className="xl:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-3 h-fit">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                تاریخچه اسناد شماره‌دار انبار ({formatDigits(filteredDocuments.length, prefs.digits)})
              </div>
              {(docPartCode || docPartName || docOrgUnit || docAssetQuery || docSearch || docTypeFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setDocPartCode('');
                    setDocPartName('');
                    setDocOrgUnit('');
                    setDocAssetQuery('');
                    setDocSearch('');
                    setDocTypeFilter('all');
                  }}
                  className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  پاک کردن فیلترها
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
              <input
                type="text"
                value={docPartCode}
                onChange={(e) => setDocPartCode(e.target.value)}
                placeholder="کد قطعه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
              />
              <input
                type="text"
                value={docPartName}
                onChange={(e) => setDocPartName(e.target.value)}
                placeholder="نام قطعه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={docOrgUnit}
                onChange={(e) => setDocOrgUnit(e.target.value)}
                placeholder="نام قسمت / واحد..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={docAssetQuery}
                onChange={(e) => setDocAssetQuery(e.target.value)}
                placeholder="دستگاه مربوطه..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
                placeholder="شماره سند یا شرح..."
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <select
                value={docTypeFilter}
                onChange={(e) => setDocTypeFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="all">همه اسناد</option>
                {Object.entries(DOC_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2 max-h-[580px] overflow-y-auto">
              {filteredDocuments.length === 0 ? (
                <div className="text-xs text-slate-500 text-center py-6">سندی یافت نشد.</div>
              ) : (
                filteredDocuments.map((doc) => {
                  const isExpanded = expandedDocId === doc.id;
                  return (
                    <div
                      key={doc.id}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-1.5 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono-tabular font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                              {doc.doc_number}
                            </span>
                            <span className="font-semibold text-slate-800 dark:text-slate-100">
                              {doc.title || DOC_TYPE_LABELS[doc.doc_type] || doc.doc_type}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {DOC_TYPE_LABELS[doc.doc_type] || doc.doc_type} •{' '}
                            {formatDateTime(doc.doc_date || doc.created_at, prefs)}
                            {doc.created_by_name ? ` • ${doc.created_by_name}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setExpandedDocId(isExpanded ? null : doc.id)}
                          className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-[11px] cursor-pointer"
                        >
                          {isExpanded ? 'بستن' : `اقلام (${formatDigits(doc.items.length, prefs.digits)})`}
                        </button>
                      </div>
                      {doc.notes && <div className="text-[11px] text-slate-600 dark:text-slate-300">{doc.notes}</div>}
                      {isExpanded && doc.items.length > 0 && (
                        <div className="mt-1.5 pt-1.5 border-t border-slate-200 dark:border-slate-800 space-y-1">
                          {doc.items.map((ln, idx) => (
                            <div
                              key={idx}
                              className="flex items-center justify-between text-[11px] bg-slate-50 dark:bg-slate-900 rounded px-2 py-1"
                            >
                              <span>
                                {ln.part_name} ({ln.part_code})
                              </span>
                              <span className="font-mono-tabular" dir="ltr">
                                {ln.qty_before} → ({ln.qty_delta >= 0 ? `+${ln.qty_delta}` : ln.qty_delta}) →{' '}
                                <strong>{ln.qty_after}</strong>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Warehouse Stock Audit (بررسی مجدد انبار) */}
      {tab === 'audits' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {canCreateStore || canEditStore ? (
            <form
              onSubmit={handleSubmitAudit}
              className="xl:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-3"
            >
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                بررسی مجدد موجودی و ثبت برگ انبارگردانی
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">عنوان دوره انبارگردانی</label>
                  <input
                    type="text"
                    value={auditTitle}
                    onChange={(e) => setAuditTitle(e.target.value)}
                    placeholder="مثلاً بررسی مجدد پایان ماه انبار فنی"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">تاریخ و ساعت شمارش (جلالی)</label>
                  <JalaliDateTimePicker value={auditDate} onChange={setAuditDate} prefs={prefs} />
                </div>
                <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={auditApplyAdjustments}
                      onChange={(e) => setAuditApplyAdjustments(e.target.checked)}
                    />
                    <span>اعمال مغایرت‌ها روی موجودی سیستم و صدور خودکار سند ({settings.doc_prefix_aud})</span>
                  </label>
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="فیلتر اقلام..."
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                </div>
              </div>

              <div className="overflow-x-auto max-h-[360px]">
                <table className="w-full text-xs text-right border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-900 sticky top-0 text-[11px] text-slate-500">
                    <tr>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">قطعه</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">سیستم</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">شمارش واقعی</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">مغایرت</th>
                      <th className="p-2 border-b border-slate-200 dark:border-slate-800">علت مغایرت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAuditParts.map((part) => {
                      const counted = countedQtyMap[part.id] ?? part.quantity;
                      const variance = Number((counted - part.quantity).toFixed(3));
                      return (
                        <tr key={part.id} className="border-b border-slate-100 dark:border-slate-800/70">
                          <td className="p-2">
                            <div className="font-medium">{part.name}</div>
                            <div className="text-[10px] text-slate-400 font-mono-tabular">{part.part_code}</div>
                          </td>
                          <td className="p-2 font-mono-tabular">{formatDigits(part.quantity, prefs.digits)}</td>
                          <td className="p-2">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              value={counted}
                              onChange={(e) =>
                                setCountedQtyMap((m) => ({ ...m, [part.id]: Number(e.target.value) }))
                              }
                              className="w-20 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular text-center"
                            />
                          </td>
                          <td
                            className={`p-2 font-mono-tabular font-bold ${
                              variance === 0
                                ? 'text-slate-400'
                                : variance > 0
                                  ? 'text-emerald-600'
                                  : 'text-red-600'
                            }`}
                          >
                            {variance > 0 ? `+${variance}` : variance}
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              value={auditReasonMap[part.id] ?? ''}
                              onChange={(e) =>
                                setAuditReasonMap((m) => ({ ...m, [part.id]: e.target.value }))
                              }
                              placeholder="توضیح..."
                              className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="space-y-2">
                <input
                  type="text"
                  value={auditNotes}
                  onChange={(e) => setAuditNotes(e.target.value)}
                  placeholder="یادداشت نهایی انبارگردانی..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
                <SectionActionFooter
                  submitType="submit"
                  submitLabel="ثبت بررسی مجدد انبار"
                  cancelLabel="لغو تغییرات"
                  isSaving={busy}
                  onCancel={() => {
                    setAuditTitle('');
                    setAuditNotes('');
                    const resetMap: Record<number, number> = {};
                    for (const p of parts) resetMap[p.id] = p.quantity;
                    setCountedQtyMap(resetMap);
                    setAuditReasonMap({});
                  }}
                />
              </div>
            </form>
          ) : (
            <div className="xl:col-span-7 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
              دسترسی ثبت انبارگردانی برای حساب شما فعال نیست.
            </div>
          )}

          {/* Audit History */}
          <div className="xl:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 space-y-2.5 h-fit">
            <div className="text-xs font-bold text-slate-900 dark:text-white">
              سوابق بررسی مجدد انبار ({formatDigits(audits.length, prefs.digits)})
            </div>
            {audits.length === 0 ? (
              <div className="text-xs text-slate-500 py-6 text-center">سابقه‌ای ثبت نشده است.</div>
            ) : (
              audits.map((aud) => {
                const open = expandedAuditId === aud.id;
                return (
                  <div
                    key={aud.id}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-1.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono-tabular font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                            {aud.audit_number}
                          </span>
                          <span className="font-semibold">{aud.title}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {formatDateTime(aud.audited_at, prefs)}
                          {aud.doc_number ? ` • سند: ${aud.doc_number}` : ''} • مغایرت:{' '}
                          {formatDigits(aud.variance_count ?? 0, prefs.digits)} مورد
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedAuditId(open ? null : aud.id)}
                        className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-[11px] cursor-pointer"
                      >
                        {open ? 'بستن' : 'جزئیات'}
                      </button>
                    </div>
                    {open && (
                      <div className="pt-1.5 border-t border-slate-200 dark:border-slate-800 space-y-1 max-h-56 overflow-y-auto">
                        {aud.items.map((ln, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between text-[11px] bg-slate-50 dark:bg-slate-900 rounded px-2 py-1"
                          >
                            <span>
                              {ln.part_name} ({ln.part_code})
                            </span>
                            <span className="font-mono-tabular" dir="ltr">
                              sys:{ln.system_qty} | cnt:{ln.counted_qty} | var:
                              <strong
                                className={
                                  ln.variance_qty === 0
                                    ? ''
                                    : ln.variance_qty > 0
                                      ? ' text-emerald-600'
                                      : ' text-red-600'
                                }
                              >
                                {ln.variance_qty > 0 ? `+${ln.variance_qty}` : ln.variance_qty}
                              </strong>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 5: Storekeeper & Multi-Stage Approval Chain Settings */}
      {tab === 'settings' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-4">
            <div className="text-xs font-bold text-slate-900 dark:text-white">
              تنظیمات عمومی انباردار و شماره‌گذاری اسناد
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditStore}
                  checked={settings.allow_negative_stock}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, allow_negative_stock: e.target.checked }))
                  }
                />
                <span>اجازه موجودی منفی در حواله خروج</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditStore}
                  checked={settings.auto_create_purchase_on_shortage}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, auto_create_purchase_on_shortage: e.target.checked }))
                  }
                />
                <span>پیشنهاد خودکار درخواست خرید هنگام کسری انبار</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditStore}
                  checked={settings.require_doc_notes}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, require_doc_notes: e.target.checked }))
                  }
                />
                <span>الزامی بودن شرح / علت در صدور سند دستی</span>
              </label>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">پیشوند رسید ورود</label>
                <input
                  type="text"
                  disabled={!canEditStore}
                  value={settings.doc_prefix_in}
                  onChange={(e) => setSettings((s) => ({ ...s, doc_prefix_in: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">پیشوند حواله خروج</label>
                <input
                  type="text"
                  disabled={!canEditStore}
                  value={settings.doc_prefix_out}
                  onChange={(e) => setSettings((s) => ({ ...s, doc_prefix_out: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">پیشوند تعدیل دستی</label>
                <input
                  type="text"
                  disabled={!canEditStore}
                  value={settings.doc_prefix_adj}
                  onChange={(e) => setSettings((s) => ({ ...s, doc_prefix_adj: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">پیشوند سند انبارگردانی</label>
                <input
                  type="text"
                  disabled={!canEditStore}
                  value={settings.doc_prefix_aud}
                  onChange={(e) => setSettings((s) => ({ ...s, doc_prefix_aud: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </div>
            </div>

            <ChainEditor
              title="زنجیره پیش‌فرض تایید درخواست قطعه (تا قبل از تحویل انباردار)"
              steps={settings.default_part_approval_chain}
              personnel={personnel}
              disabled={!canEditStore}
              prefs={prefs}
              onChange={(next) =>
                setSettings((s) => ({ ...s, default_part_approval_chain: next }))
              }
            />

            <ChainEditor
              title="زنجیره پیش‌فرض تایید فرم درخواست خرید به انبار"
              steps={settings.default_purchase_approval_chain}
              personnel={personnel}
              disabled={!canEditStore}
              prefs={prefs}
              onChange={(next) =>
                setSettings((s) => ({ ...s, default_purchase_approval_chain: next }))
              }
            />

            {canEditStore && (
              <SectionActionFooter
                onSubmit={() => void handleSaveSettings()}
                onCancel={() => setSettings(initialSettings)}
                submitLabel="ثبت تغییرات"
                cancelLabel="لغو تغییرات"
                isSaving={busy}
                hint="تنظیمات انبار و مراحل تایید درخواست‌ها در اینجا مدیریت می‌شود."
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
