import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setAuthToken } from './api/client';
import { DashboardView } from './components/DashboardView';
import { FormWindow } from './components/FormWindow';
import { LoginGate } from './components/LoginGate';
import { Taskbar } from './components/Taskbar';
import { AdminAffairsBody } from './components/forms/AdminAffairsBody';
import { ArchiveBody } from './components/forms/ArchiveBody';
import { AssetsTreeBody } from './components/forms/AssetsTreeBody';
import { BomExtractorBody } from './components/forms/BomExtractorBody';
import { DeveloperBody } from './components/forms/DeveloperBody';
import { EmLogsBody } from './components/forms/EmLogsBody';
import { GuideBody } from './components/forms/GuideBody';
import { IntegrationsBody } from './components/forms/IntegrationsBody';
import { InventoryBody } from './components/forms/InventoryBody';
import { PersonalEventsBody } from './components/forms/PersonalEventsBody';
import { PersonnelOrgBody } from './components/forms/PersonnelOrgBody';
import { StorekeeperBody } from './components/forms/StorekeeperBody';
import { VersionsBody } from './components/forms/VersionsBody';
import { WorkOrdersBody } from './components/forms/WorkOrdersBody';
import { WorkReportsBody } from './components/forms/WorkReportsBody';
import { canUserDo, DEFAULT_PREFS, prefsFromUser, tr, type UserLocalePrefs } from './i18n';
import type {
  ActionTemplateItem,
  AdminAffairsSettings,
  ApiKeyItem,
  AppLogEntry,
  ArchiveCategorySummary,
  ArchiveRecordItem,
  AssetLevelDefinition,
  AssetNode,
  AssetResponsibility,
  AttachmentItem,
  BomCascadeResponse,
  ClosureSettings,
  CustomFieldDefinition,
  DashboardData,
  DeveloperOverview,
  EmLog,
  EquipmentTypeItem,
  FormEnvelope,
  FormId,
  GuideSection,
  LeaveSwapItem,
  MyAllRequestsResponse,
  NotificationItem,
  OrgRole,
  OrgUnit,
  OvertimeRecord,
  PartCategory,
  PartRequisitionItem,
  PermissionAction,
  PermissionGroup,
  PersonnelDossierItem,
  PersonnelMember,
  PmSchedule,
  PurchaseRequestItem,
  ShiftCodeItem,
  ShiftItem,
  ShiftRosterResponse,
  ShiftTypeItem,
  SparePart,
  StorekeeperSettings,
  WarehouseAuditItem,
  WarehouseDocumentItem,
  WebhookDeliveryItem,
  WebhookItem,
  WindowInstance,
  WorkOrder,
  WorkReportItem,
} from './types/pm';

const NAV_ITEMS: Array<{ id: 'main' | FormId; label: string; labelEn: string; short: string }> = [
  { id: 'main', label: 'صفحه اصلی و شاخص‌ها', labelEn: 'Dashboard & KPIs', short: 'داشبورد شخصی و شاخص‌های نگهداری' },
  { id: 'personal_events', label: 'رویدادهای پرسنل', labelEn: 'Personal Events', short: 'اضافه‌کار، مرخصی و پیگیری همه درخواست‌ها' },
  { id: 'admin_affairs', label: 'امور اداری و شیفت‌ها', labelEn: 'Admin Affairs & Shifts', short: 'تایید مرخصی و اضافه‌کار، شیفت و پرونده پرسنلی' },
  { id: 'assets_tree', label: 'دارایی‌ها و ساختار درختی', labelEn: 'Assets Tree', short: 'مدیریت سطوح، کارگاه و پیوست تجهیزات' },
  { id: 'bom_extractor', label: 'استخراج لیست قطعات', labelEn: 'BOM Extractor', short: 'فیلتر مرحله‌ای تجهیزات و خروجی اکسل' },
  { id: 'work_orders', label: 'دستور کارها و برنامه PM', labelEn: 'Work Orders & PM', short: 'سرویس دوره‌ای، درخواست قطعه و تایید بستن' },
  { id: 'spare_parts', label: 'انبار قطعات یدکی', labelEn: 'Spare Parts', short: 'کنترل موجودی و قطعات تجهیزات' },
  { id: 'storekeeper', label: 'فرم انباردار و کنترل اسناد', labelEn: 'Storekeeper & Docs', short: 'حواله خروج، رسید خرید و انبارگردانی' },
  { id: 'em_logs', label: 'خرابی‌های اضطراری (EM)', labelEn: 'Breakdowns (EM)', short: 'ثبت توقف، ارجاع و تایید بستن' },
  { id: 'work_reports', label: 'گزارش کار و اعلان‌ها', labelEn: 'Work Reports', short: 'کارنامه، پایان توقف و ارجاعات' },
  { id: 'personnel_org', label: 'سازمان، پرسنل و دسترسی‌ها', labelEn: 'Org & Personnel', short: 'انتساب سمت و شیفت، واحدها و مجوزها' },
  { id: 'archive', label: 'بایگانی و سوابق اسناد', labelEn: 'Archive', short: 'اسناد بسته‌شده و تاریخچه تغییرات' },
  { id: 'integrations', label: 'تنظیمات فیلدها و ارتباطات', labelEn: 'Integrations', short: 'فیلدهای سفارشی و ارتباط بیرونی' },
  { id: 'guide', label: 'راهنما', labelEn: 'User Guide', short: 'آموزش بخش به بخش سامانه' },
  { id: 'versions_changelog', label: 'تغییرات و نسخه‌ها', labelEn: 'Versions', short: 'نسخه 0.0.0.5.1 و تاریخچه تغییرات' },
  { id: 'developer', label: 'فرم ویژه توسعه‌دهنده', labelEn: 'Developer Console', short: 'گزارش خطاها، پشتیبان و تبادل اطلاعات' },
];

interface LoadedWindowState {
  envelope: FormEnvelope<Record<string, unknown>> | null;
  loading: boolean;
  error: string | null;
  isSaving: boolean;
  feedback: { type: 'success' | 'error'; message: string } | null;
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = localStorage.getItem('pm_theme');
    return saved === 'dark';
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Auth & Locale State
  const [authChecking, setAuthChecking] = useState(true);
  const [hasAccounts, setHasAccounts] = useState(true);
  const [currentUser, setCurrentUser] = useState<PersonnelMember | null>(null);
  const [canApproveUsers, setCanApproveUsers] = useState(false);
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [prefs, setPrefs] = useState<UserLocalePrefs>(DEFAULT_PREFS);

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [dashLoading, setDashLoading] = useState(false);
  const [dashError, setDashError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'main' | 'workspace'>('main');
  const [windows, setWindows] = useState<WindowInstance[]>([]);
  const [activeInstanceId, setActiveInstanceId] = useState<string | null>(null);
  const [windowStates, setWindowStates] = useState<Record<string, LoadedWindowState>>({});
  const [isSmallScreen, setIsSmallScreen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );
  const [multiWindowLock, setMultiWindowLock] = useState<boolean>(false);

  // Per-window imperative save/cancel hooks registered by body modules
  const saveHandlersRef = useRef<Record<string, () => Promise<void>>>({});
  const cancelHandlersRef = useRef<Record<string, () => void>>({});
  const zCounterRef = useRef(10);

  useEffect(() => {
    const onResize = () => setIsSmallScreen(window.innerWidth < 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('pm_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    document.documentElement.lang = prefs.language;
    document.documentElement.dir = prefs.language === 'en' ? 'ltr' : 'rtl';
  }, [prefs.language]);

  useEffect(() => {
    if (currentUser) {
      setPrefs(prefsFromUser(currentUser));
    }
  }, [currentUser]);

  const handleUpdatePrefs = async (patch: Partial<UserLocalePrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    if (currentUser) {
      try {
        const res = await api.updatePreferences({
          language: next.language,
          calendar_system: next.calendar,
          digit_locale: next.digits,
          unit_system: next.unitSystem,
          timezone: next.timezone,
        });
        setCurrentUser(res.user);
      } catch {
        // Ignore transient pref sync errors
      }
    }
  };

  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await api.getAuthStatus();
      setHasAccounts(status.has_accounts);
      setCanApproveUsers(Boolean(status.can_approve_users));
      if (status.authenticated && status.user) {
        setCurrentUser(status.user);
      }
    } catch {
      setHasAccounts(false);
      setCanApproveUsers(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const status = await api.getAuthStatus();
        if (!active) return;
        setHasAccounts(status.has_accounts);
        setCanApproveUsers(Boolean(status.can_approve_users));
        if (status.authenticated && status.user) {
          setCurrentUser(status.user);
        }
      } catch {
        if (active) setHasAccounts(false);
      } finally {
        if (active) setAuthChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const canAccessModule = useCallback(
    (id: 'main' | FormId): boolean => {
      if (id === 'main') return true;
      return canUserDo(currentUser, id, 'view');
    },
    [currentUser],
  );

  const loadDashboard = useCallback(async () => {
    if (!currentUser) return;
    setDashLoading(true);
    setDashError(null);
    try {
      const data = await api.getDashboard();
      setDashboard(data);
    } catch (err) {
      setDashError(err instanceof Error ? err.message : 'خطا در دریافت اطلاعات داشبورد');
    } finally {
      setDashLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (currentUser) {
      void loadDashboard();
    }
  }, [currentUser, loadDashboard]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore network errors on logout
    }
    setAuthToken(null);
    saveHandlersRef.current = {};
    cancelHandlersRef.current = {};
    setCurrentUser(null);
    setCanApproveUsers(false);
    setDashboard(null);
    setWindows([]);
    setWindowStates({});
    setActiveInstanceId(null);
    setViewMode('main');
    setHasAccounts(true);
    setPrefs(DEFAULT_PREFS);
  };

  const loadFormEnvelope = useCallback(
    async (instanceId: string, formId: FormId, params?: Record<string, string | number>) => {
      setWindowStates((prev) => ({
        ...prev,
        [instanceId]: {
          envelope: prev[instanceId]?.envelope ?? null,
          loading: true,
          error: null,
          isSaving: false,
          feedback: null,
        },
      }));
      try {
        const envelope = await api.getForm<Record<string, unknown>>(formId, params);
        setWindows((prev) =>
          prev.map((w) =>
            w.instanceId === instanceId ? { ...w, title: envelope.title, subtitle: envelope.subtitle } : w,
          ),
        );
        setWindowStates((prev) => ({
          ...prev,
          [instanceId]: {
            envelope,
            loading: false,
            error: null,
            isSaving: false,
            feedback: null,
          },
        }));
      } catch (err) {
        setWindowStates((prev) => ({
          ...prev,
          [instanceId]: {
            envelope: null,
            loading: false,
            error: err instanceof Error ? err.message : 'خطا در بارگذاری فرم',
            isSaving: false,
            feedback: null,
          },
        }));
      }
    },
    [],
  );

  const openFormWindow = useCallback(
    (formId: FormId, params?: Record<string, string | number>) => {
      if (!canAccessModule(formId)) return;
      setMobileMenuOpen(false);
      setViewMode('workspace');

      const shouldAutoMinimizeOthers = isSmallScreen || !multiWindowLock;
      const existing = windows.find((w) => w.formId === formId);
      if (existing && !params) {
        const nextZ = ++zCounterRef.current;
        setWindows((prev) =>
          prev.map((w) =>
            w.instanceId === existing.instanceId
              ? { ...w, minimized: false, zIndex: nextZ }
              : shouldAutoMinimizeOthers && !w.pinned
                ? { ...w, minimized: true }
                : w,
          ),
        );
        setActiveInstanceId(existing.instanceId);
        return;
      }

      const instanceId = existing && params ? existing.instanceId : `${formId}_${Date.now()}`;
      const navItem = NAV_ITEMS.find((n) => n.id === formId);
      const dynamicLabel =
        formId === 'personal_events' && currentUser?.full_name
          ? `رویدادهای پرسنل ${currentUser.full_name}`
          : navItem?.label ?? formId;
      const nextZ = ++zCounterRef.current;

      if (existing && params) {
        setWindows((prev) =>
          prev.map((w) =>
            w.instanceId === existing.instanceId
              ? { ...w, minimized: false, zIndex: nextZ, params }
              : shouldAutoMinimizeOthers && !w.pinned
                ? { ...w, minimized: true }
                : w,
          ),
        );
      } else {
        const newWin: WindowInstance = {
          instanceId,
          formId,
          title: dynamicLabel,
          subtitle: navItem?.short ?? '',
          minimized: false,
          pinned: false,
          maximized: false,
          zIndex: nextZ,
          params,
        };
        setWindows((prev) => [
          ...prev.map((w) =>
            shouldAutoMinimizeOthers && !w.pinned ? { ...w, minimized: true } : w,
          ),
          newWin,
        ]);
      }

      setActiveInstanceId(instanceId);
      void loadFormEnvelope(instanceId, formId, params);
    },
    [windows, loadFormEnvelope, canAccessModule, isSmallScreen, multiWindowLock, currentUser?.full_name],
  );

  const focusWindow = (instanceId: string) => {
    const nextZ = ++zCounterRef.current;
    const shouldAutoMinimizeOthers = isSmallScreen || !multiWindowLock;
    setWindows((prev) =>
      prev.map((w) =>
        w.instanceId === instanceId
          ? { ...w, minimized: false, zIndex: nextZ }
          : shouldAutoMinimizeOthers && !w.pinned
            ? { ...w, minimized: true }
            : w,
      ),
    );
    setActiveInstanceId(instanceId);
    setViewMode('workspace');
  };

  const togglePinWindow = (instanceId: string) => {
    setWindows((prev) =>
      prev.map((w) => (w.instanceId === instanceId ? { ...w, pinned: !w.pinned } : w)),
    );
  };

  const toggleMaximizeWindow = (instanceId: string) => {
    setWindows((prev) =>
      prev.map((w) => (w.instanceId === instanceId ? { ...w, maximized: !w.maximized } : w)),
    );
  };

  const minimizeWindow = (instanceId: string) => {
    setWindows((prev) => {
      const updated = prev.map((w) => (w.instanceId === instanceId ? { ...w, minimized: true } : w));
      const nextVisible = updated.find((w) => !w.minimized);
      if (!nextVisible) {
        setViewMode('main');
        setActiveInstanceId(null);
      } else {
        setActiveInstanceId(nextVisible.instanceId);
      }
      return updated;
    });
  };

  const closeWindow = (instanceId: string) => {
    delete saveHandlersRef.current[instanceId];
    delete cancelHandlersRef.current[instanceId];
    setWindows((prev) => {
      const updated = prev.filter((w) => w.instanceId !== instanceId);
      const nextVisible = updated.find((w) => !w.minimized);
      if (!nextVisible) {
        setViewMode('main');
        setActiveInstanceId(null);
      } else {
        setActiveInstanceId(nextVisible.instanceId);
      }
      return updated;
    });
    setWindowStates((prev) => {
      const copy = { ...prev };
      delete copy[instanceId];
      return copy;
    });
  };

  const triggerSave = async (instanceId: string) => {
    const handler = saveHandlersRef.current[instanceId];
    if (!handler) return;
    setWindowStates((prev) => ({
      ...prev,
      [instanceId]: { ...prev[instanceId], isSaving: true, feedback: null },
    }));
    try {
      await handler();
    } catch (err) {
      setWindowStates((prev) => ({
        ...prev,
        [instanceId]: {
          ...prev[instanceId],
          feedback: { type: 'error', message: err instanceof Error ? err.message : 'خطا در ذخیره‌سازی' },
        },
      }));
    } finally {
      setWindowStates((prev) => ({
        ...prev,
        [instanceId]: { ...prev[instanceId], isSaving: false },
      }));
    }
  };

  const triggerCancel = (instanceId: string) => {
    const handler = cancelHandlersRef.current[instanceId];
    if (handler) {
      handler();
    } else {
      closeWindow(instanceId);
    }
  };

  const setFeedback = (instanceId: string, type: 'success' | 'error', message: string) => {
    setWindowStates((prev) => ({
      ...prev,
      [instanceId]: { ...prev[instanceId], feedback: { type, message } },
    }));
  };

  if (authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-xs">
        در حال بررسی نشست کاربری...
      </div>
    );
  }

  const visibleWindows = windows.filter((w) => !w.minimized);
  const currentVersion = dashboard?.latest_version?.version ?? '0.0.0.5.1';
  const unreadNotifCount = dashboard?.kpis?.unread_notifications ?? 0;
  const effectiveCanApprove =
    canApproveUsers || canUserDo(currentUser, 'personnel_org', 'approve');

  const renderFormBody = (win: WindowInstance, state: LoadedWindowState | undefined) => {
    if (!state || state.loading) {
      return (
        <div className="space-y-3 py-6">
          <div className="h-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
          <div className="h-44 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
        </div>
      );
    }
    if (state.error || !state.envelope) {
      return (
        <div className="py-10 text-center space-y-3">
          <div className="text-sm text-red-700 dark:text-red-400">{state.error ?? 'خطا در بارگذاری بدنه فرم'}</div>
          <button
            type="button"
            onClick={() => void loadFormEnvelope(win.instanceId, win.formId, win.params)}
            className="px-4 py-2 text-xs rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 cursor-pointer"
          >
            بارگذاری مجدد
          </button>
        </div>
      );
    }

    const body = state.envelope.body;
    const registerSave = (fn: () => Promise<void>) => {
      saveHandlersRef.current[win.instanceId] = fn;
    };
    const registerCancel = (fn: () => void) => {
      cancelHandlersRef.current[win.instanceId] = fn;
    };
    const notifySaved = (msg: string) => setFeedback(win.instanceId, 'success', msg);
    const notifyError = (msg: string) => setFeedback(win.instanceId, 'error', msg);
    const onDataMutated = () => {
      void loadDashboard();
    };

    switch (win.formId) {
      case 'assets_tree':
        return (
          <AssetsTreeBody
            levels={(body.level_definitions as AssetLevelDefinition[]) ?? (body.levels as AssetLevelDefinition[] | Record<string, string>)}
            categories={body.categories as string[]}
            equipmentTypes={(body.equipment_types as EquipmentTypeItem[]) ?? []}
            statuses={body.statuses as Record<string, string>}
            initialTree={body.tree as AssetNode[]}
            initialResponsibilities={(body.responsibilities as AssetResponsibility[]) ?? []}
            initialAttachments={(body.attachments as AttachmentItem[]) ?? []}
            customFields={(body.custom_fields as CustomFieldDefinition[]) ?? []}
            personnel={(body.personnel as PersonnelMember[]) ?? []}
            roles={(body.roles as OrgRole[]) ?? []}
            currentUser={currentUser}
            hidePartsDetail={Boolean(body.hide_parts_detail)}
            prefs={prefs}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onOpenRelatedForm={openFormWindow}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'bom_extractor':
        return (
          <BomExtractorBody
            initialData={body as unknown as BomCascadeResponse}
            currentUser={currentUser}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onOpenRelatedForm={openFormWindow}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
          />
        );
      case 'work_orders':
        return (
          <WorkOrdersBody
            initialWorkOrders={body.work_orders as WorkOrder[]}
            initialSchedules={body.pm_schedules as PmSchedule[]}
            initialActionTemplates={(body.action_templates as ActionTemplateItem[]) ?? []}
            equipmentTypes={(body.equipment_types as EquipmentTypeItem[]) ?? []}
            assets={body.assets as AssetNode[]}
            assetsTree={(body.assets_tree as AssetNode[]) ?? []}
            personnel={(body.personnel as PersonnelMember[]) ?? []}
            spareParts={body.spare_parts as SparePart[]}
            emLogs={(body.em_logs as EmLog[]) ?? []}
            initialPartRequisitions={(body.part_requisitions as PartRequisitionItem[]) ?? []}
            initialPurchaseRequests={(body.purchase_requests as PurchaseRequestItem[]) ?? []}
            initialClosureSettings={(body.closure_settings as ClosureSettings) ?? undefined}
            currentUser={currentUser}
            prefillAssetId={body.prefill_asset_id as number | string | null}
            prefillWorkOrderId={body.prefill_work_order_id as number | string | null}
            prefillEmLogId={body.prefill_em_log_id as number | string | null}
            hidePartsDetail={Boolean(body.hide_parts_detail)}
            prefs={prefs}
            onOpenRelatedForm={openFormWindow}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'spare_parts':
        return (
          <InventoryBody
            initialParts={body.parts as SparePart[]}
            assetParts={body.asset_parts as AssetNode[]}
            assetsTree={(body.assets_tree as AssetNode[]) ?? []}
            categories={body.categories as string[]}
            currentUser={currentUser}
            hidePartsDetail={Boolean(body.hide_parts_detail)}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'storekeeper':
        return (
          <StorekeeperBody
            initialParts={(body.parts as SparePart[]) ?? []}
            partCategories={(body.part_categories as PartCategory[]) ?? []}
            assets={(body.assets as AssetNode[]) ?? []}
            initialPartRequisitions={(body.part_requisitions as PartRequisitionItem[]) ?? []}
            initialPurchaseRequests={(body.purchase_requests as PurchaseRequestItem[]) ?? []}
            initialDocuments={(body.warehouse_documents as WarehouseDocumentItem[]) ?? []}
            initialAudits={(body.warehouse_audits as WarehouseAuditItem[]) ?? []}
            initialSettings={
              (body.storekeeper_settings as StorekeeperSettings) ?? {
                allow_negative_stock: false,
                auto_create_purchase_on_shortage: true,
                require_doc_notes: false,
                doc_prefix_in: 'WH-IN',
                doc_prefix_out: 'WH-OUT',
                doc_prefix_adj: 'WH-ADJ',
                doc_prefix_aud: 'WH-AUD',
                default_part_approval_chain: [],
                default_purchase_approval_chain: [],
              }
            }
            personnel={(body.personnel as PersonnelMember[]) ?? []}
            initialTab={(win.params?.tab as string) ?? (body.initial_tab as string) ?? 'requisitions'}
            currentUser={currentUser}
            prefs={prefs}
            onOpenRelatedForm={openFormWindow}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'em_logs':
        return (
          <EmLogsBody
            initialLogs={body.em_logs as EmLog[]}
            assets={body.assets as AssetNode[]}
            assetsTree={(body.assets_tree as AssetNode[]) ?? []}
            personnel={(body.personnel as PersonnelMember[]) ?? []}
            spareParts={(body.spare_parts as SparePart[]) ?? []}
            initialAttachments={(body.attachments as AttachmentItem[]) ?? []}
            customFields={(body.custom_fields as CustomFieldDefinition[]) ?? []}
            initialClosureSettings={(body.closure_settings as ClosureSettings) ?? undefined}
            currentUser={currentUser}
            disciplines={(body.disciplines as string[]) ?? undefined}
            hidePartsDetail={Boolean(body.hide_parts_detail)}
            prefillAssetId={body.prefill_asset_id as number | string | null}
            prefs={prefs}
            onOpenRelatedForm={openFormWindow}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'work_reports':
        return (
          <WorkReportsBody
            initialReports={(body.reports as WorkReportItem[]) ?? []}
            initialEmLogs={(body.em_logs as EmLog[]) ?? []}
            initialWorkOrders={(body.work_orders as WorkOrder[]) ?? []}
            initialNotifications={(body.notifications as NotificationItem[]) ?? []}
            initialUnreadCount={Number(body.unread_notifications ?? 0)}
            assets={(body.assets as AssetNode[]) ?? []}
            assetsTree={(body.assets_tree as AssetNode[]) ?? []}
            personnel={(body.personnel as PersonnelMember[]) ?? []}
            spareParts={(body.spare_parts as SparePart[]) ?? []}
            currentUser={currentUser}
            disciplines={(body.disciplines as string[]) ?? undefined}
            hidePartsDetail={Boolean(body.hide_parts_detail)}
            initialTab={(win.params?.tab as string) ?? (body.initial_tab as string) ?? 'reports'}
            prefs={prefs}
            onOpenRelatedForm={openFormWindow}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'personal_events':
        return (
          <PersonalEventsBody
            currentUser={currentUser}
            initialTab={(win.params?.tab as string) ?? undefined}
            initialYear={Number(body.jalali_year ?? 0) || undefined}
            initialMonth={Number(body.jalali_month ?? 0) || undefined}
            initialOvertimeItems={(body.overtime_items as never[]) ?? []}
            initialLeaveSwaps={(body.leave_swaps as LeaveSwapItem[]) ?? []}
            initialCandidates={(body.replacement_candidates as never[]) ?? []}
            initialSummary={(body.monthly_summary as never) ?? null}
            initialMyRequests={(body.my_requests as MyAllRequestsResponse) ?? null}
            overtimeTypes={(body.overtime_types as Array<{ key: string; label: string }>) ?? undefined}
            prefs={prefs}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'admin_affairs':
        return (
          <AdminAffairsBody
            initialDossiers={(body.dossiers as PersonnelDossierItem[]) ?? []}
            personnel={(body.personnel as PersonnelMember[]) ?? []}
            initialLeaveSwaps={(body.leave_swaps as LeaveSwapItem[]) ?? []}
            initialOvertimeItems={(body.overtime_items as OvertimeRecord[]) ?? []}
            initialAttachments={(body.attachments as AttachmentItem[]) ?? []}
            initialShifts={(body.shifts as ShiftItem[]) ?? []}
            initialShiftTypes={(body.shift_types as ShiftTypeItem[]) ?? []}
            initialShiftCodes={(body.shift_codes as ShiftCodeItem[]) ?? []}
            initialRoster={(body.initial_roster as ShiftRosterResponse) ?? null}
            orgUnits={(body.org_units as OrgUnit[]) ?? []}
            initialSettings={
              (body.admin_affairs_settings as AdminAffairsSettings) ?? {
                default_daily_work_hours: 8,
                monthly_overtime_cap_hours: 120,
                require_supervisor_before_hr: false,
                require_replacement_for_swap: true,
                auto_archive_rejected_days: 90,
                allowed_dossier_attachments: ['pdf', 'jpg', 'png', 'docx'],
                hr_notes: '',
              }
            }
            initialTab={(win.params?.tab as string) ?? (body.initial_tab as string) ?? 'approvals'}
            currentUser={currentUser}
            prefs={prefs}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
          />
        );
      case 'personnel_org':
        return (
          <PersonnelOrgBody
            initialRoles={(body.roles as OrgRole[]) ?? []}
            initialShifts={(body.shifts as ShiftItem[]) ?? []}
            initialShiftTypes={(body.shift_types as ShiftTypeItem[]) ?? []}
            initialShiftCodes={(body.shift_codes as ShiftCodeItem[]) ?? []}
            initialRoster={(body.initial_roster as ShiftRosterResponse) ?? null}
            disciplines={(body.disciplines as string[]) ?? undefined}
            initialPersonnel={(body.personnel as PersonnelMember[]) ?? []}
            initialPendingApprovals={(body.pending_approvals as PersonnelMember[]) ?? []}
            initialPermissionGroups={(body.permission_groups as PermissionGroup[]) ?? []}
            initialResponsibilities={(body.responsibilities as AssetResponsibility[]) ?? []}
            initialOrgUnitsTree={(body.org_units_tree as OrgUnit[]) ?? []}
            initialOrgUnitsFlat={(body.org_units_flat as OrgUnit[]) ?? []}
            orgDivisions={(body.org_divisions as string[]) ?? []}
            assets={(body.assets as AssetNode[]) ?? []}
            assetsTree={(body.assets_tree as AssetNode[]) ?? []}
            permissionModules={(body.permission_modules as Array<{ key: string; label: string }>) ?? []}
            permissionActions={(body.permission_actions as PermissionAction[]) ?? undefined}
            canApproveUsers={effectiveCanApprove}
            currentUserIsDeveloper={Boolean(currentUser?.is_developer)}
            currentUser={currentUser}
            prefs={prefs}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={onDataMutated}
            onRefreshAppAuth={() => void refreshAuthStatus()}
          />
        );
      case 'archive':
        return (
          <ArchiveBody
            initialItems={(body.items as ArchiveRecordItem[]) ?? []}
            initialCategories={(body.categories as ArchiveCategorySummary[]) ?? []}
            initialCategory={(win.params?.category as string) ?? (body.initial_category as string) ?? 'all'}
            currentUser={currentUser}
            prefs={prefs}
            onNotifyError={notifyError}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onCloseSelf={() => closeWindow(win.instanceId)}
          />
        );
      case 'integrations':
        return (
          <IntegrationsBody
            initialCustomFields={(body.custom_fields as CustomFieldDefinition[]) ?? []}
            initialWebhooks={(body.webhooks as WebhookItem[]) ?? []}
            initialDeliveries={(body.deliveries as WebhookDeliveryItem[]) ?? []}
            initialApiKeys={(body.api_keys as ApiKeyItem[]) ?? []}
            events={(body.events as string[]) ?? []}
            entityTypes={(body.entity_types as Array<{ key: string; label: string }>) ?? []}
            currentUser={currentUser}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onCloseSelf={() => closeWindow(win.instanceId)}
          />
        );
      case 'guide':
        return (
          <GuideBody
            version={(body.version as string) ?? currentVersion}
            sections={(body.sections as GuideSection[]) ?? []}
            initialSection={body.initial_section as string | undefined}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onCloseSelf={() => closeWindow(win.instanceId)}
          />
        );
      case 'versions_changelog':
        return (
          <VersionsBody
            currentVersion={body.current_version as string}
            versions={body.versions as Array<{
              id: number;
              version: string;
              release_date: string;
              title: string;
              summary: string;
              changes: string[];
              doc_filename: string;
            }>}
            docsFiles={body.docs_files as Array<{ filename: string; version?: string; size_bytes: number; content: string }>}
            prefs={prefs}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onCloseSelf={() => closeWindow(win.instanceId)}
          />
        );
      case 'developer':
        return (
          <DeveloperBody
            version={(body.version as string) ?? currentVersion}
            initialOverview={body.overview as DeveloperOverview}
            initialLogs={(body.logs as AppLogEntry[]) ?? []}
            storageInfo={body.storage as { backend?: string; uploads_dir?: string; logs_dir?: string; backups_dir?: string } | undefined}
            prefs={prefs}
            onRegisterSave={registerSave}
            onRegisterCancel={registerCancel}
            onNotifySaved={notifySaved}
            onNotifyError={notifyError}
            onDataMutated={() => {
              onDataMutated();
              void refreshAuthStatus();
            }}
            onCloseSelf={() => closeWindow(win.instanceId)}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Clean 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="lg:hidden px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
          >
            منو
          </button>
          <button
            type="button"
            onClick={() => setViewMode('main')}
            className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {tr(prefs.language, 'app_short')}
          </button>
        </div>

        <nav className="hidden md:flex items-center gap-4 text-xs font-medium text-slate-600 dark:text-slate-300">
          <button
            type="button"
            onClick={() => setViewMode('main')}
            className={`whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white cursor-pointer ${
              viewMode === 'main' ? 'text-blue-700 dark:text-blue-400 font-semibold' : ''
            }`}
          >
            {prefs.language === 'en' ? 'Dashboard' : 'صفحه اصلی'}
          </button>
          {canAccessModule('assets_tree') && (
            <button
              type="button"
              onClick={() => openFormWindow('assets_tree')}
              className="whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              {prefs.language === 'en' ? 'Assets' : 'درخت دارایی‌ها'}
            </button>
          )}
          {canAccessModule('em_logs') && (
            <button
              type="button"
              onClick={() => openFormWindow('em_logs')}
              className="whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              {prefs.language === 'en' ? 'Breakdowns' : 'خرابی‌ها (EM)'}
            </button>
          )}
          {canAccessModule('work_reports') && (
            <button
              type="button"
              onClick={() => openFormWindow('work_reports')}
              className="whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              {prefs.language === 'en' ? 'Reports' : 'گزارش کار'}
            </button>
          )}
          {canAccessModule('personnel_org') && (
            <button
              type="button"
              onClick={() => openFormWindow('personnel_org')}
              className="whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              {prefs.language === 'en' ? 'Personnel' : 'سازمان و پرسنل'}
            </button>
          )}
          {canAccessModule('archive') && (
            <button
              type="button"
              onClick={() => openFormWindow('archive')}
              className="whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              {prefs.language === 'en' ? 'Archive' : 'بایگانی'}
            </button>
          )}
          {canAccessModule('integrations') && (
            <button
              type="button"
              onClick={() => openFormWindow('integrations')}
              className="whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              {prefs.language === 'en' ? 'Integrations' : 'یکپارچه‌سازی'}
            </button>
          )}
          {canAccessModule('developer') && (
            <button
              type="button"
              onClick={() => openFormWindow('developer')}
              className="whitespace-nowrap shrink-0 text-blue-700 dark:text-blue-400 font-semibold hover:underline cursor-pointer"
            >
              {prefs.language === 'en' ? 'Developer' : 'توسعه‌دهنده'}
            </button>
          )}
        </nav>

        <div className="flex items-center gap-1.5 shrink-0">
          {currentUser && canAccessModule('work_reports') && (
            <button
              type="button"
              onClick={() => openFormWindow('work_reports', { tab: 'notifications' })}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 cursor-pointer ${
                unreadNotifCount > 0
                  ? 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 font-semibold'
                  : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {tr(prefs.language, 'notifications')} ({unreadNotifCount})
            </button>
          )}

          {/* Compact Language / Calendar / Unit Switcher */}
          <div className="hidden xl:flex items-center gap-1 px-1.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px]">
            <button
              type="button"
              onClick={() => {
                const nextLang = prefs.language === 'fa' ? 'en' : 'fa';
                void handleUpdatePrefs({
                  language: nextLang,
                  calendar: nextLang === 'en' ? 'gregorian' : 'jalali',
                  digits: nextLang === 'en' ? 'en' : 'fa',
                });
              }}
              title="تغییر زبان (فارسی / English)"
              className="px-1.5 py-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 font-mono-tabular cursor-pointer"
            >
              {prefs.language === 'fa' ? 'FA' : 'EN'}
            </button>
            <button
              type="button"
              onClick={() =>
                void handleUpdatePrefs({
                  calendar: prefs.calendar === 'jalali' ? 'gregorian' : 'jalali',
                })
              }
              title="تقویم (شمسی / میلادی)"
              className="px-1.5 py-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
            >
              {prefs.calendar === 'jalali' ? 'شمسی' : 'Greg'}
            </button>
            <button
              type="button"
              onClick={() =>
                void handleUpdatePrefs({
                  timezone: prefs.timezone === 'UTC' ? 'Asia/Tehran' : 'UTC',
                })
              }
              title="منطقه زمانی (تهران / UTC)"
              className="px-1.5 py-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 font-mono-tabular cursor-pointer"
            >
              {prefs.timezone === 'UTC' ? 'UTC' : 'IRST'}
            </button>
            <button
              type="button"
              onClick={() =>
                void handleUpdatePrefs({
                  unitSystem: prefs.unitSystem === 'metric' ? 'imperial' : 'metric',
                })
              }
              title="واحد اندازه‌گیری"
              className="px-1.5 py-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 font-mono-tabular cursor-pointer"
            >
              {prefs.unitSystem === 'metric' ? 'SI' : 'Imp'}
            </button>
          </div>

          {currentUser ? (
            <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] whitespace-nowrap shrink-0">
              <span className="font-mono-tabular text-blue-700 dark:text-blue-400 font-semibold">
                {currentUser.username || currentUser.personnel_code}
              </span>
              <span className="text-slate-400">·</span>
              <span className="font-semibold text-slate-800 dark:text-slate-100">{currentUser.full_name}</span>
              {currentUser.role_title && (
                <span className="text-slate-500 dark:text-slate-400">· {currentUser.role_title}</span>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowLoginModal(true)}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              {hasAccounts ? 'ورود (لاگین)' : 'اولین ورود (توسعه‌دهنده)'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {darkMode ? 'تم روشن' : 'تم تیره'}
          </button>
          {currentUser && (
            <>
              <button
                type="button"
                onClick={() => setShowLoginModal(true)}
                className="hidden sm:inline-flex px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                تغییر کاربر
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-red-300 dark:border-red-900/70 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {tr(prefs.language, 'logout')}
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Layout: Sidebar + Viewport */}
      <div className="flex-1 flex min-h-0">
        {/* Sidebar Navigation (Invisible App: unauthorized modules never appear) */}
        <aside
          className={`${
            mobileMenuOpen ? 'fixed inset-y-0 right-0 z-40 w-64 shadow-xl' : 'hidden'
          } lg:static lg:block lg:w-64 shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between`}
        >
          <div className="space-y-1.5 overflow-y-auto">
            <div className="px-3 pb-2 text-[11px] font-medium text-slate-400 dark:text-slate-500">
              {prefs.language === 'en' ? 'Authorized Modules' : 'منوی اصلی سامانه'}
            </div>
            {NAV_ITEMS.filter((item) => canAccessModule(item.id)).map((item) => {
              const isOpen =
                item.id === 'main'
                  ? viewMode === 'main'
                  : viewMode === 'workspace' &&
                    visibleWindows.some((w) => w.formId === item.id && w.instanceId === activeInstanceId);

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'main') {
                      setViewMode('main');
                      setMobileMenuOpen(false);
                    } else {
                      openFormWindow(item.id);
                    }
                  }}
                  className={`w-full ${prefs.language === 'en' ? 'text-left' : 'text-right'} px-3 py-2.5 rounded-lg transition-colors cursor-pointer ${
                    isOpen
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="text-xs font-semibold">
                    {prefs.language === 'en'
                      ? item.labelEn
                      : item.id === 'personal_events' && currentUser?.full_name
                        ? `رویدادهای پرسنل ${currentUser.full_name}`
                        : item.label}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{item.short}</div>
                </button>
              );
            })}

            {!currentUser && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setShowLoginModal(true);
                }}
                className="w-full text-right px-3 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors cursor-pointer mt-2"
              >
                <div className="text-xs font-semibold">
                  {hasAccounts ? 'ورود به سامانه (لاگین)' : 'اولین ورود (توسعه‌دهنده)'}
                </div>
                <div className="text-[11px] text-blue-100 mt-0.5">احراز هویت و دسترسی به فرم‌ها</div>
              </button>
            )}
          </div>

          <div className="pt-4 mt-4 border-t border-slate-200 dark:border-slate-800 space-y-2 text-[11px] text-slate-500 dark:text-slate-400">
            <div className="flex items-center justify-between">
              <span>نسخه جاری</span>
              <span className="font-mono-tabular font-semibold text-slate-700 dark:text-slate-200">
                {currentVersion}
              </span>
            </div>
          </div>
        </aside>

        {/* Backdrop for mobile sidebar */}
        {mobileMenuOpen && (
          <div
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          />
        )}

        {/* Primary Content Area: Main Dashboard OR Multi-Window Standardized Workspace */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-6 overflow-y-auto">
          {viewMode === 'workspace' && visibleWindows.length > 0 ? (
            <div className="space-y-6">
              <div className="no-print flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {isSmallScreen
                    ? 'نمای تمام‌صفحه استاندارد موبایل/نمایشگر کوچک'
                    : `فضای کاری استاندارد · پنجره‌های فعال: ${visibleWindows.length} · حالت: ${
                        multiWindowLock ? 'چندپنجره‌ای' : 'تک‌پنجره‌ای خودکار'
                      }`}
                </div>
                <div className="flex items-center gap-2">
                  {!isSmallScreen && (
                    <button
                      type="button"
                      onClick={() => setMultiWindowLock((v) => !v)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                        multiWindowLock
                          ? 'border-blue-600 bg-blue-50 text-blue-800 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200'
                          : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {multiWindowLock ? 'حالت چندپنجره‌ای: روشن' : 'حالت چندپنجره‌ای: خاموش'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setViewMode('main')}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    بازگشت به صفحه اصلی
                  </button>
                </div>
              </div>

              {[...visibleWindows]
                .filter((w) => !isSmallScreen || w.instanceId === activeInstanceId)
                .sort((a, b) => (a.instanceId === activeInstanceId ? -1 : b.instanceId === activeInstanceId ? 1 : b.zIndex - a.zIndex))
                .map((win) => {
                  const st = windowStates[win.instanceId];
                  return (
                    <FormWindow
                      key={win.instanceId}
                      envelope={st?.envelope ?? null}
                      fallbackTitle={win.title}
                      fallbackSubtitle={win.subtitle}
                      isActive={win.instanceId === activeInstanceId}
                      isPinned={Boolean(win.pinned)}
                      isMaximized={Boolean(win.maximized)}
                      isSmallScreen={isSmallScreen}
                      isSaving={st?.isSaving ?? false}
                      saveFeedback={st?.feedback ?? null}
                      onFocus={() => focusWindow(win.instanceId)}
                      onMinimize={() => minimizeWindow(win.instanceId)}
                      onClose={() => closeWindow(win.instanceId)}
                      onTogglePin={() => togglePinWindow(win.instanceId)}
                      onToggleMaximize={() => toggleMaximizeWindow(win.instanceId)}
                      onSave={() => void triggerSave(win.instanceId)}
                      onCancel={() => triggerCancel(win.instanceId)}
                    >
                      {renderFormBody(win, st)}
                    </FormWindow>
                  );
                })}
            </div>
          ) : (
            <DashboardView
              data={dashboard}
              currentUser={currentUser}
              hasAccounts={hasAccounts}
              loading={dashLoading}
              error={dashError}
              prefs={prefs}
              onRefresh={() => void loadDashboard()}
              onOpenForm={openFormWindow}
              onOpenLogin={() => setShowLoginModal(true)}
            />
          )}
        </main>
      </div>

      {/* Bottom Taskbar for Open & Minimized (_) Windows */}
      <Taskbar
        windows={windows}
        activeInstanceId={activeInstanceId}
        isSmallScreen={isSmallScreen}
        multiWindowLock={multiWindowLock}
        onToggleMultiWindowLock={() => setMultiWindowLock((v) => !v)}
        onActivate={focusWindow}
        onRestoreOrToggle={focusWindow}
        onClose={closeWindow}
      />

      {/* Login / First-Run Developer Modal */}
      {showLoginModal && (
        <LoginGate
          hasAccounts={hasAccounts}
          darkMode={darkMode}
          onToggleTheme={() => setDarkMode((prev) => !prev)}
          onBackToMain={() => setShowLoginModal(false)}
          onAuthenticated={(user) => {
            setCurrentUser(user);
            setHasAccounts(true);
            setShowLoginModal(false);
            void refreshAuthStatus();
          }}
        />
      )}
    </div>
  );
}
