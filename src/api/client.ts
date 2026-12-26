import type {
  ActionTemplateItem,
  AssetNode,
  AssetResponsibility,
  AuthStatusResponse,
  BomCascadeResponse,
  ConsumedPartRef,
  DashboardData,
  DeveloperOverview,
  EmDispatchPreview,
  EmLog,
  EquipmentTypeItem,
  FormEnvelope,
  FormId,
  NotificationItem,
  OrgRole,
  OrgUnit,
  PartCategory,
  PersonnelMember,
  PmSchedule,
  RegistrationOptionsResponse,
  ShiftCodeItem,
  ShiftItem,
  ShiftRosterResponse,
  ShiftTypeItem,
  SparePart,
  WorkOrder,
  WorkReportItem,
} from '../types/pm';

// Optional in-memory fallback token alongside HttpOnly persistent cookie (pm_session)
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
  // ---------------- Auth & Registration ----------------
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
    role_id?: number | null;
    shift_id?: number | null;
    shift_code_id?: number | null;
    org_unit_id?: number | null;
    discipline_scope?: string;
    responsibilities?: string;
    requested_modules?: string[];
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

  logout(): Promise<{ ok: boolean }> {
    return requestJson('/api/auth/logout', { method: 'POST' });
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
      discipline_scope?: string;
      scoped_asset_ids?: number[];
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

  // ---------------- Developer-Exclusive Multi-Format Database Console ----------------
  getDeveloperOverview(): Promise<DeveloperOverview> {
    return requestJson('/api/developer/overview');
  },

  exportDeveloperPackage(scope: string, fmt: DbFormatKey, version: string): Promise<void> {
    const sp = new URLSearchParams({ scope, format: fmt });
    const ext = fmt;
    const prefix = scope === 'all' ? 'pm_full' : `pm_${scope}`;
    return this.downloadFile(`/api/developer/export?${sp.toString()}`, `${prefix}_v${version}.${ext}`);
  },

  importDeveloperPackage(
    scope: string,
    fmt: DbFormatKey | '',
    file: File,
  ): Promise<{ restored?: boolean; updated?: boolean; counts?: Record<string, number>; message?: string; backup_path?: string }> {
    const sp = new URLSearchParams({ scope, filename: file.name });
    if (fmt) sp.set('format', fmt);
    return uploadBinary(`/api/developer/import?${sp.toString()}`, file);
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

  getAssetsTree(): Promise<{ tree: AssetNode[]; flat: AssetNode[] }> {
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

  listWorkOrders(status = 'all'): Promise<{ items: WorkOrder[] }> {
    return requestJson(`/api/work-orders?status=${encodeURIComponent(status)}`);
  },

  createWorkOrder(payload: Record<string, unknown>): Promise<{ item: WorkOrder }> {
    return requestJson('/api/work-orders', {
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

  listInventory(lowStockOnly = false, search = ''): Promise<{ items: SparePart[] }> {
    const sp = new URLSearchParams();
    if (lowStockOnly) sp.set('low_stock', 'true');
    if (search) sp.set('search', search);
    return requestJson(`/api/inventory?${sp.toString()}`);
  },

  saveSparePart(payload: Record<string, unknown>): Promise<{ item: SparePart }> {
    return requestJson('/api/inventory', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  adjustStock(partId: number, delta: number): Promise<{ item: SparePart }> {
    return requestJson(`/api/inventory/${partId}/adjust`, {
      method: 'POST',
      body: JSON.stringify({ delta }),
    });
  },

  deleteSparePart(partId: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/inventory/${partId}`, {
      method: 'DELETE',
    });
  },

  // ---------------- EM Logs & Shift-Aware Auto-Dispatch ----------------
  listEmLogs(): Promise<{ items: EmLog[] }> {
    return requestJson('/api/em-logs');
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

  // ---------------- Organization Units, Roles, Shifts, Shift Engine, Personnel ----------------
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

  listResponsibilities(assetNodeId?: number, includeInherited = true): Promise<{ items: AssetResponsibility[] }> {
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
    responsibility_title: string;
    notes?: string;
  }): Promise<{ item: AssetResponsibility }> {
    return requestJson('/api/responsibilities', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteResponsibility(id: number): Promise<{ deleted: boolean }> {
    return requestJson(`/api/responsibilities/${id}`, { method: 'DELETE' });
  },
};
