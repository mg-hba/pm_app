PRAGMA foreign_keys = ON;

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
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_assets_parent ON assets_tree(parent_id);
CREATE INDEX IF NOT EXISTS idx_assets_level ON assets_tree(level);
CREATE INDEX IF NOT EXISTS idx_assets_category ON assets_tree(category);

CREATE TABLE IF NOT EXISTS equipment_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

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
    due_date TEXT NOT NULL,
    completed_at TEXT,
    actual_work_hours REAL NOT NULL DEFAULT 0,
    consumed_parts TEXT NOT NULL DEFAULT '[]',
    selected_actions TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wo_asset ON work_orders(asset_node_id);
CREATE INDEX IF NOT EXISTS idx_wo_status ON work_orders(status);

CREATE TABLE IF NOT EXISTS em_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    work_order_id INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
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
    resolved_by_id INTEGER,
    resolved_by_name TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_em_asset ON em_logs(asset_node_id);

-- Organization, Hierarchy Roles, Org Units Tree, Configurable Shift System & Rotation Cycles
CREATE TABLE IF NOT EXISTS org_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL UNIQUE,
    hierarchy_rank INTEGER NOT NULL DEFAULT 10,
    parent_role_id INTEGER REFERENCES org_roles(id) ON DELETE SET NULL,
    default_duties TEXT DEFAULT '',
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

-- Configurable Shift Types (3-shift 8h, 4-shift 8h, 4-shift 12h, or custom count & hours)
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
    responsibilities TEXT DEFAULT '',
    discipline_scope TEXT NOT NULL DEFAULT 'همه',
    scoped_asset_ids TEXT NOT NULL DEFAULT '[]',
    hide_parts_detail INTEGER NOT NULL DEFAULT 0,
    phone TEXT DEFAULT '',
    username TEXT UNIQUE,
    password_hash TEXT,
    permissions_json TEXT NOT NULL DEFAULT '{"modules":["main","assets_tree","bom_extractor","work_orders","spare_parts","em_logs","work_reports","guide","versions_changelog"],"can_edit":true,"can_delete":false,"is_admin":false}',
    is_developer INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    approval_status TEXT NOT NULL DEFAULT 'approved',
    approved_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_personnel_role ON personnel(role_id);
CREATE INDEX IF NOT EXISTS idx_personnel_shift ON personnel(shift_id);

CREATE TABLE IF NOT EXISTS asset_responsibilities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_node_id INTEGER NOT NULL REFERENCES assets_tree(id) ON DELETE CASCADE,
    personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
    responsibility_title TEXT NOT NULL DEFAULT 'مسئول فنی',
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
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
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
