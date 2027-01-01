export type FormId =
  | 'assets_tree'
  | 'bom_extractor'
  | 'work_orders'
  | 'spare_parts'
  | 'storekeeper'
  | 'em_logs'
  | 'work_reports'
  | 'personal_events'
  | 'admin_affairs'
  | 'personnel_org'
  | 'archive'
  | 'integrations'
  | 'guide'
  | 'versions_changelog'
  | 'developer';

export type AssetStatus = 'operational' | 'maintenance_due' | 'breakdown';

export type PermissionAction = 'view' | 'create' | 'edit' | 'delete' | 'export' | 'import' | 'approve';

export interface AssetLevelDefinition {
  id: number;
  level_number: number;
  level?: number;
  name_fa: string;
  name_en: string;
  label?: string;
  code_prefix: string;
  is_workshop: number | boolean;
  description: string;
}

export interface AttachmentItem {
  id: number;
  entity_type: string;
  entity_id: number;
  storage_backend: 'disk' | 's3';
  object_key: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  uploaded_by?: number | null;
  uploaded_by_name?: string;
  created_at: string;
  download_url: string;
}

export interface CustomFieldDefinition {
  id: number;
  entity_type: string;
  field_key: string;
  label_fa: string;
  label_en: string;
  field_type: 'text' | 'number' | 'date' | 'select' | 'boolean';
  options: string[];
  is_required: number;
  sort_order: number;
}

export interface WebhookItem {
  id: number;
  name: string;
  target_url: string;
  event_type: string;
  has_secret: boolean;
  headers: Record<string, string>;
  field_mapping: Record<string, string>;
  is_active: number | boolean;
  created_at: string;
}

export interface WebhookDeliveryItem {
  id: number;
  webhook_id: number;
  webhook_name?: string;
  event_type: string;
  payload_json: string;
  response_status: number;
  response_body: string;
  success: number;
  delivered_at: string;
}

export interface ApiKeyItem {
  id: number;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_by_name?: string;
  is_active: number;
  last_used_at?: string;
  created_at: string;
  plaintext_token?: string;
}

export interface AppLogEntry {
  id: number;
  level: string;
  category: string;
  module: string;
  file_path: string;
  line_number: number;
  function_name: string;
  message: string;
  traceback_text: string;
  user_id: number | null;
  username?: string;
  action_name?: string;
  error_signature?: string;
  client_context?: string;
  session_prefix: string;
  request_method: string;
  request_path: string;
  params: Record<string, unknown>;
  environment: string;
  created_at: string;
}

export interface LogGroupItem {
  error_signature: string;
  level: string;
  category: string;
  module: string;
  file_path: string;
  line_number: number;
  function_name: string;
  action_name: string;
  sample_message: string;
  occurrences: number;
  first_seen: string;
  last_seen: string;
  affected_users: string[];
}

export interface ImportValidationResult {
  valid: boolean;
  format: string;
  section: string;
  summary: {
    tables: Record<string, { total: number; insert: number; update: number; errors: number }>;
    total_insert: number;
    total_update: number;
    total_errors: number;
  };
  errors: Array<{
    table: string;
    row: number;
    field: string;
    message: string;
  }>;
}

export interface EquipmentTypeItem {
  id: number;
  name: string;
  description: string;
}

export interface ActionTemplateItem {
  id: number;
  equipment_type: string;
  title: string;
  default_minutes: number;
  notes: string;
}

export interface AssetNode {
  id: number;
  parent_id: number | null;
  level: number;
  level_label: string;
  name: string;
  code: string;
  category: string;
  equipment_type: string;
  status: AssetStatus;
  manufacturer: string;
  model_no: string;
  serial_no: string;
  quantity_in_parent: number;
  unit: string;
  specs: string;
  linked_forms: string[];
  custom_fields?: Record<string, unknown>;
  spare_part_id?: number | null;
  spare_part_code?: string | null;
  stock_quantity?: number | null;
  stock_min?: number | null;
  assigned_staff_count?: number;
  children?: AssetNode[];
  path_labels?: string[];
  full_path?: string;
  child_count?: number;
}

export interface SparePart {
  id: number;
  asset_node_id: number | null;
  asset_node_name?: string | null;
  asset_node_code?: string | null;
  part_code: string;
  name: string;
  category: string;
  unit: string;
  quantity: number;
  min_stock: number;
  location: string;
  unit_cost: number;
  notes: string;
  custom_fields?: Record<string, unknown>;
  updated_at: string;
  is_low_stock: boolean;
}

export interface ConsumedPartRef {
  part_id: number;
  part_code: string;
  part_name: string;
  qty: number;
  req_number?: string;
  doc_number?: string;
  delivered_via_requisition?: boolean;
  already_deducted?: boolean;
}

export interface PmSchedule {
  id: number;
  asset_node_id: number;
  asset_name: string;
  asset_code: string;
  equipment_type?: string;
  title: string;
  frequency_type: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'runtime_hours';
  interval_value: number;
  checklist_items: string[];
  estimated_minutes: number;
  assigned_to: string;
  next_due_date: string;
  is_active: number;
}

export interface ProgressNoteEntry {
  actor_id?: number | null;
  actor_name: string;
  note: string;
  hours_spent: number;
  created_at: string;
  created_at_jalali?: string;
}

export interface ClosureChainStage {
  order: number;
  stage_title: string;
  approver_mode:
    | 'creator_supervisor'
    | 'resolver_supervisor'
    | 'pm_manager'
    | 'direct_supervisor'
    | 'unit_manager'
    | 'upper_manager'
    | 'role'
    | 'person';
  role_id?: number | null;
  approver_id?: number | null;
}

export interface ClosureStepInstance extends ClosureChainStage {
  candidate_approver_ids: number[];
  candidate_names: string[];
  status: 'pending' | 'approved' | 'rejected';
  actor_id?: number | null;
  actor_name?: string;
  acted_at?: string;
  notes?: string;
}

export interface ClosureSettings {
  closure_approval_enabled: boolean;
  default_closure_chain: ClosureChainStage[];
}

export interface DocumentEditChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface DocumentEditHistoryEntry {
  id: number;
  entity_type: 'work_order' | 'em_log' | string;
  entity_id: number;
  doc_number: string;
  edited_by: number | null;
  edited_by_name: string;
  editor_role: string;
  channel: string;
  channel_label: string;
  summary: string;
  changes: DocumentEditChange[];
  edited_at: string;
  edited_at_jalali?: string;
}

export interface ArchiveCategorySummary {
  key: string;
  label: string;
  count: number;
}

export interface ArchiveRecordItem {
  id: number;
  category: string;
  category_label: string;
  action_type: string;
  action_label: string;
  entity_type: string;
  entity_id: number | null;
  doc_number: string;
  title: string;
  summary: string;
  actor_id: number | null;
  actor_name: string;
  actor_role: string;
  channel: string;
  channel_label: string;
  org_unit_id: number | null;
  org_unit_name?: string | null;
  asset_node_id: number | null;
  asset_name?: string | null;
  asset_code?: string | null;
  discipline: string;
  details: Record<string, unknown>;
  event_date: string;
  event_date_jalali?: string;
  created_at: string;
  created_at_jalali?: string;
}

export interface ArchiveListResponse {
  items: ArchiveRecordItem[];
  categories: ArchiveCategorySummary[];
  allowed_categories: string[];
}

export interface WorkOrder {
  id: number;
  wo_number: string;
  doc_number?: string;
  asset_node_id: number;
  asset_name: string;
  asset_code: string;
  equipment_type?: string;
  pm_schedule_id: number | null;
  em_log_id?: number | null;
  wo_type: 'PM' | 'CM' | 'EM';
  discipline?: string;
  disciplines?: string[];
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'in_progress' | 'pending_closure' | 'completed' | 'cancelled';
  assigned_to: string;
  assigned_personnel_ids?: number[];
  due_date: string;
  due_date_jalali?: string;
  completed_at: string | null;
  completed_at_jalali?: string;
  actual_work_hours?: number;
  consumed_parts: ConsumedPartRef[];
  selected_actions: string[];
  custom_fields?: Record<string, unknown>;
  created_by?: number | null;
  created_by_name?: string;
  resolved_by?: number | null;
  resolved_by_name?: string;
  is_archived?: boolean;
  closure_status?: 'open' | 'pending_closure' | 'closed_archived' | 'rejected' | string;
  closure_stage_index?: number;
  closure_steps?: ClosureStepInstance[];
  progress_notes?: ProgressNoteEntry[];
  edit_count?: number;
  can_approve_closure_stage?: boolean;
  can_user_edit?: boolean;
  can_user_progress?: boolean;
  created_at: string;
  created_at_jalali?: string;
}

export interface EmLog {
  id: number;
  doc_number?: string;
  asset_node_id: number;
  asset_name: string;
  asset_code: string;
  work_order_id: number | null;
  wo_number?: string | null;
  tx_key?: string;
  title: string;
  disciplines?: string[];
  tagged_personnel_ids?: number[];
  tagged_personnel_names?: string[];
  failure_mode: string;
  root_cause: string;
  action_taken: string;
  started_at: string;
  ended_at: string | null;
  started_at_jalali?: string;
  ended_at_jalali?: string;
  downtime_minutes: number;
  work_hours?: number;
  reported_by: string;
  created_by?: number | null;
  created_by_name?: string;
  resolved_by_id?: number | null;
  resolved_by_name?: string;
  is_archived?: boolean;
  closure_status?: 'open' | 'pending_closure' | 'closed_archived' | 'rejected' | string;
  closure_stage_index?: number;
  closure_steps?: ClosureStepInstance[];
  progress_notes?: ProgressNoteEntry[];
  edit_count?: number;
  can_approve_closure_stage?: boolean;
  can_user_edit?: boolean;
  can_user_progress?: boolean;
  custom_fields?: Record<string, unknown>;
  created_at_jalali?: string;
}

export interface EmDispatchPreview {
  reference_datetime: string;
  disciplines: string[];
  active_shift_codes: Array<{
    shift_code_id: number;
    code: string;
    shift_type_name: string;
    slot_key: string;
    slot_label: string;
    start_time: string;
    end_time: string;
  }>;
  matched_technicians: Array<{
    id: number;
    full_name: string;
    personnel_code: string;
    role_title: string;
    role_rank: number;
    org_unit_name: string;
    discipline_scope: string;
    shift_code: string;
    shift_code_id: number | null;
    on_shift_now: boolean;
    active_slot_label: string;
    linked_directly: boolean;
    responsibility_titles: string[];
    is_replacement?: boolean;
    replacing_person_name?: string;
  }>;
  auto_tagged_ids: number[];
  upper_managers: Array<{
    id: number;
    full_name: string;
    personnel_code: string;
    role_title: string;
    role_rank: number;
    org_unit_name: string;
  }>;
}

export interface WorkReportItem {
  id: number;
  personnel_id: number | null;
  personnel_name: string;
  personnel_code?: string;
  role_title?: string;
  org_unit_name?: string;
  asset_node_id: number;
  asset_name: string;
  asset_code: string;
  work_order_id: number | null;
  wo_number?: string | null;
  em_log_id: number | null;
  report_type: 'EM' | 'PM' | 'CM' | 'INSPECTION';
  discipline: string;
  title: string;
  stop_started_at: string;
  stop_ended_at: string;
  downtime_minutes: number;
  work_started_at: string;
  work_ended_at: string;
  work_hours: number;
  stop_reason: string;
  action_taken: string;
  notes: string;
  created_at: string;
}

export interface NotificationItem {
  id: number;
  recipient_personnel_id: number;
  em_log_id: number | null;
  work_order_id: number | null;
  asset_node_id: number | null;
  part_requisition_id?: number | null;
  purchase_request_id?: number | null;
  link_form?: string;
  asset_name?: string | null;
  asset_code?: string | null;
  em_started_at?: string | null;
  em_ended_at?: string | null;
  title: string;
  message: string;
  disciplines: string[];
  notification_role: 'technician' | 'upper_manager' | 'approver' | 'storekeeper' | 'requester';
  is_read: number;
  created_at: string;
}

export interface OrgRole {
  id: number;
  title: string;
  hierarchy_rank: number;
  parent_role_id: number | null;
  parent_role_title?: string | null;
  default_duties: string;
  default_permissions_json?: string;
}

export interface ShiftItem {
  id: number;
  name: string;
  start_time: string;
  end_time: string;
  notes: string;
}

export interface ShiftSlot {
  slot_key: string;
  label: string;
  start_time: string;
  end_time: string;
}

export interface ShiftCodeItem {
  id: number;
  shift_type_id: number;
  code: string;
  label: string;
  notes: string;
  shift_type_name?: string;
  shift_count?: number;
  hours_per_shift?: number;
  cycle_days?: number;
  cycle_start_date?: string;
}

export interface ShiftRotationEntry {
  id?: number;
  shift_type_id?: number;
  day_index: number;
  shift_code_id?: number;
  code?: string;
  slot_key: string;
}

export interface ShiftTypeItem {
  id: number;
  name: string;
  shift_count: number;
  hours_per_shift: number;
  cycle_days: number;
  cycle_start_date: string;
  notes: string;
  slots: ShiftSlot[];
  codes: ShiftCodeItem[];
  rotation_entries: ShiftRotationEntry[];
}

export interface LeaveSwapItem {
  id: number;
  personnel_id: number;
  person_name?: string;
  personnel_code?: string;
  replacement_personnel_id: number | null;
  replacement_name?: string;
  replacement_code?: string;
  request_type: 'leave' | 'swap';
  start_date: string;
  end_date: string;
  start_date_jalali?: string;
  end_date_jalali?: string;
  start_time: string;
  end_time: string;
  total_hours?: number;
  status: 'pending' | 'approved' | 'rejected';
  reason: string;
  approved_by?: number | null;
  approver_name?: string | null;
  created_at: string;
}

export interface ReplacementCandidate {
  id: number;
  full_name: string;
  personnel_code: string;
  role_title?: string | null;
  role_rank?: number | null;
  org_unit_id?: number | null;
  org_unit_name?: string | null;
  shift_code?: string | null;
  shift_name?: string | null;
}

export interface OvertimeRecord {
  id: number;
  personnel_id: number;
  person_name?: string;
  personnel_code?: string;
  role_title?: string | null;
  org_unit_id?: number | null;
  org_unit_name?: string | null;
  work_date: string;
  work_date_jalali?: string;
  start_time: string;
  end_time: string;
  hours: number;
  overtime_type: 'regular' | 'holiday' | 'night' | 'emergency';
  asset_node_id?: number | null;
  asset_name?: string | null;
  asset_code?: string | null;
  work_order_id?: number | null;
  wo_number?: string | null;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  approved_by?: number | null;
  approver_name?: string | null;
  approved_at?: string | null;
  review_notes?: string;
  created_at: string;
}

export interface MonthlySummaryRow {
  personnel_id: number;
  full_name: string;
  personnel_code: string;
  role_title: string;
  org_unit_name: string;
  shift_code: string;
  work_hours_total: number;
  work_reports_count: number;
  overtime_approved_hours: number;
  overtime_pending_hours: number;
  overtime_rejected_hours: number;
  overtime_records_count: number;
  leave_approved_hours: number;
  leave_approved_days: number;
  leave_pending_hours: number;
  leave_records_count: number;
  swap_approved_count: number;
  swap_pending_count: number;
}

export interface MonthlyPersonnelSummary {
  jalali_year: number;
  jalali_month: number;
  jalali_month_name: string;
  period_start_iso: string;
  period_end_iso: string;
  period_start_jalali: string;
  period_end_jalali: string;
  rows: MonthlySummaryRow[];
  work_reports: WorkReportItem[];
  overtime_items: OvertimeRecord[];
  leave_swap_items: LeaveSwapItem[];
}

export interface PermissionOverrideItem {
  id?: number;
  personnel_id?: number;
  session_token_hash: string;
  module_key: string;
  can_view: number | boolean;
  can_create: number | boolean;
  can_edit: number | boolean;
  can_delete: number | boolean;
  can_export: number | boolean;
  can_import: number | boolean;
  can_approve: number | boolean;
  notes?: string;
}

export interface ShiftRosterResponse {
  reference_date: string;
  reference_time: string;
  days_ahead: number;
  on_duty_now: Array<{
    id: number;
    full_name: string;
    personnel_code: string;
    role_title: string;
    org_unit_id: number | null;
    org_unit_name: string;
    discipline_scope: string;
    shift_code: string;
    shift_code_id: number;
    shift_type_name: string;
    slot_key: string;
    slot_label: string;
    start_time: string;
    end_time: string;
    is_replacement?: boolean;
    replacing_person_name?: string;
  }>;
  calendar: Array<{
    date: string;
    weekday: string;
    shift_types: Array<{
      shift_type_id: number;
      shift_type_name: string;
      cycle_day_number: number;
      cycle_days: number;
      slots: Array<{
        slot_key: string;
        label: string;
        start_time: string;
        end_time: string;
        assigned_codes: Array<{
          shift_code_id: number;
          code: string;
          label: string;
          personnel: Array<{
            id: number;
            full_name: string;
            personnel_code: string;
            role_title: string;
            org_unit_name: string;
            discipline_scope: string;
            is_replacement?: boolean;
            replacing_person_name?: string;
          }>;
        }>;
      }>;
      off_codes: Array<{
        shift_code_id: number;
        code: string;
        label: string;
      }>;
    }>;
  }>;
}

export interface UserPermissions {
  modules: string[];
  can_edit: boolean;
  can_delete: boolean;
  is_admin: boolean;
}

export interface AssetResponsibilityRole {
  key: string;
  label: string;
}

export interface AssetResponsibility {
  id: number;
  asset_node_id: number;
  asset_name: string;
  asset_code: string;
  level_label: string;
  personnel_id: number;
  first_name: string;
  last_name: string;
  full_name: string;
  personnel_code: string;
  role_title?: string | null;
  shift_name?: string | null;
  org_unit_name?: string | null;
  responsibility_role?: string;
  responsibility_role_label?: string;
  responsibility_title: string;
  notes: string;
  is_inherited?: boolean;
  inherited_from_id?: number | null;
  inherited_from_name?: string | null;
  inherited_from_level_label?: string | null;
}

export interface OrgUnit {
  id: number;
  name: string;
  code: string;
  division: string;
  parent_id: number | null;
  manager_role_id: number | null;
  manager_role_title?: string | null;
  parent_name?: string | null;
  description: string;
  member_count?: number;
  personnel_count?: number;
  members?: Array<{
    id: number;
    full_name: string;
    personnel_code: string;
    role_title?: string | null;
    role_rank?: number | null;
    shift_name?: string | null;
    approval_status?: string;
  }>;
  children?: OrgUnit[];
}

export interface PartCategory {
  id: number;
  name: string;
  description: string;
}

export interface ApprovalChainStep {
  order: number;
  stage_title: string;
  approver_mode: 'direct_supervisor' | 'unit_manager' | 'upper_manager' | 'role' | 'person';
  role_id?: number | null;
  approver_id?: number | null;
}

export interface ApprovalStepExecution extends ApprovalChainStep {
  candidate_approver_ids: number[];
  candidate_names: string[];
  status: 'pending' | 'approved' | 'rejected';
  actor_id?: number | null;
  actor_name?: string;
  acted_at?: string;
  notes?: string;
}

export interface PermissionGroup {
  id: number;
  name: string;
  description: string;
  target_role_id: number | null;
  target_role_title?: string | null;
  scope_mode: 'subordinate' | 'unit' | 'all';
  scoped_org_unit_ids: number[];
  scoped_asset_ids: number[];
  approval_chain: ApprovalChainStep[];
  permissions: UserPermissions & { actions?: Record<string, Partial<Record<PermissionAction, boolean>>> };
  members_count?: number;
  created_by?: number | null;
  created_at?: string;
  updated_at?: string;
}

export interface WarehouseDocumentLine {
  id?: number;
  document_id?: number;
  spare_part_id: number;
  part_code?: string;
  part_name?: string;
  unit?: string;
  category?: string;
  asset_node_id?: number | null;
  asset_name?: string;
  asset_code?: string;
  asset_path?: string;
  qty_before: number;
  qty_delta: number;
  qty_after: number;
  unit_cost: number;
  notes: string;
}

export interface WarehouseDocumentItem {
  id: number;
  doc_number: string;
  doc_type: 'receipt' | 'issue' | 'adjust' | 'requisition_issue' | 'purchase_receipt' | 'audit_adjust';
  ref_type: string;
  ref_id: number | null;
  title: string;
  notes: string;
  created_by?: number | null;
  created_by_name?: string;
  org_unit_name?: string | null;
  doc_date: string;
  doc_date_jalali?: string;
  created_at: string;
  items: WarehouseDocumentLine[];
}

export interface WarehouseAuditLine {
  id?: number;
  audit_id?: number;
  spare_part_id: number;
  part_code?: string;
  part_name?: string;
  unit?: string;
  location?: string;
  system_qty: number;
  counted_qty: number;
  variance_qty: number;
  reason: string;
}

export interface WarehouseAuditItem {
  id: number;
  audit_number: string;
  title: string;
  status: string;
  doc_number: string;
  notes: string;
  conducted_by?: number | null;
  conducted_by_name?: string;
  audited_at: string;
  audited_at_jalali?: string;
  variance_count?: number;
  items: WarehouseAuditLine[];
}

export interface PartRequisitionItem {
  id: number;
  req_number: string;
  work_order_id: number | null;
  em_log_id: number | null;
  asset_node_id: number;
  spare_part_id: number;
  requested_qty: number;
  delivered_qty: number;
  requester_id: number;
  requester_name: string;
  priority: string;
  notes: string;
  status: 'pending' | 'in_approval' | 'ready_for_store' | 'delivered' | 'rejected';
  current_stage_index: number;
  approval_steps: ApprovalStepExecution[];
  warehouse_doc_id?: number | null;
  warehouse_doc_number?: string | null;
  delivered_by?: number | null;
  delivered_by_name?: string | null;
  delivered_at?: string;
  delivered_at_jalali?: string;
  created_at: string;
  created_at_jalali?: string;
  part_code?: string;
  part_name?: string;
  part_unit?: string;
  current_stock?: number;
  part_location?: string;
  asset_name?: string;
  asset_code?: string;
  asset_path?: string;
  org_unit_name?: string | null;
  wo_number?: string | null;
  wo_doc_number?: string | null;
  wo_title?: string | null;
  can_approve_current_stage?: boolean;
  can_deliver_storekeeper?: boolean;
}

export interface PurchaseRequestItem {
  id: number;
  pr_number: string;
  spare_part_id: number | null;
  part_code: string;
  part_name: string;
  category: string;
  unit: string;
  requested_qty: number;
  received_qty: number;
  estimated_unit_cost: number;
  vendor_name: string;
  asset_node_id: number | null;
  asset_name?: string | null;
  asset_code?: string | null;
  asset_path?: string;
  org_unit_name?: string | null;
  part_requisition_id: number | null;
  requester_id: number;
  requester_name: string;
  urgency: string;
  justification: string;
  status: 'pending' | 'in_approval' | 'ready_for_receive' | 'received' | 'rejected';
  current_stage_index: number;
  approval_steps: ApprovalStepExecution[];
  warehouse_doc_id?: number | null;
  warehouse_doc_number?: string | null;
  received_by?: number | null;
  received_by_name?: string | null;
  received_at?: string;
  received_at_jalali?: string;
  created_at: string;
  created_at_jalali?: string;
  can_approve_current_stage?: boolean;
  can_receive_storekeeper?: boolean;
}

export interface MyAllRequestsResponse {
  part_requisitions: PartRequisitionItem[];
  delivered_parts: PartRequisitionItem[];
  purchase_requests: PurchaseRequestItem[];
  leave_swaps: LeaveSwapItem[];
  overtime: Array<OvertimeRecord & {
    overtime_date?: string;
    overtime_date_jalali?: string;
    work_order_number?: string | null;
    approved_by_name?: string | null;
    approved_at_jalali?: string;
    created_at_jalali?: string;
  }>;
  summary: {
    total: number;
    pending: number;
    part_requisitions_count: number;
    delivered_parts_count: number;
    purchase_requests_count: number;
    leave_swaps_count: number;
    overtime_count: number;
  };
}

export interface StorekeeperSettings {
  allow_negative_stock: boolean;
  auto_create_purchase_on_shortage: boolean;
  require_doc_notes: boolean;
  doc_prefix_in: string;
  doc_prefix_out: string;
  doc_prefix_adj: string;
  doc_prefix_aud: string;
  default_part_approval_chain: ApprovalChainStep[];
  default_purchase_approval_chain: ApprovalChainStep[];
  updated_at?: string;
}

export interface PersonnelDossierItem {
  personnel_id: number;
  dossier_id?: number | null;
  first_name: string;
  last_name: string;
  full_name: string;
  personnel_code: string;
  phone?: string;
  org_unit_id?: number | null;
  org_unit_name?: string | null;
  role_id?: number | null;
  role_title?: string | null;
  role_rank?: number | null;
  is_active: boolean | number;
  national_code: string;
  insurance_no: string;
  contract_type: string;
  hire_date: string;
  hire_date_jalali?: string;
  education: string;
  job_grade: string;
  bank_account: string;
  emergency_contact: string;
  admin_notes: string;
  disciplinary_notes: string;
  attachment_count?: number;
  updated_at?: string;
  updated_at_jalali?: string;
}

export interface AdminAffairsSettings {
  default_daily_work_hours: number;
  monthly_overtime_cap_hours: number;
  require_supervisor_before_hr: boolean;
  require_replacement_for_swap: boolean;
  auto_archive_rejected_days: number;
  allowed_dossier_attachments: string[];
  hr_notes: string;
}

export interface PersonnelMember {
  id: number;
  first_name: string;
  last_name: string;
  full_name: string;
  personnel_code: string;
  role_id: number | null;
  role_title?: string | null;
  role_rank?: number | null;
  shift_id: number | null;
  shift_name?: string | null;
  shift_start?: string | null;
  shift_end?: string | null;
  shift_code_id?: number | null;
  shift_code?: string | null;
  shift_code_label?: string | null;
  shift_type_name?: string | null;
  org_unit_id?: number | null;
  org_unit_name?: string | null;
  org_unit_division?: string | null;
  supervisor_id?: number | null;
  supervisor_name?: string | null;
  permission_group_id?: number | null;
  permission_group_name?: string | null;
  responsibilities: string;
  discipline_scope?: string;
  scoped_org_unit_ids?: number[];
  scoped_asset_ids?: number[];
  approval_chain?: ApprovalChainStep[];
  hide_parts_detail?: boolean;
  phone: string;
  username: string | null;
  firebase_uid?: string | null;
  email?: string;
  language?: 'fa' | 'en';
  calendar_system?: 'jalali' | 'gregorian';
  digit_locale?: 'fa' | 'en';
  unit_system?: 'metric' | 'imperial';
  timezone?: string;
  has_login: boolean;
  permissions: UserPermissions;
  effective_permissions?: Record<string, Record<PermissionAction, boolean>>;
  is_developer?: boolean;
  is_active: boolean | number;
  approval_status?: 'pending' | 'approved' | 'rejected';
  approved_by?: number | null;
  effective_assets_count?: number;
  assigned_assets?: AssetResponsibility[];
}

export interface AuthStatusResponse {
  has_accounts: boolean;
  pending_count?: number;
  authenticated: boolean;
  user: PersonnelMember | null;
  can_approve_users?: boolean;
}

export interface RegistrationOptionsResponse {
  roles: OrgRole[];
  shifts: ShiftItem[];
  shift_codes?: ShiftCodeItem[];
  org_units: OrgUnit[];
  divisions: string[];
  disciplines?: string[];
  permission_modules: Array<{ key: string; label: string }>;
  permission_actions?: PermissionAction[];
}

export interface GuideSection {
  id: string;
  title: string;
  summary: string;
  details: string[];
}

export interface DeveloperFormatOption {
  key: 'db' | 'sql' | 'xlsx' | 'csv' | 'json';
  label: string;
  ext: string;
}

export interface DeveloperSectionSummary {
  key: string;
  label: string;
  tables: string[];
  row_count: number;
}

export interface DeveloperOverview {
  backend?: string;
  environment?: string;
  postgres_host?: string;
  postgres_db?: string;
  db_path: string;
  db_dir: string;
  db_filename: string;
  size_bytes: number;
  size_kb: number;
  table_counts: Record<string, number>;
  sections: DeveloperSectionSummary[];
  formats: DeveloperFormatOption[];
}

export interface PersonalDashboardData {
  jalali_year: number;
  jalali_month: number;
  jalali_month_name: string;
  shift_code: string;
  shift_type_name: string;
  org_unit_name: string;
  assigned_assets_count: number;
  my_open_work_orders: Array<{
    id: number;
    wo_number: string;
    title: string;
    wo_type: string;
    priority: string;
    status: string;
    due_date: string;
    due_date_jalali?: string;
    asset_name: string;
    asset_code: string;
  }>;
  my_unread_notifications: NotificationItem[];
  monthly_totals: MonthlySummaryRow | null;
  pending_team_approvals_count: number;
}

export interface DashboardData {
  database_backend?: string;
  kpis: {
    mtbf_hours: number;
    mttr_hours: number;
    availability_pct: number;
    pm_compliance_pct: number;
    open_work_orders: number;
    low_stock_count: number;
    total_assets: number;
    personnel_count?: number;
    pending_approvals_count?: number;
    failure_count: number;
    total_downtime_hours: number;
    unread_notifications?: number;
    work_reports_count?: number;
  };
  status_breakdown: Record<string, number>;
  recent_work_orders: Array<{
    id: number;
    wo_number: string;
    doc_number?: string;
    title: string;
    wo_type: string;
    priority: string;
    status: string;
    closure_status?: string;
    due_date: string;
    due_date_jalali?: string;
    asset_name: string;
    asset_code: string;
  }>;
  recent_em_logs: Array<{
    id: number;
    doc_number?: string;
    title: string;
    started_at: string;
    ended_at: string | null;
    closure_status?: string;
    started_at_jalali?: string;
    ended_at_jalali?: string;
    downtime_minutes: number;
    disciplines?: string[];
    asset_name: string;
    asset_code: string;
  }>;
  latest_version: {
    version: string;
    release_date: string;
    release_date_jalali?: string;
    title: string;
  } | null;
  personal?: PersonalDashboardData | null;
}

export interface BomOption {
  id: number;
  name: string;
  code: string;
  category: string;
}

export interface BomCascadeResponse {
  spinners: {
    plants: BomOption[];
    departments: BomOption[];
    machines: BomOption[];
    components: BomOption[];
    equipment: BomOption[];
    categories: string[];
    equipment_types?: string[];
  };
  selected_anchor: AssetNode | null;
  items: AssetNode[];
  total_items: number;
  parts_only_count: number;
  hide_parts_detail?: boolean;
}

export interface FormHeaderControl {
  id: string;
  symbol: string;
  label: string;
  action: 'minimize' | 'close';
}

export interface FormFooterButton {
  id: string;
  label: string;
  english_label: string;
  action: 'save' | 'cancel';
  variant: 'primary' | 'secondary';
}

export interface FormEnvelope<TBody = Record<string, unknown>> {
  form_id: FormId;
  title: string;
  subtitle: string;
  header: {
    title: string;
    subtitle: string;
    controls: FormHeaderControl[];
  };
  body: TBody;
  footer: {
    supports_save: boolean;
    buttons: FormFooterButton[];
    extra_actions: Array<{ id: string; label: string; action: string }>;
  };
  meta: {
    default_size: string;
    standard: string;
  };
}

export interface WindowInstance {
  instanceId: string;
  formId: FormId;
  title: string;
  subtitle: string;
  minimized: boolean;
  pinned?: boolean;
  maximized?: boolean;
  zIndex: number;
  params?: Record<string, string | number>;
}
