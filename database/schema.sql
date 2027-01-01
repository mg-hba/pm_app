PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS equipment_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS asset_level_definitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level_number INTEGER NOT NULL UNIQUE,
    name_fa TEXT NOT NULL,
    name_en TEXT NOT NULL DEFAULT '',
    code_prefix TEXT NOT NULL DEFAULT 'AST',
    is_workshop INTEGER NOT NULL DEFAULT 0,
    description TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS assets_tree (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES assets_tree(id) ON DELETE CASCADE,
    level INTEGER NOT NULL DEFAULT 1,
    level_label TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL DEFAULT 'عمومی',
    equipment_type TEXT NOT NULL DEFAULT 'تجهیز عمومی',
    status TEXT NOT NULL DEFAULT 'operational',
    manufacturer TEXT DEFAULT '',
    model_no TEXT DEFAULT '',
    serial_no TEXT DEFAULT '',
    quantity_in_parent REAL NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT 'عدد',
    specs TEXT DEFAULT '',
    linked_forms TEXT NOT NULL DEFAULT '["bom","work_orders","em_logs"]',
    custom_fields TEXT NOT NULL DEFAULT '{}',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_assets_parent ON assets_tree(parent_id);
CREATE INDEX IF NOT EXISTS idx_assets_level ON assets_tree(level);
CREATE INDEX IF NOT EXISTS idx_assets_category ON assets_tree(category);
CREATE INDEX IF NOT EXISTS idx_assets_eq_type ON assets_tree(equipment_type);

CREATE TABLE IF NOT EXISTS action_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    equipment_type TEXT NOT NULL,
    title TEXT NOT NULL,
    default_minutes INTEGER NOT NULL DEFAULT 30,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_action_tpl_type ON action_templates(equipment_type);

CREATE TABLE IF NOT EXISTS part_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS spare_parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_node_id INTEGER REFERENCES assets_tree(id) ON DELETE SET NULL,
    part_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'مکانیکی',
    unit TEXT NOT NULL DEFAULT 'عدد',
    quantity REAL NOT NULL DEFAULT 0,
    min_stock REAL NOT NULL DEFAULT 2,
    location TEXT DEFAULT '',
    unit_cost REAL NOT NULL DEFAULT 0,
    notes TEXT DEFAULT '',
    custom_fields TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_parts_node ON spare_parts(asset_node_id);
CREATE INDEX IF NOT EXISTS idx_parts_code ON spare_parts(part_code);

CREATE TABLE IF NOT EXISTS pm_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    frequency_type TEXT NOT NULL DEFAULT 'monthly',
    interval_value INTEGER NOT NULL DEFAULT 1,
    checklist_items TEXT NOT NULL DEFAULT '[]',
    estimated_minutes INTEGER NOT NULL DEFAULT 60,
    assigned_to TEXT DEFAULT '',
    next_due_date TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pm_asset ON pm_schedules(asset_node_id);

CREATE TABLE IF NOT EXISTS work_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wo_number TEXT NOT NULL UNIQUE,
    doc_number TEXT DEFAULT '',
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    pm_schedule_id INTEGER REFERENCES pm_schedules(id) ON DELETE SET NULL,
    em_log_id INTEGER,
    wo_type TEXT NOT NULL DEFAULT 'PM',
    discipline TEXT NOT NULL DEFAULT 'عمومی',
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'medium',
    status TEXT NOT NULL DEFAULT 'open',
    assigned_to TEXT DEFAULT '',
    assigned_personnel_ids TEXT NOT NULL DEFAULT '[]',
    created_by INTEGER,
    created_by_name TEXT DEFAULT '',
    resolved_by INTEGER,
    resolved_by_name TEXT DEFAULT '',
    due_date TEXT NOT NULL,
    completed_at TEXT,
    actual_work_hours REAL NOT NULL DEFAULT 0,
    consumed_parts TEXT NOT NULL DEFAULT '[]',
    selected_actions TEXT NOT NULL DEFAULT '[]',
    custom_fields TEXT NOT NULL DEFAULT '{}',
    is_archived INTEGER NOT NULL DEFAULT 0,
    closure_status TEXT NOT NULL DEFAULT 'active',
    closure_stage_index INTEGER NOT NULL DEFAULT 0,
    closure_steps_json TEXT NOT NULL DEFAULT '[]',
    progress_notes_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wo_asset ON work_orders(asset_node_id);
CREATE INDEX IF NOT EXISTS idx_wo_status ON work_orders(status);
CREATE INDEX IF NOT EXISTS idx_wo_archived ON work_orders(is_archived);

CREATE TABLE IF NOT EXISTS em_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_number TEXT DEFAULT '',
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    work_order_id INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
    tx_key TEXT UNIQUE,
    title TEXT NOT NULL,
    disciplines_json TEXT NOT NULL DEFAULT '["عمومی"]',
    tagged_personnel_ids TEXT NOT NULL DEFAULT '[]',
    failure_mode TEXT DEFAULT '',
    root_cause TEXT DEFAULT '',
    action_taken TEXT DEFAULT '',
    started_at TEXT NOT NULL,
    ended_at TEXT,
    downtime_minutes INTEGER NOT NULL DEFAULT 0,
    work_hours REAL NOT NULL DEFAULT 0,
    reported_by TEXT DEFAULT '',
    created_by INTEGER,
    created_by_name TEXT DEFAULT '',
    resolved_by_id INTEGER,
    resolved_by_name TEXT DEFAULT '',
    custom_fields TEXT NOT NULL DEFAULT '{}',
    is_archived INTEGER NOT NULL DEFAULT 0,
    closure_status TEXT NOT NULL DEFAULT 'active',
    closure_stage_index INTEGER NOT NULL DEFAULT 0,
    closure_steps_json TEXT NOT NULL DEFAULT '[]',
    progress_notes_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_em_asset ON em_logs(asset_node_id);
CREATE INDEX IF NOT EXISTS idx_em_archived ON em_logs(is_archived);
CREATE UNIQUE INDEX IF NOT EXISTS uq_em_asset_started_title ON em_logs(asset_node_id, started_at, title);

CREATE TABLE IF NOT EXISTS org_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL UNIQUE,
    hierarchy_rank INTEGER NOT NULL DEFAULT 10,
    parent_role_id INTEGER REFERENCES org_roles(id) ON DELETE SET NULL,
    default_duties TEXT DEFAULT '',
    default_permissions_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS org_units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES org_units(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    division TEXT NOT NULL DEFAULT 'فنی و مهندسی',
    manager_role_id INTEGER REFERENCES org_roles(id) ON DELETE SET NULL,
    description TEXT DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    start_time TEXT NOT NULL DEFAULT '07:00',
    end_time TEXT NOT NULL DEFAULT '15:00',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shift_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    shift_count INTEGER NOT NULL DEFAULT 3,
    hours_per_shift REAL NOT NULL DEFAULT 8,
    cycle_days INTEGER NOT NULL DEFAULT 3,
    cycle_start_date TEXT NOT NULL DEFAULT '2026-01-01',
    slots_json TEXT NOT NULL DEFAULT '[]',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shift_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_type_id INTEGER NOT NULL REFERENCES shift_types(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_shift_codes_type ON shift_codes(shift_type_id);

CREATE TABLE IF NOT EXISTS shift_rotation_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_type_id INTEGER NOT NULL REFERENCES shift_types(id) ON DELETE CASCADE,
    day_index INTEGER NOT NULL DEFAULT 0,
    shift_code_id INTEGER NOT NULL REFERENCES shift_codes(id) ON DELETE CASCADE,
    slot_key TEXT NOT NULL DEFAULT 'OFF',
    UNIQUE(shift_type_id, day_index, shift_code_id)
);

CREATE INDEX IF NOT EXISTS idx_shift_rot_type_day ON shift_rotation_entries(shift_type_id, day_index);

CREATE TABLE IF NOT EXISTS permission_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    target_role_id INTEGER REFERENCES org_roles(id) ON DELETE SET NULL,
    permissions_json TEXT NOT NULL DEFAULT '{}',
    scope_mode TEXT NOT NULL DEFAULT 'subordinate',
    scoped_org_unit_ids TEXT NOT NULL DEFAULT '[]',
    scoped_asset_ids TEXT NOT NULL DEFAULT '[]',
    approval_chain_json TEXT NOT NULL DEFAULT '[]',
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS personnel (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    personnel_code TEXT NOT NULL UNIQUE,
    role_id INTEGER REFERENCES org_roles(id) ON DELETE SET NULL,
    shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
    shift_code_id INTEGER REFERENCES shift_codes(id) ON DELETE SET NULL,
    org_unit_id INTEGER REFERENCES org_units(id) ON DELETE SET NULL,
    supervisor_id INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    permission_group_id INTEGER REFERENCES permission_groups(id) ON DELETE SET NULL,
    responsibilities TEXT DEFAULT '',
    discipline_scope TEXT NOT NULL DEFAULT 'همه',
    scoped_org_unit_ids TEXT NOT NULL DEFAULT '[]',
    scoped_asset_ids TEXT NOT NULL DEFAULT '[]',
    approval_chain_json TEXT NOT NULL DEFAULT '[]',
    hide_parts_detail INTEGER NOT NULL DEFAULT 0,
    phone TEXT DEFAULT '',
    username TEXT UNIQUE,
    firebase_uid TEXT UNIQUE,
    password_hash TEXT,
    reset_code_hash TEXT DEFAULT '',
    reset_code_expires_at TEXT DEFAULT '',
    reset_issued_by INTEGER,
    permissions_json TEXT NOT NULL DEFAULT '{}',
    preferred_lang TEXT NOT NULL DEFAULT 'fa',
    timezone TEXT NOT NULL DEFAULT 'Asia/Tehran',
    custom_fields TEXT NOT NULL DEFAULT '{}',
    is_developer INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    approval_status TEXT NOT NULL DEFAULT 'approved',
    approved_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_personnel_role ON personnel(role_id);
CREATE INDEX IF NOT EXISTS idx_personnel_shift ON personnel(shift_id);
CREATE INDEX IF NOT EXISTS idx_personnel_group ON personnel(permission_group_id);

CREATE TABLE IF NOT EXISTS user_permission_overrides (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    session_token_hash TEXT NOT NULL DEFAULT '',
    module_key TEXT NOT NULL,
    can_view INTEGER NOT NULL DEFAULT 1,
    can_create INTEGER NOT NULL DEFAULT 0,
    can_edit INTEGER NOT NULL DEFAULT 0,
    can_delete INTEGER NOT NULL DEFAULT 0,
    can_export INTEGER NOT NULL DEFAULT 0,
    can_import INTEGER NOT NULL DEFAULT 0,
    can_approve INTEGER NOT NULL DEFAULT 0,
    notes TEXT DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(personnel_id, session_token_hash, module_key)
);

CREATE INDEX IF NOT EXISTS idx_perm_override_person ON user_permission_overrides(personnel_id);

CREATE TABLE IF NOT EXISTS personnel_leave_swaps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    replacement_personnel_id INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    request_type TEXT NOT NULL DEFAULT 'leave',
    shift_code_id INTEGER REFERENCES shift_codes(id) ON DELETE SET NULL,
    slot_key TEXT DEFAULT '',
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    start_time TEXT DEFAULT '00:00',
    end_time TEXT DEFAULT '23:59',
    total_hours REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'approved',
    reason TEXT DEFAULT '',
    approved_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_leave_dates ON personnel_leave_swaps(start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_leave_person ON personnel_leave_swaps(personnel_id);

CREATE TABLE IF NOT EXISTS personnel_overtime (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    overtime_date TEXT NOT NULL,
    start_time TEXT NOT NULL DEFAULT '16:30',
    end_time TEXT NOT NULL DEFAULT '18:30',
    hours REAL NOT NULL DEFAULT 2,
    overtime_type TEXT NOT NULL DEFAULT 'regular',
    work_order_id INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
    asset_node_id INTEGER REFERENCES assets_tree(id) ON DELETE SET NULL,
    reason TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    approved_by INTEGER,
    approved_at TEXT DEFAULT '',
    review_notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_overtime_person ON personnel_overtime(personnel_id);
CREATE INDEX IF NOT EXISTS idx_overtime_date ON personnel_overtime(overtime_date);
CREATE INDEX IF NOT EXISTS idx_overtime_status ON personnel_overtime(status);

CREATE TABLE IF NOT EXISTS asset_responsibilities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    responsibility_role TEXT NOT NULL DEFAULT 'primary',
    responsibility_title TEXT NOT NULL DEFAULT 'مسئول اصلی',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(asset_node_id, personnel_id, responsibility_title)
);

CREATE INDEX IF NOT EXISTS idx_resp_asset ON asset_responsibilities(asset_node_id);
CREATE INDEX IF NOT EXISTS idx_resp_person ON asset_responsibilities(personnel_id);

CREATE TABLE IF NOT EXISTS work_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personnel_id INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    personnel_name TEXT NOT NULL DEFAULT '',
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    work_order_id INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
    em_log_id INTEGER REFERENCES em_logs(id) ON DELETE SET NULL,
    report_type TEXT NOT NULL DEFAULT 'EM',
    discipline TEXT NOT NULL DEFAULT 'عمومی',
    title TEXT NOT NULL,
    stop_started_at TEXT DEFAULT '',
    stop_ended_at TEXT DEFAULT '',
    downtime_minutes INTEGER NOT NULL DEFAULT 0,
    work_started_at TEXT DEFAULT '',
    work_ended_at TEXT DEFAULT '',
    work_hours REAL NOT NULL DEFAULT 0,
    stop_reason TEXT DEFAULT '',
    action_taken TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wr_person ON work_reports(personnel_id);
CREATE INDEX IF NOT EXISTS idx_wr_asset ON work_reports(asset_node_id);

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    em_log_id INTEGER REFERENCES em_logs(id) ON DELETE CASCADE,
    work_order_id INTEGER REFERENCES work_orders(id) ON DELETE CASCADE,
    asset_node_id INTEGER REFERENCES assets_tree(id) ON DELETE CASCADE,
    part_requisition_id INTEGER,
    purchase_request_id INTEGER,
    link_form TEXT DEFAULT '',
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    disciplines_json TEXT NOT NULL DEFAULT '[]',
    notification_role TEXT NOT NULL DEFAULT 'technician',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notif_recipient ON notifications(recipient_personnel_id, is_read);

CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    session_overrides_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    storage_backend TEXT NOT NULL DEFAULT 'disk',
    object_key TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    uploaded_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_attach_entity ON attachments(entity_type, entity_id);

CREATE TABLE IF NOT EXISTS app_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL DEFAULT 'ERROR',
    category TEXT NOT NULL DEFAULT 'runtime',
    module TEXT DEFAULT '',
    file_path TEXT DEFAULT '',
    line_number INTEGER NOT NULL DEFAULT 0,
    function_name TEXT DEFAULT '',
    message TEXT NOT NULL,
    traceback_text TEXT DEFAULT '',
    user_id INTEGER,
    username TEXT DEFAULT '',
    session_prefix TEXT DEFAULT '',
    request_method TEXT DEFAULT '',
    request_path TEXT DEFAULT '',
    action_name TEXT DEFAULT '',
    error_signature TEXT DEFAULT '',
    params_json TEXT DEFAULT '{}',
    client_context TEXT DEFAULT '',
    environment TEXT DEFAULT 'server',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_logs_cat_lvl ON app_logs(category, level);
CREATE INDEX IF NOT EXISTS idx_logs_created ON app_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_logs_sig ON app_logs(error_signature);

CREATE TABLE IF NOT EXISTS custom_field_definitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    field_key TEXT NOT NULL,
    label_fa TEXT NOT NULL,
    label_en TEXT NOT NULL DEFAULT '',
    field_type TEXT NOT NULL DEFAULT 'text',
    options_json TEXT NOT NULL DEFAULT '[]',
    is_required INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(entity_type, field_key)
);

CREATE TABLE IF NOT EXISTS webhooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    target_url TEXT NOT NULL,
    event_type TEXT NOT NULL DEFAULT '*',
    secret_hmac TEXT NOT NULL DEFAULT '',
    headers_json TEXT NOT NULL DEFAULT '{}',
    field_mapping_json TEXT NOT NULL DEFAULT '{}',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    response_status INTEGER NOT NULL DEFAULT 0,
    response_body TEXT DEFAULT '',
    success INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wh_delivery_hook ON webhook_deliveries(webhook_id);

CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL DEFAULT '["read"]',
    created_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    last_used_at TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS personnel_dossiers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personnel_id INTEGER NOT NULL UNIQUE REFERENCES personnel(id) ON DELETE CASCADE,
    national_code TEXT DEFAULT '',
    insurance_no TEXT DEFAULT '',
    contract_type TEXT NOT NULL DEFAULT 'تمام‌وقت',
    hire_date TEXT DEFAULT '',
    education TEXT DEFAULT '',
    job_grade TEXT DEFAULT '',
    bank_account TEXT DEFAULT '',
    emergency_contact TEXT DEFAULT '',
    admin_notes TEXT DEFAULT '',
    disciplinary_notes TEXT DEFAULT '',
    updated_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS warehouse_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_number TEXT NOT NULL UNIQUE,
    doc_type TEXT NOT NULL DEFAULT 'adjust',
    ref_type TEXT DEFAULT '',
    ref_id INTEGER,
    title TEXT NOT NULL DEFAULT '',
    notes TEXT DEFAULT '',
    created_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    created_by_name TEXT DEFAULT '',
    doc_date TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wh_doc_type ON warehouse_documents(doc_type);
CREATE INDEX IF NOT EXISTS idx_wh_doc_date ON warehouse_documents(doc_date);

CREATE TABLE IF NOT EXISTS warehouse_document_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES warehouse_documents(id) ON DELETE CASCADE,
    spare_part_id INTEGER NOT NULL REFERENCES spare_parts(id) ON DELETE CASCADE,
    qty_before REAL NOT NULL DEFAULT 0,
    qty_delta REAL NOT NULL DEFAULT 0,
    qty_after REAL NOT NULL DEFAULT 0,
    unit_cost REAL NOT NULL DEFAULT 0,
    notes TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_wh_doc_items_doc ON warehouse_document_items(document_id);
CREATE INDEX IF NOT EXISTS idx_wh_doc_items_part ON warehouse_document_items(spare_part_id);

CREATE TABLE IF NOT EXISTS warehouse_audits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    audit_number TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'submitted',
    doc_number TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    conducted_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    conducted_by_name TEXT DEFAULT '',
    audited_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS warehouse_audit_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    audit_id INTEGER NOT NULL REFERENCES warehouse_audits(id) ON DELETE CASCADE,
    spare_part_id INTEGER NOT NULL REFERENCES spare_parts(id) ON DELETE CASCADE,
    system_qty REAL NOT NULL DEFAULT 0,
    counted_qty REAL NOT NULL DEFAULT 0,
    variance_qty REAL NOT NULL DEFAULT 0,
    reason TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_wh_audit_items_audit ON warehouse_audit_items(audit_id);

CREATE TABLE IF NOT EXISTS part_requisitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    req_number TEXT NOT NULL UNIQUE,
    work_order_id INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
    em_log_id INTEGER REFERENCES em_logs(id) ON DELETE SET NULL,
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    spare_part_id INTEGER NOT NULL REFERENCES spare_parts(id) ON DELETE CASCADE,
    requested_qty REAL NOT NULL DEFAULT 1,
    delivered_qty REAL NOT NULL DEFAULT 0,
    requester_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    requester_name TEXT DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'normal',
    notes TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    current_stage_index INTEGER NOT NULL DEFAULT 0,
    approval_steps_json TEXT NOT NULL DEFAULT '[]',
    warehouse_doc_id INTEGER REFERENCES warehouse_documents(id) ON DELETE SET NULL,
    delivered_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    delivered_at TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_part_req_status ON part_requisitions(status);
CREATE INDEX IF NOT EXISTS idx_part_req_wo ON part_requisitions(work_order_id);
CREATE INDEX IF NOT EXISTS idx_part_req_requester ON part_requisitions(requester_id);

CREATE TABLE IF NOT EXISTS purchase_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pr_number TEXT NOT NULL UNIQUE,
    spare_part_id INTEGER REFERENCES spare_parts(id) ON DELETE SET NULL,
    part_code TEXT DEFAULT '',
    part_name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'مکانیکی',
    unit TEXT NOT NULL DEFAULT 'عدد',
    requested_qty REAL NOT NULL DEFAULT 1,
    received_qty REAL NOT NULL DEFAULT 0,
    estimated_unit_cost REAL NOT NULL DEFAULT 0,
    vendor_name TEXT DEFAULT '',
    asset_node_id INTEGER REFERENCES assets_tree(id) ON DELETE SET NULL,
    part_requisition_id INTEGER REFERENCES part_requisitions(id) ON DELETE SET NULL,
    requester_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    requester_name TEXT DEFAULT '',
    urgency TEXT NOT NULL DEFAULT 'normal',
    justification TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    current_stage_index INTEGER NOT NULL DEFAULT 0,
    approval_steps_json TEXT NOT NULL DEFAULT '[]',
    warehouse_doc_id INTEGER REFERENCES warehouse_documents(id) ON DELETE SET NULL,
    received_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    received_at TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_purchase_req_status ON purchase_requests(status);
CREATE INDEX IF NOT EXISTS idx_purchase_req_requester ON purchase_requests(requester_id);

CREATE TABLE IF NOT EXISTS system_settings (
    setting_key TEXT PRIMARY KEY,
    setting_json TEXT NOT NULL DEFAULT '{}',
    updated_by INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS system_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version TEXT NOT NULL UNIQUE,
    release_date TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    changes_json TEXT NOT NULL,
    doc_filename TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_edit_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    doc_number TEXT DEFAULT '',
    edited_by INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    edited_by_name TEXT DEFAULT '',
    editor_role TEXT DEFAULT '',
    channel TEXT NOT NULL DEFAULT 'form_edit',
    summary TEXT DEFAULT '',
    changes_json TEXT NOT NULL DEFAULT '[]',
    edited_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_edit_hist_entity ON document_edit_history(entity_type, entity_id);

CREATE TABLE IF NOT EXISTS archive_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    action_type TEXT NOT NULL DEFAULT 'create',
    entity_type TEXT NOT NULL,
    entity_id INTEGER,
    doc_number TEXT DEFAULT '',
    title TEXT NOT NULL,
    summary TEXT DEFAULT '',
    actor_id INTEGER REFERENCES personnel(id) ON DELETE SET NULL,
    actor_name TEXT DEFAULT '',
    actor_role TEXT DEFAULT '',
    channel TEXT NOT NULL DEFAULT 'form',
    org_unit_id INTEGER REFERENCES org_units(id) ON DELETE SET NULL,
    asset_node_id INTEGER REFERENCES assets_tree(id) ON DELETE SET NULL,
    discipline TEXT DEFAULT '',
    details_json TEXT NOT NULL DEFAULT '{}',
    event_date TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_arch_cat ON archive_records(category);
CREATE INDEX IF NOT EXISTS idx_arch_entity ON archive_records(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_arch_unit ON archive_records(org_unit_id);
CREATE INDEX IF NOT EXISTS idx_arch_asset ON archive_records(asset_node_id);
CREATE INDEX IF NOT EXISTS idx_arch_date ON archive_records(event_date);
