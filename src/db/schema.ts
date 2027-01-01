import {
  type AnyPgColumn,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// Firebase Auth linked account table (atomic upsert anchor)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().default(''),
  displayName: text('display_name').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow(),
});

export const equipmentTypes = pgTable('equipment_types', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  description: text('description').default(''),
  createdAt: text('created_at').notNull().default(''),
});

// User-customizable numeric level definitions for the Asset Spinner (e.g. 1=Plant, 2=Unit, 3=Workshop, ...)
export const assetLevelDefinitions = pgTable('asset_level_definitions', {
  id: serial('id').primaryKey(),
  levelNumber: integer('level_number').notNull().unique(),
  nameFa: text('name_fa').notNull(),
  nameEn: text('name_en').notNull().default(''),
  codePrefix: text('code_prefix').notNull().default('AST'),
  isWorkshop: integer('is_workshop').notNull().default(0),
  description: text('description').default(''),
  createdAt: text('created_at').notNull().default(''),
  updatedAt: text('updated_at').notNull().default(''),
});

export const assetsTree = pgTable(
  'assets_tree',
  {
    id: serial('id').primaryKey(),
    parentId: integer('parent_id').references((): AnyPgColumn => assetsTree.id, { onDelete: 'cascade' }),
    level: integer('level').notNull().default(1),
    levelLabel: text('level_label').notNull(),
    name: text('name').notNull(),
    code: text('code').notNull().unique(),
    category: text('category').notNull().default('عمومی'),
    equipmentType: text('equipment_type').notNull().default('تجهیز عمومی'),
    status: text('status').notNull().default('operational'),
    manufacturer: text('manufacturer').default(''),
    modelNo: text('model_no').default(''),
    serialNo: text('serial_no').default(''),
    quantityInParent: doublePrecision('quantity_in_parent').notNull().default(1),
    unit: text('unit').notNull().default('عدد'),
    specs: text('specs').default(''),
    linkedForms: text('linked_forms').notNull().default('["bom","work_orders","em_logs"]'),
    customFields: text('custom_fields').notNull().default('{}'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default(''),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [
    index('idx_assets_parent').on(t.parentId),
    index('idx_assets_level').on(t.level),
    index('idx_assets_category').on(t.category),
    index('idx_assets_eq_type').on(t.equipmentType),
  ],
);

export const actionTemplates = pgTable(
  'action_templates',
  {
    id: serial('id').primaryKey(),
    equipmentType: text('equipment_type').notNull(),
    title: text('title').notNull(),
    defaultMinutes: integer('default_minutes').notNull().default(30),
    notes: text('notes').default(''),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [index('idx_action_tpl_type').on(t.equipmentType)],
);

export const partCategories = pgTable('part_categories', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  description: text('description').default(''),
  createdAt: text('created_at').notNull().default(''),
});

export const spareParts = pgTable(
  'spare_parts',
  {
    id: serial('id').primaryKey(),
    assetNodeId: integer('asset_node_id').references(() => assetsTree.id, { onDelete: 'set null' }),
    partCode: text('part_code').notNull().unique(),
    name: text('name').notNull(),
    category: text('category').notNull().default('مکانیکی'),
    unit: text('unit').notNull().default('عدد'),
    quantity: doublePrecision('quantity').notNull().default(0),
    minStock: doublePrecision('min_stock').notNull().default(2),
    location: text('location').default(''),
    unitCost: doublePrecision('unit_cost').notNull().default(0),
    notes: text('notes').default(''),
    customFields: text('custom_fields').notNull().default('{}'),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [index('idx_parts_node').on(t.assetNodeId), index('idx_parts_code').on(t.partCode)],
);

export const pmSchedules = pgTable(
  'pm_schedules',
  {
    id: serial('id').primaryKey(),
    assetNodeId: integer('asset_node_id')
      .notNull()
      .references(() => assetsTree.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    frequencyType: text('frequency_type').notNull().default('monthly'),
    intervalValue: integer('interval_value').notNull().default(1),
    checklistItems: text('checklist_items').notNull().default('[]'),
    estimatedMinutes: integer('estimated_minutes').notNull().default(60),
    assignedTo: text('assigned_to').default(''),
    nextDueDate: text('next_due_date').notNull(),
    isActive: integer('is_active').notNull().default(1),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [index('idx_pm_asset').on(t.assetNodeId)],
);

export const workOrders = pgTable(
  'work_orders',
  {
    id: serial('id').primaryKey(),
    woNumber: text('wo_number').notNull().unique(),
    docNumber: text('doc_number').default(''),
    assetNodeId: integer('asset_node_id')
      .notNull()
      .references(() => assetsTree.id, { onDelete: 'cascade' }),
    pmScheduleId: integer('pm_schedule_id').references(() => pmSchedules.id, { onDelete: 'set null' }),
    emLogId: integer('em_log_id'),
    woType: text('wo_type').notNull().default('PM'),
    discipline: text('discipline').notNull().default('عمومی'),
    title: text('title').notNull(),
    description: text('description').default(''),
    priority: text('priority').notNull().default('medium'),
    status: text('status').notNull().default('open'),
    assignedTo: text('assigned_to').default(''),
    assignedPersonnelIds: text('assigned_personnel_ids').notNull().default('[]'),
    createdBy: integer('created_by'),
    createdByName: text('created_by_name').default(''),
    resolvedBy: integer('resolved_by'),
    resolvedByName: text('resolved_by_name').default(''),
    dueDate: text('due_date').notNull(),
    completedAt: text('completed_at'),
    actualWorkHours: doublePrecision('actual_work_hours').notNull().default(0),
    consumedParts: text('consumed_parts').notNull().default('[]'),
    selectedActions: text('selected_actions').notNull().default('[]'),
    customFields: text('custom_fields').notNull().default('{}'),
    isArchived: integer('is_archived').notNull().default(0),
    closureStatus: text('closure_status').notNull().default('active'),
    closureStageIndex: integer('closure_stage_index').notNull().default(0),
    closureStepsJson: text('closure_steps_json').notNull().default('[]'),
    progressNotesJson: text('progress_notes_json').notNull().default('[]'),
    createdAt: text('created_at').notNull().default(''),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [
    index('idx_wo_asset').on(t.assetNodeId),
    index('idx_wo_status').on(t.status),
    index('idx_wo_archived').on(t.isArchived),
  ],
);

export const emLogs = pgTable(
  'em_logs',
  {
    id: serial('id').primaryKey(),
    docNumber: text('doc_number').default(''),
    assetNodeId: integer('asset_node_id')
      .notNull()
      .references(() => assetsTree.id, { onDelete: 'cascade' }),
    workOrderId: integer('work_order_id').references(() => workOrders.id, { onDelete: 'set null' }),
    txKey: text('tx_key').unique(),
    title: text('title').notNull(),
    disciplinesJson: text('disciplines_json').notNull().default('["عمومی"]'),
    taggedPersonnelIds: text('tagged_personnel_ids').notNull().default('[]'),
    failureMode: text('failure_mode').default(''),
    rootCause: text('root_cause').default(''),
    actionTaken: text('action_taken').default(''),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    downtimeMinutes: integer('downtime_minutes').notNull().default(0),
    workHours: doublePrecision('work_hours').notNull().default(0),
    reportedBy: text('reported_by').default(''),
    createdBy: integer('created_by'),
    createdByName: text('created_by_name').default(''),
    resolvedById: integer('resolved_by_id'),
    resolvedByName: text('resolved_by_name').default(''),
    customFields: text('custom_fields').notNull().default('{}'),
    isArchived: integer('is_archived').notNull().default(0),
    closureStatus: text('closure_status').notNull().default('active'),
    closureStageIndex: integer('closure_stage_index').notNull().default(0),
    closureStepsJson: text('closure_steps_json').notNull().default('[]'),
    progressNotesJson: text('progress_notes_json').notNull().default('[]'),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [
    index('idx_em_asset').on(t.assetNodeId),
    index('idx_em_archived').on(t.isArchived),
    uniqueIndex('uq_em_asset_started_title').on(t.assetNodeId, t.startedAt, t.title),
  ],
);

export const orgRoles = pgTable('org_roles', {
  id: serial('id').primaryKey(),
  title: text('title').notNull().unique(),
  hierarchyRank: integer('hierarchy_rank').notNull().default(10),
  parentRoleId: integer('parent_role_id').references((): AnyPgColumn => orgRoles.id, { onDelete: 'set null' }),
  defaultDuties: text('default_duties').default(''),
  defaultPermissionsJson: text('default_permissions_json').notNull().default('{}'),
  createdAt: text('created_at').notNull().default(''),
});

export const orgUnits = pgTable('org_units', {
  id: serial('id').primaryKey(),
  parentId: integer('parent_id').references((): AnyPgColumn => orgUnits.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  division: text('division').notNull().default('فنی و مهندسی'),
  managerRoleId: integer('manager_role_id').references(() => orgRoles.id, { onDelete: 'set null' }),
  description: text('description').default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull().default(''),
});

export const shifts = pgTable('shifts', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  startTime: text('start_time').notNull().default('07:00'),
  endTime: text('end_time').notNull().default('15:00'),
  notes: text('notes').default(''),
  createdAt: text('created_at').notNull().default(''),
});

export const shiftTypes = pgTable('shift_types', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  shiftCount: integer('shift_count').notNull().default(3),
  hoursPerShift: doublePrecision('hours_per_shift').notNull().default(8),
  cycleDays: integer('cycle_days').notNull().default(3),
  cycleStartDate: text('cycle_start_date').notNull().default('2026-01-01'),
  slotsJson: text('slots_json').notNull().default('[]'),
  notes: text('notes').default(''),
  createdAt: text('created_at').notNull().default(''),
});

export const shiftCodes = pgTable(
  'shift_codes',
  {
    id: serial('id').primaryKey(),
    shiftTypeId: integer('shift_type_id')
      .notNull()
      .references(() => shiftTypes.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    label: text('label').notNull().default(''),
    notes: text('notes').default(''),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [index('idx_shift_codes_type').on(t.shiftTypeId)],
);

export const shiftRotationEntries = pgTable(
  'shift_rotation_entries',
  {
    id: serial('id').primaryKey(),
    shiftTypeId: integer('shift_type_id')
      .notNull()
      .references(() => shiftTypes.id, { onDelete: 'cascade' }),
    dayIndex: integer('day_index').notNull().default(0),
    shiftCodeId: integer('shift_code_id')
      .notNull()
      .references(() => shiftCodes.id, { onDelete: 'cascade' }),
    slotKey: text('slot_key').notNull().default('OFF'),
  },
  (t) => [
    uniqueIndex('uq_shift_rot_entry').on(t.shiftTypeId, t.dayIndex, t.shiftCodeId),
    index('idx_shift_rot_type_day').on(t.shiftTypeId, t.dayIndex),
  ],
);

export const permissionGroups = pgTable('permission_groups', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  description: text('description').default(''),
  targetRoleId: integer('target_role_id').references(() => orgRoles.id, { onDelete: 'set null' }),
  permissionsJson: text('permissions_json').notNull().default('{}'),
  scopeMode: text('scope_mode').notNull().default('subordinate'),
  scopedOrgUnitIds: text('scoped_org_unit_ids').notNull().default('[]'),
  scopedAssetIds: text('scoped_asset_ids').notNull().default('[]'),
  approvalChainJson: text('approval_chain_json').notNull().default('[]'),
  createdBy: integer('created_by'),
  createdAt: text('created_at').notNull().default(''),
  updatedAt: text('updated_at').notNull().default(''),
});

export const personnel = pgTable(
  'personnel',
  {
    id: serial('id').primaryKey(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    personnelCode: text('personnel_code').notNull().unique(),
    roleId: integer('role_id').references(() => orgRoles.id, { onDelete: 'set null' }),
    shiftId: integer('shift_id').references(() => shifts.id, { onDelete: 'set null' }),
    shiftCodeId: integer('shift_code_id').references(() => shiftCodes.id, { onDelete: 'set null' }),
    orgUnitId: integer('org_unit_id').references(() => orgUnits.id, { onDelete: 'set null' }),
    supervisorId: integer('supervisor_id').references((): AnyPgColumn => personnel.id, { onDelete: 'set null' }),
    permissionGroupId: integer('permission_group_id').references(() => permissionGroups.id, { onDelete: 'set null' }),
    responsibilities: text('responsibilities').default(''),
    disciplineScope: text('discipline_scope').notNull().default('همه'),
    scopedOrgUnitIds: text('scoped_org_unit_ids').notNull().default('[]'),
    scopedAssetIds: text('scoped_asset_ids').notNull().default('[]'),
    approvalChainJson: text('approval_chain_json').notNull().default('[]'),
    hidePartsDetail: integer('hide_parts_detail').notNull().default(0),
    phone: text('phone').default(''),
    username: text('username').unique(),
    firebaseUid: text('firebase_uid').unique(),
    passwordHash: text('password_hash'),
    resetCodeHash: text('reset_code_hash').default(''),
    resetCodeExpiresAt: text('reset_code_expires_at').default(''),
    resetIssuedBy: integer('reset_issued_by'),
    permissionsJson: text('permissions_json').notNull().default('{}'),
    preferredLang: text('preferred_lang').notNull().default('fa'),
    timezone: text('timezone').notNull().default('Asia/Tehran'),
    customFields: text('custom_fields').notNull().default('{}'),
    isDeveloper: integer('is_developer').notNull().default(0),
    isActive: integer('is_active').notNull().default(1),
    approvalStatus: text('approval_status').notNull().default('approved'),
    approvedBy: integer('approved_by'),
    createdAt: text('created_at').notNull().default(''),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [
    index('idx_personnel_role').on(t.roleId),
    index('idx_personnel_shift').on(t.shiftId),
    index('idx_personnel_group').on(t.permissionGroupId),
  ],
);

// Granular per-user and per-session CRUD+ permission overrides
export const userPermissionOverrides = pgTable(
  'user_permission_overrides',
  {
    id: serial('id').primaryKey(),
    personnelId: integer('personnel_id')
      .notNull()
      .references(() => personnel.id, { onDelete: 'cascade' }),
    sessionTokenHash: text('session_token_hash').notNull().default(''),
    moduleKey: text('module_key').notNull(),
    canView: integer('can_view').notNull().default(1),
    canCreate: integer('can_create').notNull().default(0),
    canEdit: integer('can_edit').notNull().default(0),
    canDelete: integer('can_delete').notNull().default(0),
    canExport: integer('can_export').notNull().default(0),
    canImport: integer('can_import').notNull().default(0),
    canApprove: integer('can_approve').notNull().default(0),
    notes: text('notes').default(''),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [
    uniqueIndex('uq_user_perm_override').on(t.personnelId, t.sessionTokenHash, t.moduleKey),
    index('idx_perm_override_person').on(t.personnelId),
  ],
);

// Personnel Leave & Shift Swap/Replacement Log
export const personnelLeaveSwaps = pgTable(
  'personnel_leave_swaps',
  {
    id: serial('id').primaryKey(),
    personnelId: integer('personnel_id')
      .notNull()
      .references(() => personnel.id, { onDelete: 'cascade' }),
    replacementPersonnelId: integer('replacement_personnel_id').references(() => personnel.id, { onDelete: 'set null' }),
    requestType: text('request_type').notNull().default('leave'),
    shiftCodeId: integer('shift_code_id').references(() => shiftCodes.id, { onDelete: 'set null' }),
    slotKey: text('slot_key').default(''),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    startTime: text('start_time').default('00:00'),
    endTime: text('end_time').default('23:59'),
    totalHours: doublePrecision('total_hours').notNull().default(0),
    status: text('status').notNull().default('approved'),
    reason: text('reason').default(''),
    approvedBy: integer('approved_by'),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [
    index('idx_leave_dates').on(t.startDate, t.endDate),
    index('idx_leave_person').on(t.personnelId),
  ],
);

// Personnel Overtime Requests & Approvals
export const personnelOvertime = pgTable(
  'personnel_overtime',
  {
    id: serial('id').primaryKey(),
    personnelId: integer('personnel_id')
      .notNull()
      .references(() => personnel.id, { onDelete: 'cascade' }),
    overtimeDate: text('overtime_date').notNull(),
    startTime: text('start_time').notNull().default('16:30'),
    endTime: text('end_time').notNull().default('18:30'),
    hours: doublePrecision('hours').notNull().default(2),
    overtimeType: text('overtime_type').notNull().default('regular'),
    workOrderId: integer('work_order_id').references(() => workOrders.id, { onDelete: 'set null' }),
    assetNodeId: integer('asset_node_id').references(() => assetsTree.id, { onDelete: 'set null' }),
    reason: text('reason').default(''),
    status: text('status').notNull().default('pending'),
    approvedBy: integer('approved_by'),
    approvedAt: text('approved_at').default(''),
    reviewNotes: text('review_notes').default(''),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [
    index('idx_overtime_person').on(t.personnelId),
    index('idx_overtime_date').on(t.overtimeDate),
    index('idx_overtime_status').on(t.status),
  ],
);

export const assetResponsibilities = pgTable(
  'asset_responsibilities',
  {
    id: serial('id').primaryKey(),
    assetNodeId: integer('asset_node_id')
      .notNull()
      .references(() => assetsTree.id, { onDelete: 'cascade' }),
    personnelId: integer('personnel_id')
      .notNull()
      .references(() => personnel.id, { onDelete: 'cascade' }),
    responsibilityRole: text('responsibility_role').notNull().default('primary'),
    responsibilityTitle: text('responsibility_title').notNull().default('مسئول اصلی'),
    notes: text('notes').default(''),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [
    uniqueIndex('uq_asset_resp_entry').on(t.assetNodeId, t.personnelId, t.responsibilityTitle),
    index('idx_resp_asset').on(t.assetNodeId),
    index('idx_resp_person').on(t.personnelId),
  ],
);

export const workReports = pgTable(
  'work_reports',
  {
    id: serial('id').primaryKey(),
    personnelId: integer('personnel_id').references(() => personnel.id, { onDelete: 'set null' }),
    personnelName: text('personnel_name').notNull().default(''),
    assetNodeId: integer('asset_node_id')
      .notNull()
      .references(() => assetsTree.id, { onDelete: 'cascade' }),
    workOrderId: integer('work_order_id').references(() => workOrders.id, { onDelete: 'set null' }),
    emLogId: integer('em_log_id').references(() => emLogs.id, { onDelete: 'set null' }),
    reportType: text('report_type').notNull().default('EM'),
    discipline: text('discipline').notNull().default('عمومی'),
    title: text('title').notNull(),
    stopStartedAt: text('stop_started_at').default(''),
    stopEndedAt: text('stop_ended_at').default(''),
    downtimeMinutes: integer('downtime_minutes').notNull().default(0),
    workStartedAt: text('work_started_at').default(''),
    workEndedAt: text('work_ended_at').default(''),
    workHours: doublePrecision('work_hours').notNull().default(0),
    stopReason: text('stop_reason').default(''),
    actionTaken: text('action_taken').default(''),
    notes: text('notes').default(''),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [index('idx_wr_person').on(t.personnelId), index('idx_wr_asset').on(t.assetNodeId)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    recipientPersonnelId: integer('recipient_personnel_id')
      .notNull()
      .references(() => personnel.id, { onDelete: 'cascade' }),
    emLogId: integer('em_log_id').references(() => emLogs.id, { onDelete: 'cascade' }),
    workOrderId: integer('work_order_id').references(() => workOrders.id, { onDelete: 'cascade' }),
    assetNodeId: integer('asset_node_id').references(() => assetsTree.id, { onDelete: 'cascade' }),
    partRequisitionId: integer('part_requisition_id'),
    purchaseRequestId: integer('purchase_request_id'),
    linkForm: text('link_form').default(''),
    title: text('title').notNull(),
    message: text('message').notNull(),
    disciplinesJson: text('disciplines_json').notNull().default('[]'),
    notificationRole: text('notification_role').notNull().default('technician'),
    isRead: integer('is_read').notNull().default(0),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [index('idx_notif_recipient').on(t.recipientPersonnelId, t.isRead)],
);

export const userSessions = pgTable('user_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  personnelId: integer('personnel_id')
    .notNull()
    .references(() => personnel.id, { onDelete: 'cascade' }),
  sessionOverridesJson: text('session_overrides_json').notNull().default('{}'),
  createdAt: text('created_at').notNull().default(''),
  expiresAt: text('expires_at').notNull(),
});

// External disk / Object Storage file metadata (no blobs stored in DB)
export const attachments = pgTable(
  'attachments',
  {
    id: serial('id').primaryKey(),
    entityType: text('entity_type').notNull(),
    entityId: integer('entity_id').notNull(),
    storageBackend: text('storage_backend').notNull().default('disk'),
    objectKey: text('object_key').notNull().unique(),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull().default('application/octet-stream'),
    sizeBytes: integer('size_bytes').notNull().default(0),
    sha256: text('sha256').notNull().default(''),
    uploadedBy: integer('uploaded_by').references(() => personnel.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [index('idx_attach_entity').on(t.entityType, t.entityId)],
);

// Forensic application log table (strictly visible to Developer only)
export const appLogs = pgTable(
  'app_logs',
  {
    id: serial('id').primaryKey(),
    level: text('level').notNull().default('ERROR'),
    category: text('category').notNull().default('runtime'),
    module: text('module').default(''),
    filePath: text('file_path').default(''),
    lineNumber: integer('line_number').notNull().default(0),
    functionName: text('function_name').default(''),
    message: text('message').notNull(),
    tracebackText: text('traceback_text').default(''),
    userId: integer('user_id'),
    username: text('username').default(''),
    sessionPrefix: text('session_prefix').default(''),
    requestMethod: text('request_method').default(''),
    requestPath: text('request_path').default(''),
    actionName: text('action_name').default(''),
    errorSignature: text('error_signature').default(''),
    paramsJson: text('params_json').default('{}'),
    clientContext: text('client_context').default(''),
    environment: text('environment').default('server'),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [
    index('idx_logs_cat_lvl').on(t.category, t.level),
    index('idx_logs_created').on(t.createdAt),
    index('idx_logs_sig').on(t.errorSignature),
  ],
);

// Dynamic extensibility: custom fields, bi-directional webhooks, and external API keys
export const customFieldDefinitions = pgTable(
  'custom_field_definitions',
  {
    id: serial('id').primaryKey(),
    entityType: text('entity_type').notNull(),
    fieldKey: text('field_key').notNull(),
    labelFa: text('label_fa').notNull(),
    labelEn: text('label_en').notNull().default(''),
    fieldType: text('field_type').notNull().default('text'),
    optionsJson: text('options_json').notNull().default('[]'),
    isRequired: integer('is_required').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [uniqueIndex('uq_custom_field_def').on(t.entityType, t.fieldKey)],
);

export const webhooks = pgTable('webhooks', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  targetUrl: text('target_url').notNull(),
  eventType: text('event_type').notNull().default('*'),
  secretHmac: text('secret_hmac').notNull().default(''),
  headersJson: text('headers_json').notNull().default('{}'),
  fieldMappingJson: text('field_mapping_json').notNull().default('{}'),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull().default(''),
});

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: serial('id').primaryKey(),
    webhookId: integer('webhook_id')
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    payloadJson: text('payload_json').notNull(),
    responseStatus: integer('response_status').notNull().default(0),
    responseBody: text('response_body').default(''),
    success: integer('success').notNull().default(0),
    deliveredAt: text('delivered_at').notNull().default(''),
  },
  (t) => [index('idx_wh_delivery_hook').on(t.webhookId)],
);

export const apiKeys = pgTable('api_keys', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  scopesJson: text('scopes_json').notNull().default('["read"]'),
  createdBy: integer('created_by').references(() => personnel.id, { onDelete: 'set null' }),
  isActive: integer('is_active').notNull().default(1),
  lastUsedAt: text('last_used_at').default(''),
  createdAt: text('created_at').notNull().default(''),
});

export const personnelDossiers = pgTable('personnel_dossiers', {
  id: serial('id').primaryKey(),
  personnelId: integer('personnel_id')
    .notNull()
    .unique()
    .references(() => personnel.id, { onDelete: 'cascade' }),
  nationalCode: text('national_code').default(''),
  insuranceNo: text('insurance_no').default(''),
  contractType: text('contract_type').notNull().default('تمام‌وقت'),
  hireDate: text('hire_date').default(''),
  education: text('education').default(''),
  jobGrade: text('job_grade').default(''),
  bankAccount: text('bank_account').default(''),
  emergencyContact: text('emergency_contact').default(''),
  adminNotes: text('admin_notes').default(''),
  disciplinaryNotes: text('disciplinary_notes').default(''),
  updatedBy: integer('updated_by').references(() => personnel.id, { onDelete: 'set null' }),
  updatedAt: text('updated_at').notNull().default(''),
});

export const warehouseDocuments = pgTable(
  'warehouse_documents',
  {
    id: serial('id').primaryKey(),
    docNumber: text('doc_number').notNull().unique(),
    docType: text('doc_type').notNull().default('adjust'),
    refType: text('ref_type').default(''),
    refId: integer('ref_id'),
    title: text('title').notNull().default(''),
    notes: text('notes').default(''),
    createdBy: integer('created_by').references(() => personnel.id, { onDelete: 'set null' }),
    createdByName: text('created_by_name').default(''),
    docDate: text('doc_date').notNull().default(''),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [index('idx_wh_doc_type').on(t.docType), index('idx_wh_doc_date').on(t.docDate)],
);

export const warehouseDocumentItems = pgTable(
  'warehouse_document_items',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .notNull()
      .references(() => warehouseDocuments.id, { onDelete: 'cascade' }),
    sparePartId: integer('spare_part_id')
      .notNull()
      .references(() => spareParts.id, { onDelete: 'cascade' }),
    qtyBefore: doublePrecision('qty_before').notNull().default(0),
    qtyDelta: doublePrecision('qty_delta').notNull().default(0),
    qtyAfter: doublePrecision('qty_after').notNull().default(0),
    unitCost: doublePrecision('unit_cost').notNull().default(0),
    notes: text('notes').default(''),
  },
  (t) => [index('idx_wh_doc_items_doc').on(t.documentId), index('idx_wh_doc_items_part').on(t.sparePartId)],
);

export const warehouseAudits = pgTable('warehouse_audits', {
  id: serial('id').primaryKey(),
  auditNumber: text('audit_number').notNull().unique(),
  title: text('title').notNull(),
  status: text('status').notNull().default('submitted'),
  docNumber: text('doc_number').default(''),
  notes: text('notes').default(''),
  conductedBy: integer('conducted_by').references(() => personnel.id, { onDelete: 'set null' }),
  conductedByName: text('conducted_by_name').default(''),
  auditedAt: text('audited_at').notNull().default(''),
  createdAt: text('created_at').notNull().default(''),
});

export const warehouseAuditItems = pgTable(
  'warehouse_audit_items',
  {
    id: serial('id').primaryKey(),
    auditId: integer('audit_id')
      .notNull()
      .references(() => warehouseAudits.id, { onDelete: 'cascade' }),
    sparePartId: integer('spare_part_id')
      .notNull()
      .references(() => spareParts.id, { onDelete: 'cascade' }),
    systemQty: doublePrecision('system_qty').notNull().default(0),
    countedQty: doublePrecision('counted_qty').notNull().default(0),
    varianceQty: doublePrecision('variance_qty').notNull().default(0),
    reason: text('reason').default(''),
  },
  (t) => [index('idx_wh_audit_items_audit').on(t.auditId)],
);

export const partRequisitions = pgTable(
  'part_requisitions',
  {
    id: serial('id').primaryKey(),
    reqNumber: text('req_number').notNull().unique(),
    workOrderId: integer('work_order_id').references(() => workOrders.id, { onDelete: 'set null' }),
    emLogId: integer('em_log_id').references(() => emLogs.id, { onDelete: 'set null' }),
    assetNodeId: integer('asset_node_id')
      .notNull()
      .references(() => assetsTree.id, { onDelete: 'cascade' }),
    sparePartId: integer('spare_part_id')
      .notNull()
      .references(() => spareParts.id, { onDelete: 'cascade' }),
    requestedQty: doublePrecision('requested_qty').notNull().default(1),
    deliveredQty: doublePrecision('delivered_qty').notNull().default(0),
    requesterId: integer('requester_id')
      .notNull()
      .references(() => personnel.id, { onDelete: 'cascade' }),
    requesterName: text('requester_name').default(''),
    priority: text('priority').notNull().default('normal'),
    notes: text('notes').default(''),
    status: text('status').notNull().default('pending'),
    currentStageIndex: integer('current_stage_index').notNull().default(0),
    approvalStepsJson: text('approval_steps_json').notNull().default('[]'),
    warehouseDocId: integer('warehouse_doc_id').references(() => warehouseDocuments.id, { onDelete: 'set null' }),
    deliveredBy: integer('delivered_by').references(() => personnel.id, { onDelete: 'set null' }),
    deliveredAt: text('delivered_at').default(''),
    createdAt: text('created_at').notNull().default(''),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [
    index('idx_part_req_status').on(t.status),
    index('idx_part_req_wo').on(t.workOrderId),
    index('idx_part_req_requester').on(t.requesterId),
  ],
);

export const purchaseRequests = pgTable(
  'purchase_requests',
  {
    id: serial('id').primaryKey(),
    prNumber: text('pr_number').notNull().unique(),
    sparePartId: integer('spare_part_id').references(() => spareParts.id, { onDelete: 'set null' }),
    partCode: text('part_code').default(''),
    partName: text('part_name').notNull(),
    category: text('category').notNull().default('مکانیکی'),
    unit: text('unit').notNull().default('عدد'),
    requestedQty: doublePrecision('requested_qty').notNull().default(1),
    receivedQty: doublePrecision('received_qty').notNull().default(0),
    estimatedUnitCost: doublePrecision('estimated_unit_cost').notNull().default(0),
    vendorName: text('vendor_name').default(''),
    assetNodeId: integer('asset_node_id').references(() => assetsTree.id, { onDelete: 'set null' }),
    partRequisitionId: integer('part_requisition_id').references(() => partRequisitions.id, { onDelete: 'set null' }),
    requesterId: integer('requester_id')
      .notNull()
      .references(() => personnel.id, { onDelete: 'cascade' }),
    requesterName: text('requester_name').default(''),
    urgency: text('urgency').notNull().default('normal'),
    justification: text('justification').default(''),
    status: text('status').notNull().default('pending'),
    currentStageIndex: integer('current_stage_index').notNull().default(0),
    approvalStepsJson: text('approval_steps_json').notNull().default('[]'),
    warehouseDocId: integer('warehouse_doc_id').references(() => warehouseDocuments.id, { onDelete: 'set null' }),
    receivedBy: integer('received_by').references(() => personnel.id, { onDelete: 'set null' }),
    receivedAt: text('received_at').default(''),
    createdAt: text('created_at').notNull().default(''),
    updatedAt: text('updated_at').notNull().default(''),
  },
  (t) => [index('idx_purchase_req_status').on(t.status), index('idx_purchase_req_requester').on(t.requesterId)],
);

export const systemSettings = pgTable('system_settings', {
  settingKey: text('setting_key').primaryKey(),
  settingJson: text('setting_json').notNull().default('{}'),
  updatedBy: integer('updated_by'),
  updatedAt: text('updated_at').notNull().default(''),
});

export const systemVersions = pgTable('system_versions', {
  id: serial('id').primaryKey(),
  version: text('version').notNull().unique(),
  releaseDate: text('release_date').notNull(),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  changesJson: text('changes_json').notNull(),
  docFilename: text('doc_filename').notNull(),
});

export const documentEditHistory = pgTable(
  'document_edit_history',
  {
    id: serial('id').primaryKey(),
    entityType: text('entity_type').notNull(),
    entityId: integer('entity_id').notNull(),
    docNumber: text('doc_number').default(''),
    editedBy: integer('edited_by').references(() => personnel.id, { onDelete: 'set null' }),
    editedByName: text('edited_by_name').default(''),
    editorRole: text('editor_role').default(''),
    channel: text('channel').notNull().default('form_edit'),
    summary: text('summary').default(''),
    changesJson: text('changes_json').notNull().default('[]'),
    editedAt: text('edited_at').notNull().default(''),
  },
  (t) => [index('idx_edit_hist_entity').on(t.entityType, t.entityId)],
);

export const archiveRecords = pgTable(
  'archive_records',
  {
    id: serial('id').primaryKey(),
    category: text('category').notNull(),
    actionType: text('action_type').notNull().default('create'),
    entityType: text('entity_type').notNull(),
    entityId: integer('entity_id'),
    docNumber: text('doc_number').default(''),
    title: text('title').notNull(),
    summary: text('summary').default(''),
    actorId: integer('actor_id').references(() => personnel.id, { onDelete: 'set null' }),
    actorName: text('actor_name').default(''),
    actorRole: text('actor_role').default(''),
    channel: text('channel').notNull().default('form'),
    orgUnitId: integer('org_unit_id').references(() => orgUnits.id, { onDelete: 'set null' }),
    assetNodeId: integer('asset_node_id').references(() => assetsTree.id, { onDelete: 'set null' }),
    discipline: text('discipline').default(''),
    detailsJson: text('details_json').notNull().default('{}'),
    eventDate: text('event_date').notNull().default(''),
    createdAt: text('created_at').notNull().default(''),
  },
  (t) => [
    index('idx_arch_cat').on(t.category),
    index('idx_arch_entity').on(t.entityType, t.entityId),
    index('idx_arch_unit').on(t.orgUnitId),
    index('idx_arch_asset').on(t.assetNodeId),
    index('idx_arch_date').on(t.eventDate),
  ],
);
