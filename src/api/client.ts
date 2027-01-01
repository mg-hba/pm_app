import type {
  ActionTemplateItem,
  AdminAffairsSettings,
  ApiKeyItem,
  AppLogEntry,
  ApprovalChainStep,
  ArchiveListResponse,
  AssetLevelDefinition,
  AssetNode,
  AssetResponsibility,
  AssetResponsibilityRole,
  AttachmentItem,
  AuthStatusResponse,
  BomCascadeResponse,
  ClosureSettings,
  ConsumedPartRef,
  CustomFieldDefinition,
  DashboardData,
  DeveloperOverview,
  DocumentEditHistoryEntry,
  EmDispatchPreview,
  EmLog,
  EquipmentTypeItem,
  FormEnvelope,
  FormId,
  ImportValidationResult,
  LeaveSwapItem,
  LogGroupItem,
  MonthlyPersonnelSummary,
  MyAllRequestsResponse,
  NotificationItem,
  OrgRole,
  OrgUnit,
  OvertimeRecord,
  PartCategory,
  PartRequisitionItem,
  PermissionGroup,
  PermissionOverrideItem,
  PersonnelDossierItem,
  PersonnelMember,
  PmSchedule,
  PurchaseRequestItem,
  RegistrationOptionsResponse,
  ReplacementCandidate,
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
  WorkOrder,
  WorkReportItem,
} from '../types/pm';

let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const authHeader: Record<string, string> = inMemoryToken
    ? { Authorization: `Bearer ${inMemoryToken}` }
    : {};

  const res = await fetch(url, {
    credentials: 'include',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...authHeader,
      ...(options?.headers ?? {}),
    },
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;
  if (!res.ok) {
    const msg = (data && typeof data.error === 'string' && data.error) || `خطا در ارتباط با سرور (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

async function uploadBinary<T>(url: string, file: File): Promise<T> {
  const authHeader: Record<string, string> = inMemoryToken
    ? { Authorization: `Bearer ${inMemoryToken}` }
    : {};
  const buf = await file.arrayBuffer();
  const isJson = file.name.toLowerCase().endsWith('.json');

  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': isJson ? 'application/json; charset=utf-8' : 'application/octet-stream',
      ...authHeader,
    },
    body: buf,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;
  if (!res.ok) {
    const msg = (data && typeof data.error === 'string' && data.error) || `خطا در ارسال فایل (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export type DbFormatKey = 'db' | 'sql' | 'xlsx' | 'csv' | 'json';

export const api = {
  // ---------------- Auth, Quick Register, Firebase & Preferences ----------------
  getAuthStatus(): Promise<AuthStatusResponse> {
    return requestJson('/api/auth/status');
  },

  getRegistrationOptions(): Promise<RegistrationOptionsResponse> {
    return requestJson('/api/auth/registration-options');
  },

  bootstrapAdmin(payload: {
    first_name: string;
    last_name: string;
    personnel_code: string;
    username?: string;
    password: string;
    remember_me?: boolean;
  }): Promise<{ token: string; user: PersonnelMember }> {
    return requestJson('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  register(payload: {
    first_name: string;
    last_name: string;
    personnel_code: string;
    password: string;
    phone?: string;
  }): Promise<{ registered: boolean; approval_status: string; message: string }> {
    return requestJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  login(
    username: string,
    password: string,
    remember_me = true,
  ): Promise<{ token: string; user: PersonnelMember }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password, remember_me }),
    });
  },

  loginWithFirebase(idToken: string, rememberMe = true): Promise<{ token?: string; user?: PersonnelMember; registered?: boolean; message?: string }> {
    return requestJson('/api/auth/firebase', {
      method: 'POST',
      body: JSON.stringify({ idToken, remember_me: rememberMe }),
    });
  },

  updatePreferences(payload: {
    language?: 'fa' | 'en';
    calendar_system?: 'jalali' | 'gregorian';
    digit_locale?: 'fa' | 'en';
    unit_system?: 'metric' | 'imperial';
    timezone?: string;
  }): Promise<{ user: PersonnelMember }> {
    return requestJson('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/logout', { method: 'POST' });
  },

  changePassword(payload: {
    mode: 'current' | 'recovery_code';
    identifier: string;
    current_password?: string;
    recovery_code?: string;
    new_password: string;
  }): Promise<{ changed: boolean; message: string; username?: string }> {
    return requestJson('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  issueRecoveryCode(personId: number): Promise<{
    personnel_id: number;
    personnel_code: string;
    target_name: string;
    recovery_code: string;
    expires_at: string;
    expires_at_jalali: string;
  }> {
    return requestJson(`/api/personnel/${personId}/recovery-code`, {
      method: 'POST',
      body: '{}',
    });
  },

  approvePersonnel(
    personId: number,
    payload: {
      action: 'approve' | 'reject';
      role_id?: number | null;
      shift_id?: number | null;
      shift_code_id?: number | null;
      org_unit_id?: number | null;
      supervisor_id?: number | null;
      permission_group_id?: number | null;
      discipline_scope?: string;
      scoped_org_unit_ids?: number[];
      scoped_asset_ids?: number[];
      approval_chain?: ApprovalChainStep[];
      hide_parts_detail?: boolean;
      permissions?: {
        modules: string[];
        can_edit: boolean;
        can_delete: boolean;
        is_admin: boolean;
      };
    },
  ): Promise<{ item: PersonnelMember }> {
    return requestJson(`/api/personnel/${personId}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async downloadFile(url: string, fallbackFilename: string): Promise<void> {
    const authHeader: Record<string, string> = inMemoryToken
      ? { Authorization: `Bearer ${inMemoryToken}` }
      : {};
    const res = await fetch(url, { credentials: 'include', headers: authHeader });
    if (!res.ok) {
      let msg = `خطا در دریافت فایل (${res.status})`;
      try {
        const errJson = await res.json();
        if (errJson && typeof errJson.error === 'string') msg = errJson.error;
      } catch {
        // ignore parse error
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = fallbackFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objUrl);
  },

  // ---------------- Modular Export & Dry-Run Validated Import ----------------
  exportSectionPackage(section: string, fmt: DbFormatKey, version: string): Promise<void> {
    const sp = new URLSearchParams({ format: fmt });
    return this.downloadFile(`/api/export/${encodeURIComponent(section)}?${sp.toString()}`, `pm_${section}_v${version}.${fmt}`);
  },

  validateImportPackage(section: string, fmt: DbFormatKey | '', file: File): Promise<ImportValidationResult> {
    const sp = new URLSearchParams({ section, filename: file.name });
    if (fmt) sp.set('format', fmt);
    return uploadBinary(`/api/import/validate?${sp.toString()}`, file);
  },

  applyImportPackage(
    section: string,
    fmt: DbFormatKey | '',
    file: File,
  ): Promise<{ updated?: boolean; counts?: Record<string, number>; errors?: unknown[]; message?: string }> {
    const sp = new URLSearchParams({ section, filename: file.name });
    if (fmt) sp.set('format', fmt);
    return uploadBinary(`/api/import/apply?${sp.toString()}`, file);
  },

  // ---------------- Developer-Exclusive Multi-Format Console & Forensic Logs ----------------
  getDeveloperOverview(): Promise<DeveloperOverview> {
    return requestJson('/api/developer/overview');
  },

  listDeveloperLogs(params?: {
    level?: string;
    category?: string;
    search?: string;
    module?: string;
    username?: string;
    error_signature?: string;
    date_from?: string;
    date_to?: string;
    limit?: number;
  }): Promise<{ items: AppLogEntry[] }> {
    const sp = new URLSearchParams();
    if (params?.level) sp.set('level', params.level);
    if (params?.category) sp.set('category', params.category);
    if (params?.search) sp.set('search', params.search);
    if (params?.module) sp.set('module', params.module);
    if (params?.username) sp.set('username', params.username);
    if (params?.error_signature) sp.set('error_signature', params.error_signature);
    if (params?.date_from) sp.set('date_from', params.date_from);
    if (params?.date_to) sp.set('date_to', params.date_to);
    if (params?.limit) sp.set('limit', String(params.limit));
    return requestJson(`/api/developer/logs?${sp.toString()}`);
  },

  listDeveloperLogGroups(params?: {
    level?: string;
    category?: string;
    search?: string;
    module?: string;
    username?: string;
    date_from?: string;
    date_to?: string;
    limit?: number;
  }): Promise<{ groups: LogGroupItem[] }> {
    const sp = new URLSearchParams();
    if (params?.level) sp.set('level', params.level);
    if (params?.category) sp.set('category', params.category);
    if (params?.search) sp.set('search', params.search);
    if (params?.module) sp.set('module', params.module);
    if (params?.username) sp.set('username', params.username);
    if (params?.date_from) sp.set('date_from', params.date_from);
    if (params?.date_to) sp.set('date_to', params.date_to);
    if (params?.limit) sp.set('limit', String(params.limit));
    return requestJson(`/api/developer/logs/grouped?${sp.toString()}`);
  },

  exportDeveloperLogs(params: {
    format: 'json' | 'csv' | 'txt';
    scope?: 'single' | 'filtered' | 'all';
    log_id?: number;
    level?: string;
    category?: string;
    search?: string;
    module?: string;
    username?: string;
    error_signature?: string;
    date_from?: string;
    date_to?: string;
  }): Promise<void> {
    const sp = new URLSearchParams({
      format: params.format,
      scope: params.scope ?? (params.log_id ? 'single' : 'filtered'),
    });
    if (params.log_id) sp.set('log_id', String(params.log_id));
    if (params.level) sp.set('level', params.level);
    if (params.category) sp.set('category', params.category);
    if (params.search) sp.set('search', params.search);
    if (params.module) sp.set('module', params.module);
    if (params.username) sp.set('username', params.username);
    if (params.error_signature) sp.set('error_signature', params.error_signature);
    if (params.date_from) sp.set('date_from', params.date_from);
    if (params.date_to) sp.set('date_to', params.date_to);
    const name = params.log_id
      ? `pm_log_${params.log_id}.${params.format}`
      : `pm_logs_${params.scope ?? 'filtered'}.${params.format}`;
    return this.downloadFile(`/api/developer/logs/export?${sp.toString()}`, name);
  },

  clearDeveloperLogs(beforeDays = 0): Promise<{ deleted: number }> {
    return requestJson(`/api/developer/logs?before_days=${beforeDays}`, { method: 'DELETE' });
  },

  backupDeveloperNow(): Promise<{ ok: boolean; backups_dir: string; files: Array<{ filename: string; size_bytes: number }> }> {
    return requestJson('/api/developer/backup-now', { method: 'POST', body: '{}' });
  },

  migrateSqliteToPostgres(): Promise<{ migrated: boolean; counts?: Record<string, number>; message?: string }> {
    return requestJson('/api/developer/migrate-pg', { method: 'POST', body: '{}' });
  },

  exportDeveloperPackage(scope: string, fmt: DbFormatKey, version: string): Promise<void> {
    const sp = new URLSearchParams({ scope, format: fmt });
    const prefix = scope === 'all' ? 'pm_full' : `pm_${scope}`;
    return this.downloadFile(`/api/developer/export?${sp.toString()}`, `${prefix}_v${version}.${fmt}`);
  },

  validateDeveloperImport(scope: string, fmt: DbFormatKey | '', file: File): Promise<ImportValidationResult> {
    const sp = new URLSearchParams({ scope, filename: file.name });
    if (fmt) sp.set('format', fmt);
    return uploadBinary(`/api/developer/import/validate?${sp.toString()}`, file);
  },

  importDeveloperPackage(
    scope: string,
    fmt: DbFormatKey | '',
    file: File,
  ): Promise<{ restored?: boolean; updated?: boolean; counts?: Record<string, number>; errors?: unknown[]; message?: string }> {
    const sp = new URLSearchParams({ scope, filename: file.name });
    if (fmt) sp.set('format', fmt);
    return uploadBinary(`/api/developer/import/apply?${sp.toString()}`, file);
  },

  wipeDeveloperDatabase(
    scope: string,
    preserveDeveloper = true,
  ): Promise<{ wiped: boolean; scope: string; backup_file: string; cleared_tables: string[] }> {
    return requestJson('/api/developer/wipe', {
      method: 'POST',
      body: JSON.stringify({ scope, preserve_developer: preserveDeveloper }),
    });
  },

  // ---------------- Dashboard & Forms ----------------
  getDashboard(): Promise<DashboardData> {
    return requestJson<DashboardData>('/api/dashboard');
  },

  getForm<TBody = Record<string, unknown>>(
    formId: FormId,
    params?: Record<string, string | number | undefined>,
  ): Promise<FormEnvelope<TBody>> {
    const sp = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          sp.set(k, String(v));
        }
      });
    }
    const qs = sp.toString();
    return requestJson<FormEnvelope<TBody>>(`/api/forms/${formId}${qs ? `?${qs}` : ''}`);
  },

  // ---------------- User-Editable Asset Levels & Attachments ----------------
  listAssetLevels(): Promise<{ items: AssetLevelDefinition[] }> {
    return requestJson('/api/asset-levels');
  },

  saveAssetLevel(payload: Partial<AssetLevelDefinition> & { sync_existing_nodes?: boolean }): Promise<{ item: AssetLevelDefinition }> {
    return requestJson('/api/asset-levels', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  saveAllAssetLevels(items: Array<Partial<AssetLevelDefinition>>, syncExisting = true): Promise<{ items: AssetLevelDefinition[] }> {
    return requestJson('/api/asset-levels', {
      method: 'PUT',
      body: JSON.stringify({ items, sync_existing: syncExisting }),
    });
  },

  deleteAssetLevel(levelNumber: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/asset-levels/${levelNumber}`, { method: 'DELETE' });
  },

  listAttachments(entityType: string, entityId?: number): Promise<{ items: AttachmentItem[] }> {
    const sp = new URLSearchParams({ entity_type: entityType });
    if (entityId !== undefined) sp.set('entity_id', String(entityId));
    return requestJson(`/api/attachments?${sp.toString()}`);
  },

  uploadAttachment(entityType: string, entityId: number, file: File): Promise<{ item: AttachmentItem }> {
    const sp = new URLSearchParams({
      entity_type: entityType,
      entity_id: String(entityId),
      filename: file.name,
      mime_type: file.type || 'application/octet-stream',
    });
    return uploadBinary(`/api/attachments?${sp.toString()}`, file);
  },

  deleteAttachment(attId: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/attachments/${attId}`, { method: 'DELETE' });
  },

  // ---------------- Assets & Equipment Types ----------------
  listEquipmentTypes(): Promise<{ items: EquipmentTypeItem[] }> {
    return requestJson('/api/equipment-types');
  },

  addEquipmentType(name: string, description = ''): Promise<{ item: EquipmentTypeItem }> {
    return requestJson('/api/equipment-types', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    });
  },

  getAssetsTree(): Promise<{ tree: AssetNode[]; flat: AssetNode[]; levels: AssetLevelDefinition[] }> {
    return requestJson('/api/assets/tree');
  },

  createAssetNode(
    payload: Partial<AssetNode> & {
      register_in_inventory?: boolean;
      initial_stock?: number;
      min_stock?: number;
      location?: string;
    },
  ): Promise<{ node: AssetNode }> {
    return requestJson('/api/assets/node', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAssetNode(id: number, payload: Partial<AssetNode>): Promise<{ node: AssetNode }> {
    return requestJson(`/api/assets/node/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteAssetNode(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/assets/node/${id}`, {
      method: 'DELETE',
    });
  },

  // ---------------- BOM ----------------
  filterBom(params: Record<string, string | number | undefined>): Promise<BomCascadeResponse> {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        sp.set(k, String(v));
      }
    });
    return requestJson(`/api/bom/filter?${sp.toString()}`);
  },

  getBomCsvUrl(params: Record<string, string | number | undefined>): string {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        sp.set(k, String(v));
      }
    });
    return `/api/bom/export?${sp.toString()}`;
  },

  // ---------------- Action Templates, PM & Work Orders ----------------
  listActionTemplates(equipmentType?: string): Promise<{ items: ActionTemplateItem[] }> {
    const qs = equipmentType ? `?equipment_type=${encodeURIComponent(equipmentType)}` : '';
    return requestJson(`/api/action-templates${qs}`);
  },

  createActionTemplate(payload: {
    equipment_type: string;
    title: string;
    default_minutes?: number;
    notes?: string;
  }): Promise<{ item: ActionTemplateItem }> {
    return requestJson('/api/action-templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteActionTemplate(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/action-templates/${id}`, { method: 'DELETE' });
  },

  listWorkOrders(status = 'all', includeArchived = false): Promise<{ items: WorkOrder[] }> {
    const sp = new URLSearchParams({ status });
    if (includeArchived) sp.set('include_archived', 'true');
    return requestJson(`/api/work-orders?${sp.toString()}`);
  },

  createWorkOrder(payload: Record<string, unknown>): Promise<{ item: WorkOrder }> {
    return requestJson('/api/work-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateWorkOrder(id: number, payload: Record<string, unknown>): Promise<{ item: WorkOrder }> {
    return requestJson(`/api/work-orders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  logWorkOrderProgress(
    id: number,
    payload: { note?: string; hours_spent?: number; selected_actions?: string[]; consumed_parts?: ConsumedPartRef[] },
  ): Promise<{ item: WorkOrder }> {
    return requestJson(`/api/work-orders/${id}/progress`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  submitWorkOrderClosure(id: number, payload?: Record<string, unknown>): Promise<{ item: WorkOrder }> {
    return requestJson(`/api/work-orders/${id}/submit-closure`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  reviewWorkOrderClosure(
    id: number,
    decision: 'approve' | 'reject',
    notes = '',
  ): Promise<{ item: WorkOrder }> {
    return requestJson(`/api/work-orders/${id}/review-closure`, {
      method: 'POST',
      body: JSON.stringify({ decision, notes }),
    });
  },

  getClosureSettings(): Promise<{ settings: ClosureSettings }> {
    return requestJson('/api/closure/settings');
  },

  saveClosureSettings(payload: Partial<ClosureSettings>): Promise<{ settings: ClosureSettings }> {
    return requestJson('/api/closure/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateWorkOrderStatus(id: number, status: string): Promise<{ item: WorkOrder }> {
    return requestJson(`/api/work-orders/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  listPmSchedules(): Promise<{ items: PmSchedule[] }> {
    return requestJson('/api/pm-schedules');
  },

  createPmSchedule(payload: Record<string, unknown>): Promise<{ item: PmSchedule }> {
    return requestJson('/api/pm-schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ---------------- Spare Parts Inventory & Categories ----------------
  listPartCategories(): Promise<{ items: PartCategory[] }> {
    return requestJson('/api/part-categories');
  },

  addPartCategory(name: string, description = ''): Promise<{ item: PartCategory }> {
    return requestJson('/api/part-categories', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    });
  },

  listInventory(lowStockOnly = false, search = '', forWarehouse = false): Promise<{ items: SparePart[] }> {
    const sp = new URLSearchParams();
    if (lowStockOnly) sp.set('low_stock', 'true');
    if (search) sp.set('search', search);
    if (forWarehouse) sp.set('for_warehouse', 'true');
    return requestJson(`/api/inventory?${sp.toString()}`);
  },

  saveSparePart(payload: Record<string, unknown>): Promise<{ item: SparePart }> {
    return requestJson('/api/inventory', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  adjustStock(
    partId: number,
    delta: number,
    meta?: { reason?: string; doc_type?: string; reference_code?: string },
  ): Promise<{ item: SparePart }> {
    return requestJson(`/api/inventory/${partId}/adjust`, {
      method: 'POST',
      body: JSON.stringify({ delta, ...(meta ?? {}) }),
    });
  },

  deleteSparePart(partId: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/inventory/${partId}`, {
      method: 'DELETE',
    });
  },

  // ---------------- Storekeeper, Warehouse Docs, Audits, Requisitions & Purchase Requests ----------------
  listWarehouseDocuments(
    docTypeOrParams?:
      | string
      | {
          doc_type?: string;
          search?: string;
          part_code?: string;
          part_name?: string;
          org_unit?: string;
          asset_query?: string;
        },
  ): Promise<{ items: WarehouseDocumentItem[] }> {
    const sp = new URLSearchParams();
    if (typeof docTypeOrParams === 'string') {
      if (docTypeOrParams && docTypeOrParams !== 'all') sp.set('doc_type', docTypeOrParams);
    } else if (docTypeOrParams) {
      if (docTypeOrParams.doc_type && docTypeOrParams.doc_type !== 'all') sp.set('doc_type', docTypeOrParams.doc_type);
      if (docTypeOrParams.search) sp.set('search', docTypeOrParams.search);
      if (docTypeOrParams.part_code) sp.set('part_code', docTypeOrParams.part_code);
      if (docTypeOrParams.part_name) sp.set('part_name', docTypeOrParams.part_name);
      if (docTypeOrParams.org_unit) sp.set('org_unit', docTypeOrParams.org_unit);
      if (docTypeOrParams.asset_query) sp.set('asset_query', docTypeOrParams.asset_query);
    }
    const qs = sp.toString();
    return requestJson(`/api/warehouse/documents${qs ? `?${qs}` : ''}`);
  },

  createWarehouseDocument(payload: {
    doc_type: 'receipt' | 'issue' | 'adjust';
    title?: string;
    notes?: string;
    doc_date?: string;
    doc_number?: string;
    spare_part_id?: number;
    qty_delta?: number;
    items?: Array<{ spare_part_id: number; qty_delta: number; unit_cost?: number; notes?: string }>;
  }): Promise<{ item: WarehouseDocumentItem }> {
    return requestJson('/api/warehouse/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listWarehouseAudits(): Promise<{ items: WarehouseAuditItem[] }> {
    return requestJson('/api/warehouse/audits');
  },

  createWarehouseAudit(payload: {
    title: string;
    notes?: string;
    apply_adjustments: boolean;
    audited_at?: string;
    items: Array<{ spare_part_id: number; counted_qty: number; reason?: string }>;
  }): Promise<{ item: WarehouseAuditItem }> {
    return requestJson('/api/warehouse/audits', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getStorekeeperSettings(): Promise<{ settings: StorekeeperSettings }> {
    return requestJson('/api/storekeeper/settings');
  },

  saveStorekeeperSettings(payload: Partial<StorekeeperSettings>): Promise<{ settings: StorekeeperSettings }> {
    return requestJson('/api/storekeeper/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listPartRequisitions(params?: {
    work_order_id?: number;
    status?: string;
    for_storekeeper?: boolean;
    part_code?: string;
    part_name?: string;
    org_unit?: string;
    asset_query?: string;
  }): Promise<{ items: PartRequisitionItem[] }> {
    const sp = new URLSearchParams();
    if (params?.work_order_id) sp.set('work_order_id', String(params.work_order_id));
    if (params?.status) sp.set('status', params.status);
    if (params?.for_storekeeper) sp.set('for_storekeeper', 'true');
    if (params?.part_code) sp.set('part_code', params.part_code);
    if (params?.part_name) sp.set('part_name', params.part_name);
    if (params?.org_unit) sp.set('org_unit', params.org_unit);
    if (params?.asset_query) sp.set('asset_query', params.asset_query);
    const qs = sp.toString();
    return requestJson(`/api/part-requisitions${qs ? `?${qs}` : ''}`);
  },

  createPartRequisition(payload: {
    asset_node_id: number;
    spare_part_id: number;
    requested_qty: number;
    work_order_id?: number | null;
    em_log_id?: number | null;
    priority?: string;
    notes?: string;
    approval_chain?: ApprovalChainStep[];
  }): Promise<{ item: PartRequisitionItem }> {
    return requestJson('/api/part-requisitions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reviewPartRequisition(reqId: number, decision: 'approve' | 'reject', notes = ''): Promise<{ item: PartRequisitionItem }> {
    return requestJson(`/api/part-requisitions/${reqId}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision, notes }),
    });
  },

  deliverPartRequisition(reqId: number, payload: { delivered_qty?: number; notes?: string }): Promise<{ item: PartRequisitionItem }> {
    return requestJson(`/api/part-requisitions/${reqId}/deliver`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listPurchaseRequests(params?: {
    status?: string;
    for_storekeeper?: boolean;
    part_code?: string;
    part_name?: string;
    org_unit?: string;
    asset_query?: string;
  }): Promise<{ items: PurchaseRequestItem[] }> {
    const sp = new URLSearchParams();
    if (params?.status) sp.set('status', params.status);
    if (params?.for_storekeeper) sp.set('for_storekeeper', 'true');
    if (params?.part_code) sp.set('part_code', params.part_code);
    if (params?.part_name) sp.set('part_name', params.part_name);
    if (params?.org_unit) sp.set('org_unit', params.org_unit);
    if (params?.asset_query) sp.set('asset_query', params.asset_query);
    const qs = sp.toString();
    return requestJson(`/api/purchase-requests${qs ? `?${qs}` : ''}`);
  },

  createPurchaseRequest(payload: {
    spare_part_id?: number | null;
    part_code?: string;
    part_name: string;
    category?: string;
    unit?: string;
    requested_qty: number;
    estimated_unit_cost?: number;
    vendor_name?: string;
    asset_node_id?: number | null;
    part_requisition_id?: number | null;
    urgency?: string;
    justification?: string;
    approval_chain?: ApprovalChainStep[];
  }): Promise<{ item: PurchaseRequestItem }> {
    return requestJson('/api/purchase-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reviewPurchaseRequest(prId: number, decision: 'approve' | 'reject', notes = ''): Promise<{ item: PurchaseRequestItem }> {
    return requestJson(`/api/purchase-requests/${prId}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision, notes }),
    });
  },

  receivePurchaseRequest(
    prId: number,
    payload: { received_qty?: number; asset_node_id?: number | null; category?: string; location?: string; notes?: string; unit_cost?: number },
  ): Promise<{ item: PurchaseRequestItem }> {
    return requestJson(`/api/purchase-requests/${prId}/receive`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ---------------- EM Logs & Shift-Aware Auto-Dispatch ----------------
  listEmLogs(includeArchived = false): Promise<{ items: EmLog[] }> {
    return requestJson(`/api/em-logs${includeArchived ? '?include_archived=true' : ''}`);
  },

  previewEmDispatch(
    assetNodeId: number,
    disciplines: string[],
    startedAt?: string,
  ): Promise<EmDispatchPreview> {
    return requestJson('/api/em-logs/dispatch-preview', {
      method: 'POST',
      body: JSON.stringify({
        asset_node_id: assetNodeId,
        disciplines,
        started_at: startedAt,
      }),
    });
  },

  createEmLog(payload: Record<string, unknown>): Promise<{ item: EmLog & { notifications_sent?: number; upper_manager_ids?: number[] } }> {
    return requestJson('/api/em-logs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateEmLog(id: number, payload: Record<string, unknown>): Promise<{ item: EmLog }> {
    return requestJson(`/api/em-logs/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  logEmProgress(
    id: number,
    payload: { note?: string; hours_spent?: number },
  ): Promise<{ item: EmLog }> {
    return requestJson(`/api/em-logs/${id}/progress`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reviewEmClosure(
    id: number,
    decision: 'approve' | 'reject',
    notes = '',
  ): Promise<{ item: EmLog }> {
    return requestJson(`/api/em-logs/${id}/review-closure`, {
      method: 'POST',
      body: JSON.stringify({ decision, notes }),
    });
  },

  resolveEmLog(
    emId: number,
    payloadOrAction:
      | string
      | {
          action_taken: string;
          root_cause?: string;
          ended_at?: string;
          work_hours?: number;
          work_started_at?: string;
          consumed_parts?: ConsumedPartRef[];
          notes?: string;
          resolved_by_id?: number;
          resolved_by_name?: string;
          closure_chain?: unknown[];
          bypass_closure_chain?: boolean;
        },
    endedAt?: string,
  ): Promise<{ item: EmLog }> {
    const body =
      typeof payloadOrAction === 'string'
        ? { action_taken: payloadOrAction, ended_at: endedAt }
        : payloadOrAction;
    return requestJson(`/api/em-logs/${emId}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  // ---------------- Work Reports & Notifications ----------------
  listWorkReports(reportType = 'all'): Promise<{ items: WorkReportItem[] }> {
    return requestJson(`/api/work-reports?report_type=${encodeURIComponent(reportType)}`);
  },

  createWorkReport(payload: Record<string, unknown>): Promise<{ item: WorkReportItem }> {
    return requestJson('/api/work-reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listNotifications(unreadOnly = false): Promise<{ items: NotificationItem[]; unread_count: number }> {
    return requestJson(`/api/notifications${unreadOnly ? '?unread_only=true' : ''}`);
  },

  markNotificationsRead(ids?: number[]): Promise<{ unread_count: number }> {
    return requestJson('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify(ids ? { ids } : {}),
    });
  },

  // ---------------- Organization, Shifts, Leave/Swap, Granular RBAC, Personnel ----------------
  listOrgUnits(): Promise<{ tree: OrgUnit[]; flat: OrgUnit[]; divisions: string[] }> {
    return requestJson('/api/org-units');
  },

  saveOrgUnit(payload: Partial<OrgUnit>): Promise<{ item: OrgUnit }> {
    return requestJson('/api/org-units', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteOrgUnit(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/org-units/${id}`, { method: 'DELETE' });
  },

  listRoles(): Promise<{ items: OrgRole[] }> {
    return requestJson('/api/roles');
  },

  saveRole(payload: Partial<OrgRole>): Promise<{ item: OrgRole }> {
    return requestJson('/api/roles', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteRole(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/roles/${id}`, { method: 'DELETE' });
  },

  listShifts(): Promise<{ items: ShiftItem[] }> {
    return requestJson('/api/shifts');
  },

  saveShift(payload: Partial<ShiftItem>): Promise<{ item: ShiftItem }> {
    return requestJson('/api/shifts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteShift(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/shifts/${id}`, { method: 'DELETE' });
  },

  listShiftTypes(): Promise<{ items: ShiftTypeItem[] }> {
    return requestJson('/api/shift-types');
  },

  saveShiftType(payload: Record<string, unknown>): Promise<{ item: ShiftTypeItem }> {
    return requestJson('/api/shift-types', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteShiftType(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/shift-types/${id}`, { method: 'DELETE' });
  },

  listShiftCodes(): Promise<{ items: ShiftCodeItem[] }> {
    return requestJson('/api/shift-codes');
  },

  calculateShiftRoster(params?: {
    date?: string;
    time?: string;
    days?: number;
    org_unit_id?: number | string;
  }): Promise<ShiftRosterResponse> {
    const sp = new URLSearchParams();
    if (params?.date) sp.set('date', params.date);
    if (params?.time) sp.set('time', params.time);
    if (params?.days) sp.set('days', String(params.days));
    if (params?.org_unit_id) sp.set('org_unit_id', String(params.org_unit_id));
    return requestJson(`/api/shifts/roster?${sp.toString()}`);
  },

  listLeaveSwaps(personnelId?: number): Promise<{ items: LeaveSwapItem[] }> {
    const qs = personnelId ? `?personnel_id=${personnelId}` : '';
    return requestJson(`/api/leave-swaps${qs}`);
  },

  getReplacementCandidates(personnelId?: number): Promise<{ items: ReplacementCandidate[] }> {
    const qs = personnelId ? `?personnel_id=${personnelId}` : '';
    return requestJson(`/api/leave-swaps/replacement-candidates${qs}`);
  },

  saveLeaveSwap(payload: Partial<LeaveSwapItem>): Promise<{ item: LeaveSwapItem }> {
    return requestJson('/api/leave-swaps', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateLeaveSwapStatus(id: number, status: 'approved' | 'rejected' | 'pending'): Promise<{ item: LeaveSwapItem }> {
    return requestJson(`/api/leave-swaps/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  deleteLeaveSwap(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/leave-swaps/${id}`, { method: 'DELETE' });
  },

  // ---------------- Overtime & Monthly HR Summary / Exports ----------------
  listOvertime(params?: {
    personnel_id?: number;
    status?: string;
    date_from?: string;
    date_to?: string;
  }): Promise<{ items: OvertimeRecord[] }> {
    const sp = new URLSearchParams();
    if (params?.personnel_id) sp.set('personnel_id', String(params.personnel_id));
    if (params?.status) sp.set('status', params.status);
    if (params?.date_from) sp.set('date_from', params.date_from);
    if (params?.date_to) sp.set('date_to', params.date_to);
    const qs = sp.toString();
    return requestJson(`/api/overtime${qs ? `?${qs}` : ''}`);
  },

  createOvertime(payload: Record<string, unknown>): Promise<{ item: OvertimeRecord }> {
    return requestJson('/api/overtime', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateOvertimeStatus(
    id: number,
    status: 'approved' | 'rejected' | 'pending',
    reviewNotes = '',
  ): Promise<{ item: OvertimeRecord }> {
    return requestJson(`/api/overtime/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, review_notes: reviewNotes }),
    });
  },

  deleteOvertime(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/overtime/${id}`, { method: 'DELETE' });
  },

  getMonthlyPersonalSummary(params?: {
    personnel_id?: number;
    year?: number;
    month?: number;
  }): Promise<MonthlyPersonnelSummary> {
    const sp = new URLSearchParams();
    if (params?.personnel_id) sp.set('personnel_id', String(params.personnel_id));
    if (params?.year) sp.set('year', String(params.year));
    if (params?.month) sp.set('month', String(params.month));
    const qs = sp.toString();
    return requestJson(`/api/personal-events/monthly-summary${qs ? `?${qs}` : ''}`);
  },

  getMyAllRequests(): Promise<MyAllRequestsResponse> {
    return requestJson('/api/personal-events/my-requests');
  },

  getArchiveRecords(params?: {
    category?: string;
    action_type?: string;
    search?: string;
    date_from?: string;
    date_to?: string;
    limit?: number;
  }): Promise<ArchiveListResponse> {
    const sp = new URLSearchParams();
    if (params?.category) sp.set('category', params.category);
    if (params?.action_type) sp.set('action_type', params.action_type);
    if (params?.search) sp.set('search', params.search);
    if (params?.date_from) sp.set('date_from', params.date_from);
    if (params?.date_to) sp.set('date_to', params.date_to);
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return requestJson(`/api/archive${qs ? `?${qs}` : ''}`);
  },

  getEditHistory(
    entityType: 'work_order' | 'em_log' | string,
    entityId: number,
  ): Promise<{ items: DocumentEditHistoryEntry[] }> {
    const sp = new URLSearchParams({
      entity_type: entityType,
      entity_id: String(entityId),
    });
    return requestJson(`/api/edit-history?${sp.toString()}`);
  },

  exportPersonalEventsReport(params: {
    format: 'xlsx' | 'csv';
    personnel_id?: number;
    year?: number;
    month?: number;
  }): Promise<void> {
    const sp = new URLSearchParams({ format: params.format });
    if (params.personnel_id) sp.set('personnel_id', String(params.personnel_id));
    if (params.year) sp.set('year', String(params.year));
    if (params.month) sp.set('month', String(params.month));
    const ym = params.year && params.month ? `${params.year}_${String(params.month).padStart(2, '0')}` : 'monthly';
    return this.downloadFile(
      `/api/personal-events/export?${sp.toString()}`,
      `pm_personal_events_${ym}.${params.format}`,
    );
  },

  listPermissionOverrides(personnelId: number): Promise<{
    items: PermissionOverrideItem[];
    active_sessions: Array<{ session_token_hash: string; session_prefix: string; created_at: string; expires_at: string }>;
  }> {
    return requestJson(`/api/permissions/overrides?personnel_id=${personnelId}`);
  },

  savePermissionOverrides(payload: {
    personnel_id: number;
    session_token_hash?: string;
    overrides: PermissionOverrideItem[];
  }): Promise<{ items: PermissionOverrideItem[] }> {
    return requestJson('/api/permissions/overrides', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listPermissionGroups(): Promise<{ items: PermissionGroup[] }> {
    return requestJson('/api/permission-groups');
  },

  savePermissionGroup(payload: Partial<PermissionGroup>): Promise<{ item: PermissionGroup }> {
    return requestJson('/api/permission-groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  applyPermissionGroup(
    groupId: number,
    payload: { personnel_ids?: number[]; role_id?: number | null; org_unit_id?: number | null },
  ): Promise<{ group_id: number; applied_count: number; applied_ids: number[] }> {
    return requestJson(`/api/permission-groups/${groupId}/apply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deletePermissionGroup(groupId: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/permission-groups/${groupId}`, { method: 'DELETE' });
  },

  listPersonnelDossiers(): Promise<{ items: PersonnelDossierItem[] }> {
    return requestJson('/api/admin-affairs/dossiers');
  },

  savePersonnelDossier(payload: Partial<PersonnelDossierItem>): Promise<{ item: PersonnelDossierItem }> {
    return requestJson('/api/admin-affairs/dossiers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getAdminAffairsSettings(): Promise<{ settings: AdminAffairsSettings }> {
    return requestJson('/api/admin-affairs/settings');
  },

  saveAdminAffairsSettings(payload: Partial<AdminAffairsSettings>): Promise<{ settings: AdminAffairsSettings }> {
    return requestJson('/api/admin-affairs/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listPersonnel(): Promise<{ items: PersonnelMember[] }> {
    return requestJson('/api/personnel');
  },

  savePersonnel(payload: Record<string, unknown>): Promise<{ item: PersonnelMember }> {
    return requestJson('/api/personnel', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deletePersonnel(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/personnel/${id}`, { method: 'DELETE' });
  },

  listResponsibilities(
    assetNodeId?: number,
    includeInherited = true,
  ): Promise<{ items: AssetResponsibility[]; roles?: AssetResponsibilityRole[] }> {
    const sp = new URLSearchParams();
    if (assetNodeId !== undefined && assetNodeId !== null) {
      sp.set('asset_node_id', String(assetNodeId));
    }
    sp.set('include_inherited', includeInherited ? 'true' : 'false');
    return requestJson(`/api/responsibilities?${sp.toString()}`);
  },

  addResponsibility(payload: {
    asset_node_id: number;
    personnel_id: number;
    responsibility_role?: string;
    responsibility_title?: string;
    notes?: string;
  }): Promise<{ item: AssetResponsibility }> {
    return requestJson('/api/responsibilities', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  batchAssignResponsibilities(payload: {
    asset_node_ids: number[];
    personnel_ids: number[];
    responsibility_role?: string;
    responsibility_title?: string;
    notes?: string;
    include_descendants?: boolean;
  }): Promise<{ linked_count: number; asset_count: number; personnel_count: number; items: AssetResponsibility[] }> {
    return requestJson('/api/responsibilities/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteResponsibility(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/responsibilities/${id}`, { method: 'DELETE' });
  },

  // ---------------- Integrations (Custom Fields, Webhooks, API Keys) ----------------
  listCustomFields(entityType?: string): Promise<{ items: CustomFieldDefinition[] }> {
    const qs = entityType ? `?entity_type=${encodeURIComponent(entityType)}` : '';
    return requestJson(`/api/integrations/custom-fields${qs}`);
  },

  saveCustomField(payload: Record<string, unknown>): Promise<{ item: CustomFieldDefinition }> {
    return requestJson('/api/integrations/custom-fields', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteCustomField(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/integrations/custom-fields/${id}`, { method: 'DELETE' });
  },

  listWebhooks(): Promise<{ items: WebhookItem[] }> {
    return requestJson('/api/integrations/webhooks');
  },

  saveWebhook(payload: Record<string, unknown>): Promise<{ item: WebhookItem }> {
    return requestJson('/api/integrations/webhooks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  testWebhook(id: number): Promise<{ delivery: WebhookDeliveryItem }> {
    return requestJson(`/api/integrations/webhooks/${id}/test`, { method: 'POST', body: '{}' });
  },

  deleteWebhook(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/integrations/webhooks/${id}`, { method: 'DELETE' });
  },

  listWebhookDeliveries(webhookId?: number): Promise<{ items: WebhookDeliveryItem[] }> {
    const qs = webhookId ? `?webhook_id=${webhookId}` : '';
    return requestJson(`/api/integrations/deliveries${qs}`);
  },

  listApiKeys(): Promise<{ items: ApiKeyItem[] }> {
    return requestJson('/api/integrations/api-keys');
  },

  createApiKey(name: string, scopes: string[]): Promise<{ item: ApiKeyItem }> {
    return requestJson('/api/integrations/api-keys', {
      method: 'POST',
      body: JSON.stringify({ name, scopes }),
    });
  },

  toggleApiKey(id: number, isActive: boolean): Promise<{ updated: boolean }> {
    return requestJson(`/api/integrations/api-keys/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: isActive }),
    });
  },

  deleteApiKey(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/integrations/api-keys/${id}`, { method: 'DELETE' });
  },
};
