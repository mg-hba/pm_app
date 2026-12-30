import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { canUserDo, DEFAULT_PREFS, formatDate, formatDateTime, type UserLocalePrefs } from '../../i18n';
import type {
  ApprovalChainStep,
  AssetNode,
  AssetResponsibility,
  LeaveSwapItem,
  OrgRole,
  OrgUnit,
  PermissionAction,
  PermissionGroup,
  PermissionOverrideItem,
  PersonnelMember,
  ShiftCodeItem,
  ShiftItem,
  ShiftRosterResponse,
  ShiftSlot,
  ShiftTypeItem,
  UserPermissions,
} from '../../types/pm';
import { getCurrentTehranDateIso, getCurrentTehranTimeHm } from '../../utils/jalali';
import { JalaliDatePicker } from '../JalaliDatePicker';
import { SectionDataTools } from '../SectionDataTools';
import { TreeBrowser } from '../TreeBrowser';

const DEFAULT_ACTIONS: PermissionAction[] = ['view', 'create', 'edit', 'delete', 'export', 'import', 'approve'];
const ACTION_LABELS_FA: Record<PermissionAction, string> = {
  view: 'مشاهده',
  create: 'ثبت',
  edit: 'ویرایش',
  delete: 'حذف',
  export: 'خروجی',
  import: 'ایمپورت',
  approve: 'تایید',
};

const RESPONSIBILITY_ROLES = [
  { key: 'primary', label: 'مسئول اصلی' },
  { key: 'backup', label: 'پشتیبان' },
  { key: 'inspector', label: 'بازرس فنی' },
  { key: 'operator', label: 'اپراتور دستگاه' },
  { key: 'technical', label: 'مسئول تعمیرات' },
] as const;

const APPROVER_MODE_LABELS: Array<{ key: ApprovalChainStep['approver_mode']; label: string }> = [
  { key: 'direct_supervisor', label: 'سرپرست / مدیر مستقیم' },
  { key: 'unit_manager', label: 'مدیر واحد سازمانی' },
  { key: 'upper_manager', label: 'مدیر بالادستی (رده ۱ و ۲)' },
  { key: 'role', label: 'سمت مشخص' },
  { key: 'person', label: 'فرد مشخص' },
];

interface PersonnelOrgBodyProps {
  initialRoles: OrgRole[];
  initialShifts: ShiftItem[];
  initialShiftTypes?: ShiftTypeItem[];
  initialShiftCodes?: ShiftCodeItem[];
  initialRoster?: ShiftRosterResponse | null;
  disciplines?: string[];
  initialPersonnel: PersonnelMember[];
  initialPendingApprovals?: PersonnelMember[];
  initialLeaveSwaps?: LeaveSwapItem[];
  initialPermissionGroups?: PermissionGroup[];
  initialResponsibilities: AssetResponsibility[];
  initialOrgUnitsTree?: OrgUnit[];
  initialOrgUnitsFlat?: OrgUnit[];
  orgDivisions?: string[];
  assets: AssetNode[];
  assetsTree?: AssetNode[];
  permissionModules: Array<{ key: string; label: string }>;
  permissionActions?: PermissionAction[];
  canApproveUsers?: boolean;
  currentUserIsDeveloper?: boolean;
  currentUser?: PersonnelMember | null;
  prefs?: UserLocalePrefs;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
  onRefreshAppAuth?: () => void;
}

const DEFAULT_DIVISIONS = [
  'مدیریت ارشد',
  'فنی و مهندسی',
  'تولید',
  'کنترل کیفی (QC)',
  'برق و ابزاردقیق',
  'مکانیک و هیدرولیک',
  'انبار و تدارکات',
  'فناوری اطلاعات (IT)',
  'ایمنی و بهداشت (HSE)',
];

const QUICK_TASK_PRESETS = [
  'مدیرعامل',
  'مدیر تولید',
  'مدیر فنی',
  'سرپرست بخش',
  'اپراتور بهره‌برداری',
  'مسئول مکانیک',
  'مسئول برق',
  'کنترل کیفی (QC)',
];

function flatAssetsToTree(flat: AssetNode[]): AssetNode[] {
  const byId: Record<number, AssetNode> = {};
  const roots: AssetNode[] = [];
  for (const n of flat) {
    byId[n.id] = { ...n, children: [] };
  }
  for (const n of flat) {
    if (n.parent_id && byId[n.parent_id]) {
      byId[n.parent_id].children!.push(byId[n.id]);
    } else {
      roots.push(byId[n.id]);
    }
  }
  return roots;
}

export function PersonnelOrgBody({
  initialRoles,
  initialShifts,
  initialShiftTypes = [],
  initialShiftCodes = [],
  initialRoster = null,
  disciplines = ['همه', 'برقی', 'مکانیکی', 'هیدرولیک', 'ابزار دقیق', 'تاسیسات', 'نرم‌افزار / PLC'],
  initialPersonnel,
  initialPendingApprovals = [],
  initialPermissionGroups = [],
  initialResponsibilities,
  initialOrgUnitsTree = [],
  initialOrgUnitsFlat = [],
  orgDivisions = DEFAULT_DIVISIONS,
  assets,
  assetsTree: propAssetsTree,
  permissionModules,
  permissionActions = DEFAULT_ACTIONS,
  canApproveUsers = false,
  currentUserIsDeveloper = false,
  currentUser = null,
  prefs = DEFAULT_PREFS,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
  onRefreshAppAuth,
}: PersonnelOrgBodyProps) {
  const canCreate = !currentUser || canUserDo(currentUser, 'personnel_org', 'create');
  const canEdit = !currentUser || canUserDo(currentUser, 'personnel_org', 'edit');
  const canDelete = !currentUser || canUserDo(currentUser, 'personnel_org', 'delete');
  const isApprover = Boolean(
    canApproveUsers ||
      currentUserIsDeveloper ||
      currentUser?.permissions?.is_admin ||
      (currentUser && canUserDo(currentUser, 'personnel_org', 'approve')),
  );
  const resolvedAssetsTree =
    propAssetsTree && propAssetsTree.length > 0 ? propAssetsTree : flatAssetsToTree(assets);

  const [tab, setTab] = useState<
    'org_tree' | 'approvals' | 'personnel' | 'permission_groups' | 'roles' | 'shifts' | 'responsibilities'
  >(initialPendingApprovals.length > 0 && isApprover ? 'approvals' : 'org_tree');

  const [roles, setRoles] = useState<OrgRole[]>(initialRoles);
  const [shifts, setShifts] = useState<ShiftItem[]>(initialShifts);
  const [shiftTypes, setShiftTypes] = useState<ShiftTypeItem[]>(initialShiftTypes);
  const [shiftCodes, setShiftCodes] = useState<ShiftCodeItem[]>(initialShiftCodes);
  const [roster, setRoster] = useState<ShiftRosterResponse | null>(initialRoster);
  const [personnel, setPersonnel] = useState<PersonnelMember[]>(initialPersonnel);
  const [permissionGroups, setPermissionGroups] = useState<PermissionGroup[]>(initialPermissionGroups);
  const [orgUnitsTree, setOrgUnitsTree] = useState<OrgUnit[]>(initialOrgUnitsTree);
  const [orgUnitsFlat, setOrgUnitsFlat] = useState<OrgUnit[]>(initialOrgUnitsFlat);
  const [responsibilities, setResponsibilities] = useState<AssetResponsibility[]>(initialResponsibilities);
  const [selectedAssetResps, setSelectedAssetResps] = useState<AssetResponsibility[]>([]);

  // Org Unit Tree Draft
  const [divisionFilter, setDivisionFilter] = useState<string>('همه');
  const [selectedOrgUnit, setSelectedOrgUnit] = useState<OrgUnit | null>(initialOrgUnitsFlat[0] ?? null);
  const [editOrgId, setEditOrgId] = useState<number | null>(initialOrgUnitsFlat[0]?.id ?? null);
  const [orgName, setOrgName] = useState(initialOrgUnitsFlat[0]?.name ?? '');
  const [orgCode, setOrgCode] = useState(initialOrgUnitsFlat[0]?.code ?? '');
  const [orgDivision, setOrgDivision] = useState(initialOrgUnitsFlat[0]?.division ?? orgDivisions[0] ?? 'فنی و مهندسی');
  const [orgParentId, setOrgParentId] = useState<string>(
    initialOrgUnitsFlat[0]?.parent_id ? String(initialOrgUnitsFlat[0].parent_id) : '',
  );
  const [orgManagerRoleId, setOrgManagerRoleId] = useState<string>(
    initialOrgUnitsFlat[0]?.manager_role_id ? String(initialOrgUnitsFlat[0].manager_role_id) : '',
  );
  const [orgDesc, setOrgDesc] = useState(initialOrgUnitsFlat[0]?.description ?? '');

  // Approvals local state per pending user
  const [approvalDrafts, setApprovalDrafts] = useState<
    Record<
      number,
      {
        role_id: string;
        shift_id: string;
        shift_code_id: string;
        org_unit_id: string;
        supervisor_id: string;
        permission_group_id: string;
        discipline_scope: string;
        scoped_org_unit_ids: number[];
        scoped_asset_ids: number[];
        approval_chain: ApprovalChainStep[];
        hide_parts_detail: boolean;
        modules: string[];
        can_edit: boolean;
        can_delete: boolean;
        is_admin: boolean;
      }
    >
  >({});

  // Personnel Draft
  const [editPersonId, setEditPersonId] = useState<number | null>(null);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [personnelCode, setPersonnelCode] = useState('');
  const [roleId, setRoleId] = useState<string>(initialRoles[0] ? String(initialRoles[0].id) : '');
  const [shiftId, setShiftId] = useState<string>(initialShifts[0] ? String(initialShifts[0].id) : '');
  const [shiftCodeId, setShiftCodeId] = useState<string>(
    initialShiftCodes[0] ? String(initialShiftCodes[0].id) : '',
  );
  const [personOrgUnitId, setPersonOrgUnitId] = useState<string>(
    initialOrgUnitsFlat[0] ? String(initialOrgUnitsFlat[0].id) : '',
  );
  const [supervisorId, setSupervisorId] = useState<string>('');
  const [personPermGroupId, setPersonPermGroupId] = useState<string>('');
  const [disciplineScope, setDisciplineScope] = useState<string>('همه');
  const [scopedOrgUnitIds, setScopedOrgUnitIds] = useState<number[]>([]);
  const [scopedAssetIds, setScopedAssetIds] = useState<number[]>([]);
  const [personApprovalChain, setPersonApprovalChain] = useState<ApprovalChainStep[]>([]);
  const [hidePartsDetail, setHidePartsDetail] = useState<boolean>(false);
  const [personDuties, setPersonDuties] = useState('');
  const [phone, setPhone] = useState('');
  const [enableLogin, setEnableLogin] = useState(false);
  const [password, setPassword] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [personSearch, setPersonSearch] = useState('');
  const [perms, setPerms] = useState<UserPermissions>({
    modules: permissionModules.filter((m) => m.key !== 'personnel_org').map((m) => m.key),
    can_edit: true,
    can_delete: false,
    is_admin: false,
  });

  // Permission Groups («ایجاد دسترسی‌های گروهی») State
  const [editGroupId, setEditGroupId] = useState<number | null>(null);
  const [grpName, setGrpName] = useState('');
  const [grpDesc, setGrpDesc] = useState('');
  const [grpTargetRoleId, setGrpTargetRoleId] = useState('');
  const [grpScopeMode, setGrpScopeMode] = useState<'subordinate' | 'unit' | 'all'>('subordinate');
  const [grpScopedOrgUnitIds, setGrpScopedOrgUnitIds] = useState<number[]>([]);
  const [grpScopedAssetIds, setGrpScopedAssetIds] = useState<number[]>([]);
  const [grpIsAdmin, setGrpIsAdmin] = useState(false);
  const [grpActions, setGrpActions] = useState<Record<string, Record<PermissionAction, boolean>>>(() => {
    const out: Record<string, Record<PermissionAction, boolean>> = {};
    permissionModules.forEach((m) => {
      out[m.key] = {
        view: m.key !== 'personnel_org' && m.key !== 'developer',
        create: false,
        edit: false,
        delete: false,
        export: false,
        import: false,
        approve: false,
      };
    });
    return out;
  });
  const [grpApprovalChain, setGrpApprovalChain] = useState<ApprovalChainStep[]>([]);
  const [applyTargetGroupId, setApplyTargetGroupId] = useState<number | null>(initialPermissionGroups[0]?.id ?? null);
  const [applyPersonIds, setApplyPersonIds] = useState<number[]>([]);
  const [applyRoleId, setApplyRoleId] = useState<string>('');
  const [applyOrgUnitId, setApplyOrgUnitId] = useState<string>('');
  const [applyBusy, setApplyBusy] = useState(false);

  // Role Draft
  const [editRoleId, setEditRoleId] = useState<number | null>(null);
  const [roleTitle, setRoleTitle] = useState('');
  const [roleRank, setRoleRank] = useState<number>(5);
  const [parentRoleId, setParentRoleId] = useState<string>('');
  const [roleDuties, setRoleDuties] = useState('');
  const [showQuickRole, setShowQuickRole] = useState(false);
  const [quickRoleTitle, setQuickRoleTitle] = useState('');
  const [quickRoleRank, setQuickRoleRank] = useState<number>(5);

  // Configurable Shift Type + Rotation Sequence State (clean empty defaults when zero shifts exist)
  const [editShiftTypeId, setEditShiftTypeId] = useState<number | null>(
    initialShiftTypes[0]?.id ?? null,
  );
  const [stName, setStName] = useState(initialShiftTypes[0]?.name ?? '');
  const [stShiftCount, setStShiftCount] = useState<number>(initialShiftTypes[0]?.shift_count ?? 3);
  const [stHoursPerShift, setStHoursPerShift] = useState<number>(initialShiftTypes[0]?.hours_per_shift ?? 8);
  const [stCycleDays, setStCycleDays] = useState<number>(initialShiftTypes[0]?.cycle_days ?? 3);
  const [stCycleStart, setStCycleStart] = useState<string>(
    initialShiftTypes[0]?.cycle_start_date ?? getCurrentTehranDateIso(),
  );
  const [stNotes, setStNotes] = useState<string>(initialShiftTypes[0]?.notes ?? '');
  const [stSlots, setStSlots] = useState<ShiftSlot[]>(initialShiftTypes[0]?.slots ?? []);
  const [stCodes, setStCodes] = useState<Array<{ code: string; label: string }>>(
    initialShiftTypes[0]?.codes?.map((c) => ({ code: c.code, label: c.label })) ?? [],
  );
  const [stRotationMap, setStRotationMap] = useState<Record<string, string>>(() => {
    const m: Record<string, string> = {};
    const first = initialShiftTypes[0];
    if (first) {
      const codeById: Record<number, string> = {};
      first.codes.forEach((c) => {
        codeById[c.id] = c.code;
      });
      first.rotation_entries.forEach((en) => {
        const codeStr = en.code || (en.shift_code_id ? codeById[en.shift_code_id] : '');
        if (codeStr) m[`${en.day_index}:${codeStr}`] = en.slot_key;
      });
    }
    return m;
  });

  // Roster calculator controls
  const [rosterDate, setRosterDate] = useState(getCurrentTehranDateIso);
  const [rosterTime, setRosterTime] = useState(getCurrentTehranTimeHm);
  const [rosterDays, setRosterDays] = useState<number>(7);
  const [rosterOrgUnitId, setRosterOrgUnitId] = useState<string>('');
  const [showLegacyShifts, setShowLegacyShifts] = useState(false);

  // Legacy Shift Draft
  const [editShiftId, setEditShiftId] = useState<number | null>(null);
  const [shiftName, setShiftName] = useState('');
  const [shiftStart, setShiftStart] = useState('07:00');
  const [shiftEnd, setShiftEnd] = useState('15:00');
  const [shiftNotes, setShiftNotes] = useState('');

  // Recovery Code Banner State (24h one-time password recovery token)
  const [recoveryBanner, setRecoveryBanner] = useState<{
    personnel_id: number;
    personnel_code: string;
    target_name: string;
    recovery_code: string;
    expires_at: string;
    expires_at_jalali: string;
  } | null>(null);
  const [issuingRecoveryId, setIssuingRecoveryId] = useState<number | null>(null);

  // Granular Per-User / Per-Session Permission Overrides
  const [overridesList, setOverridesList] = useState<PermissionOverrideItem[]>([]);
  const [activeSessions, setActiveSessions] = useState<
    Array<{ session_token_hash: string; session_prefix: string; created_at: string; expires_at: string }>
  >([]);
  const [overrideScopeSession, setOverrideScopeSession] = useState<string>('');
  const [showGranularMatrix, setShowGranularMatrix] = useState<boolean>(false);

  // Responsibility Link Draft (TreeBrowser + Cascading)
  const [respAssetId, setRespAssetId] = useState<number>(
    assets.find((a) => a.level >= 2)?.id || assets[0]?.id || 1,
  );
  const [respPersonId, setRespPersonId] = useState<number>(initialPersonnel[0]?.id || 1);
  const [respRole, setRespRole] = useState<string>('primary');
  const [respTitle, setRespTitle] = useState('');
  const [respNotes, setRespNotes] = useState('');
  const [showAllDirectResp, setShowAllDirectResp] = useState(false);

  const pendingApprovals = personnel.filter((p) => p.approval_status === 'pending');

  const refreshAll = async () => {
    const [rRes, sRes, stRes, scRes, pRes, respRes, ouRes, pgRes, rosterRes] = await Promise.all([
      api.listRoles(),
      api.listShifts(),
      api.listShiftTypes(),
      api.listShiftCodes(),
      api.listPersonnel(),
      api.listResponsibilities(undefined, false),
      api.listOrgUnits(),
      api.listPermissionGroups().catch(() => ({ items: [] as PermissionGroup[] })),
      api.calculateShiftRoster({
        date: rosterDate,
        time: rosterTime,
        days: rosterDays,
        org_unit_id: rosterOrgUnitId || undefined,
      }),
    ]);
    setRoles(rRes.items);
    setShifts(sRes.items);
    setShiftTypes(stRes.items);
    setShiftCodes(scRes.items);
    setPersonnel(pRes.items);
    setResponsibilities(respRes.items);
    setOrgUnitsTree(ouRes.tree);
    setOrgUnitsFlat(ouRes.flat);
    setPermissionGroups(pgRes.items);
    if (!applyTargetGroupId && pgRes.items[0]) {
      setApplyTargetGroupId(pgRes.items[0].id);
    }
    setRoster(rosterRes);
    if (respAssetId) {
      const selRes = await api.listResponsibilities(respAssetId, true);
      setSelectedAssetResps(selRes.items);
    }
  };

  useEffect(() => {
    if (initialPermissionGroups.length === 0) {
      void api
        .listPermissionGroups()
        .then((res) => {
          setPermissionGroups(res.items);
          if (res.items[0]) setApplyTargetGroupId((prev) => prev ?? res.items[0].id);
        })
        .catch(() => {});
    }
  }, [initialPermissionGroups.length]);

  const loadOverridesForPerson = async (personId: number) => {
    try {
      const res = await api.listPermissionOverrides(personId);
      setOverridesList(res.items);
      setActiveSessions(res.active_sessions);
    } catch {
      setOverridesList([]);
      setActiveSessions([]);
    }
  };

  useEffect(() => {
    if (respAssetId) {
      void api
        .listResponsibilities(respAssetId, true)
        .then((res) => setSelectedAssetResps(res.items))
        .catch(() => {
          // ignore
        });
    }
  }, [respAssetId]);

  const loadShiftTypeIntoEditor = (st: ShiftTypeItem) => {
    setEditShiftTypeId(st.id);
    setStName(st.name);
    setStShiftCount(st.shift_count);
    setStHoursPerShift(st.hours_per_shift);
    setStCycleDays(st.cycle_days);
    setStCycleStart(st.cycle_start_date);
    setStNotes(st.notes || '');
    setStSlots(st.slots);
    setStCodes(st.codes.map((c) => ({ code: c.code, label: c.label })));
    const codeById: Record<number, string> = {};
    st.codes.forEach((c) => {
      codeById[c.id] = c.code;
    });
    const nextMap: Record<string, string> = {};
    st.rotation_entries.forEach((en) => {
      const cstr = en.code || (en.shift_code_id ? codeById[en.shift_code_id] : '');
      if (cstr) nextMap[`${en.day_index}:${cstr}`] = en.slot_key;
    });
    setStRotationMap(nextMap);
  };

  const applyPresetShiftCount = (count: number, hours: number) => {
    setStShiftCount(count);
    setStHoursPerShift(hours);
    setStCycleDays(count);
    const nextCodes = Array.from({ length: count }, (_, idx) => ({
      code: `${count}${idx + 1}`,
      label: `کد ${count}${idx + 1}`,
    }));
    setStCodes(nextCodes);
    const nextSlots: ShiftSlot[] =
      hours >= 12
        ? [
            { slot_key: 'day12', label: 'شیفت روزکار', start_time: '07:00', end_time: '19:00' },
            { slot_key: 'night12', label: 'شیفت شب‌کار', start_time: '19:00', end_time: '07:00' },
          ]
        : [
            { slot_key: 'morning', label: 'شیفت صبح', start_time: '07:00', end_time: '15:00' },
            { slot_key: 'afternoon', label: 'شیفت عصر', start_time: '15:00', end_time: '23:00' },
            { slot_key: 'night', label: 'شیفت شب', start_time: '23:00', end_time: '07:00' },
          ];
    setStSlots(nextSlots);
    const rot: Record<string, string> = {};
    for (let d = 0; d < count; d++) {
      nextCodes.forEach((c, cIdx) => {
        const pos = (cIdx + d) % count;
        rot[`${d}:${c.code}`] = pos < nextSlots.length ? nextSlots[pos].slot_key : 'OFF';
      });
    }
    setStRotationMap(rot);
  };

  const startNewOrgUnit = (parentUnit: OrgUnit | null) => {
    setSelectedOrgUnit(parentUnit);
    setEditOrgId(null);
    setOrgName('');
    setOrgCode('');
    setOrgDivision(parentUnit?.division || orgDivisions[0] || 'فنی و مهندسی');
    setOrgParentId(parentUnit ? String(parentUnit.id) : '');
    setOrgManagerRoleId('');
    setOrgDesc('');
  };

  const loadOrgUnitIntoDraft = (unit: OrgUnit) => {
    setSelectedOrgUnit(unit);
    setEditOrgId(unit.id);
    setOrgName(unit.name);
    setOrgCode(unit.code);
    setOrgDivision(unit.division);
    setOrgParentId(unit.parent_id ? String(unit.parent_id) : '');
    setOrgManagerRoleId(unit.manager_role_id ? String(unit.manager_role_id) : '');
    setOrgDesc(unit.description || '');
  };

  const resetPersonDraft = () => {
    setEditPersonId(null);
    setFirstName('');
    setLastName('');
    setPersonnelCode('');
    setRoleId(roles[0] ? String(roles[0].id) : '');
    setShiftId(shifts[0] ? String(shifts[0].id) : '');
    setShiftCodeId(shiftCodes[0] ? String(shiftCodes[0].id) : '');
    setPersonOrgUnitId(orgUnitsFlat[0] ? String(orgUnitsFlat[0].id) : '');
    setSupervisorId('');
    setPersonPermGroupId('');
    setDisciplineScope('همه');
    setScopedOrgUnitIds([]);
    setScopedAssetIds([]);
    setPersonApprovalChain([]);
    setHidePartsDetail(false);
    setPersonDuties('');
    setPhone('');
    setEnableLogin(false);
    setPassword('');
    setIsActive(true);
    setPerms({
      modules: permissionModules.filter((m) => m.key !== 'personnel_org').map((m) => m.key),
      can_edit: true,
      can_delete: false,
      is_admin: false,
    });
  };

  const resetGroupDraft = () => {
    setEditGroupId(null);
    setGrpName('');
    setGrpDesc('');
    setGrpTargetRoleId('');
    setGrpScopeMode('subordinate');
    setGrpScopedOrgUnitIds([]);
    setGrpScopedAssetIds([]);
    setGrpIsAdmin(false);
    setGrpApprovalChain([]);
    const fresh: Record<string, Record<PermissionAction, boolean>> = {};
    permissionModules.forEach((m) => {
      fresh[m.key] = {
        view: m.key !== 'personnel_org' && m.key !== 'developer',
        create: false,
        edit: false,
        delete: false,
        export: false,
        import: false,
        approve: false,
      };
    });
    setGrpActions(fresh);
  };

  const loadGroupIntoDraft = (g: PermissionGroup) => {
    setEditGroupId(g.id);
    setGrpName(g.name);
    setGrpDesc(g.description || '');
    setGrpTargetRoleId(g.target_role_id ? String(g.target_role_id) : '');
    setGrpScopeMode(g.scope_mode || 'subordinate');
    setGrpScopedOrgUnitIds(g.scoped_org_unit_ids ?? []);
    setGrpScopedAssetIds(g.scoped_asset_ids ?? []);
    setGrpIsAdmin(Boolean(g.permissions?.is_admin));
    setGrpApprovalChain(g.approval_chain ?? []);
    const built: Record<string, Record<PermissionAction, boolean>> = {};
    const mods = g.permissions?.modules ?? [];
    const actionsMap = g.permissions?.actions ?? {};
    permissionModules.forEach((m) => {
      const a = actionsMap[m.key];
      const modEnabled = mods.includes(m.key);
      built[m.key] = {
        view: a?.view ?? modEnabled,
        create: a?.create ?? (modEnabled && Boolean(g.permissions?.can_edit)),
        edit: a?.edit ?? (modEnabled && Boolean(g.permissions?.can_edit)),
        delete: a?.delete ?? (modEnabled && Boolean(g.permissions?.can_delete)),
        export: a?.export ?? modEnabled,
        import: a?.import ?? false,
        approve: a?.approve ?? false,
      };
    });
    setGrpActions(built);
  };

  const buildGroupPayload = () => {
    const enabledModules = permissionModules
      .filter((m) => grpIsAdmin || grpActions[m.key]?.view)
      .map((m) => m.key);
    const anyEdit = grpIsAdmin || Object.values(grpActions).some((a) => a.create || a.edit);
    const anyDelete = grpIsAdmin || Object.values(grpActions).some((a) => a.delete);
    return {
      id: editGroupId ?? undefined,
      name: grpName.trim(),
      description: grpDesc.trim(),
      target_role_id: grpTargetRoleId ? Number(grpTargetRoleId) : null,
      scope_mode: grpScopeMode,
      scoped_org_unit_ids: grpScopedOrgUnitIds,
      scoped_asset_ids: grpScopedAssetIds,
      approval_chain: grpApprovalChain.map((s, idx) => ({ ...s, order: idx + 1 })),
      permissions: {
        modules: enabledModules,
        can_edit: anyEdit,
        can_delete: anyDelete,
        is_admin: grpIsAdmin,
        actions: grpActions,
      },
    };
  };

  const resetRoleDraft = () => {
    setEditRoleId(null);
    setRoleTitle('');
    setRoleRank(5);
    setParentRoleId('');
    setRoleDuties('');
  };

  const resetShiftDraft = () => {
    setEditShiftId(null);
    setShiftName('');
    setShiftStart('07:00');
    setShiftEnd('15:00');
    setShiftNotes('');
  };

  useEffect(() => {
    onRegisterSave(async () => {
      if (tab === 'org_tree') {
        if (editOrgId && !canEdit) {
          onNotifyError('شما مجوز ویرایش واحد سازمانی را ندارید.');
          return;
        }
        if (!editOrgId && !canCreate) {
          onNotifyError('شما مجوز ایجاد واحد سازمانی جدید را ندارید.');
          return;
        }
        if (!orgName.trim()) {
          onNotifyError('نام واحد / بخش سازمانی نمی‌تواند خالی باشد.');
          return;
        }
        const res = await api.saveOrgUnit({
          id: editOrgId ?? undefined,
          name: orgName.trim(),
          code: orgCode.trim(),
          division: orgDivision,
          parent_id: orgParentId ? Number(orgParentId) : null,
          manager_role_id: orgManagerRoleId ? Number(orgManagerRoleId) : null,
          description: orgDesc.trim(),
        });
        await refreshAll();
        loadOrgUnitIntoDraft(res.item);
        onDataMutated();
        onNotifySaved(editOrgId ? 'واحد سازمانی ویرایش شد.' : 'واحد سازمانی جدید در درخت اضافه شد.');
      } else if (tab === 'personnel') {
        if (editPersonId && !canEdit) {
          onNotifyError('شما مجوز ویرایش اطلاعات پرسنل را ندارید.');
          return;
        }
        if (!editPersonId && !canCreate) {
          onNotifyError('شما مجوز ثبت پرسنل جدید را ندارید.');
          return;
        }
        if (!firstName.trim() || !lastName.trim() || !personnelCode.trim()) {
          onNotifyError('نام، نام خانوادگی و شماره پرسنلی الزامی هستند.');
          return;
        }
        await api.savePersonnel({
          id: editPersonId,
          first_name: firstName,
          last_name: lastName,
          personnel_code: personnelCode.trim(),
          role_id: roleId ? Number(roleId) : null,
          shift_id: shiftId ? Number(shiftId) : null,
          shift_code_id: shiftCodeId ? Number(shiftCodeId) : null,
          org_unit_id: personOrgUnitId ? Number(personOrgUnitId) : null,
          supervisor_id: supervisorId ? Number(supervisorId) : null,
          permission_group_id: personPermGroupId ? Number(personPermGroupId) : null,
          discipline_scope: disciplineScope,
          scoped_org_unit_ids: scopedOrgUnitIds,
          scoped_asset_ids: scopedAssetIds,
          approval_chain: personApprovalChain.map((s, idx) => ({ ...s, order: idx + 1 })),
          hide_parts_detail: hidePartsDetail,
          responsibilities: personDuties,
          phone,
          enable_login: enableLogin,
          username: enableLogin ? personnelCode.trim() : null,
          password: password || undefined,
          permissions: perms,
          is_active: isActive,
        });
        resetPersonDraft();
        await refreshAll();
        onDataMutated();
        onNotifySaved(editPersonId ? 'اطلاعات پرسنل و دسترسی‌های بخشی/تخصصی ویرایش شد.' : 'پرسنل جدید ثبت شد.');
      } else if (tab === 'permission_groups') {
        if (editGroupId && !canEdit) {
          onNotifyError('شما مجوز ویرایش گروه دسترسی را ندارید.');
          return;
        }
        if (!editGroupId && !canCreate) {
          onNotifyError('شما مجوز ایجاد گروه دسترسی جدید را ندارید.');
          return;
        }
        if (!grpName.trim()) {
          onNotifyError('نام گروه دسترسی را وارد کنید.');
          return;
        }
        const saved = await api.savePermissionGroup(buildGroupPayload());
        await refreshAll();
        loadGroupIntoDraft(saved.item);
        setApplyTargetGroupId(saved.item.id);
        onDataMutated();
        onNotifySaved(`گروه دسترسی «${saved.item.name}» ذخیره شد.`);
      } else if (tab === 'roles') {
        if ((editRoleId && !canEdit) || (!editRoleId && !canCreate)) {
          onNotifyError('شما مجوز ثبت یا ویرایش سمت سازمانی را ندارید.');
          return;
        }
        if (!roleTitle.trim()) {
          onNotifyError('عنوان سمت سازمانی را وارد کنید.');
          return;
        }
        await api.saveRole({
          id: editRoleId ?? undefined,
          title: roleTitle,
          hierarchy_rank: roleRank,
          parent_role_id: parentRoleId ? Number(parentRoleId) : null,
          default_duties: roleDuties,
        });
        resetRoleDraft();
        await refreshAll();
        onNotifySaved('سمت سازمانی در سلسله‌مراتب ذخیره شد.');
      } else if (tab === 'shifts') {
        if (!canCreate && !canEdit) {
          onNotifyError('شما مجوز ثبت یا ویرایش سیستم شیفت را ندارید.');
          return;
        }
        if (!stName.trim()) {
          onNotifyError('نام سیستم شیفت را وارد کنید.');
          return;
        }
        if (stSlots.length === 0 || stCodes.length === 0) {
          onNotifyError('حداقل یک نوبت ساعتی و یک کد شیفت را از صفر تعریف یا از الگوهای آماده انتخاب کنید.');
          return;
        }
        const entries: Array<{ day_index: number; code: string; slot_key: string }> = [];
        for (let d = 0; d < stCycleDays; d++) {
          for (const c of stCodes) {
            if (!c.code.trim()) continue;
            entries.push({
              day_index: d,
              code: c.code.trim(),
              slot_key: stRotationMap[`${d}:${c.code.trim()}`] || 'OFF',
            });
          }
        }
        const saved = await api.saveShiftType({
          id: editShiftTypeId ?? undefined,
          name: stName.trim(),
          shift_count: stShiftCount,
          hours_per_shift: stHoursPerShift,
          cycle_days: stCycleDays,
          cycle_start_date: stCycleStart,
          notes: stNotes.trim(),
          slots: stSlots,
          codes: stCodes.filter((c) => c.code.trim()),
          rotation_entries: entries,
        });
        await refreshAll();
        loadShiftTypeIntoEditor(saved.item);
        onNotifySaved('سیستم شیفت، کدها و جدول چرخه نوبت‌کاری ذخیره و محاسبه‌گر به‌روز شد.');
      } else if (tab === 'responsibilities') {
        if (!canCreate && !canEdit) {
          onNotifyError('شما مجوز انتساب مسئولیت به تجهیزات را ندارید.');
          return;
        }
        if (!respTitle.trim()) {
          onNotifyError('عنوان وظیفه / مسئولیت روی تجهیز را وارد کنید.');
          return;
        }
        await api.addResponsibility({
          asset_node_id: respAssetId,
          personnel_id: respPersonId,
          responsibility_role: respRole,
          responsibility_title: respTitle,
          notes: respNotes,
        });
        setRespTitle('');
        setRespNotes('');
        await refreshAll();
        onDataMutated();
        onNotifySaved('مسئولیت فرد به گره انتخاب‌شده متصل و به زیرمجموعه‌ها نیز به ارث برده شد.');
      }
    });

    onRegisterCancel(() => {
      if (tab === 'org_tree') {
        if (selectedOrgUnit) loadOrgUnitIntoDraft(selectedOrgUnit);
        else startNewOrgUnit(null);
      } else if (tab === 'personnel') resetPersonDraft();
      else if (tab === 'permission_groups') resetGroupDraft();
      else if (tab === 'roles') resetRoleDraft();
      else if (tab === 'shifts' && shiftTypes[0]) loadShiftTypeIntoEditor(shiftTypes[0]);
      else {
        setRespTitle('');
        setRespNotes('');
      }
      onNotifySaved('فیلدهای فرم بازنشانی شدند.');
    });
  }, [
    tab,
    canCreate,
    canEdit,
    editOrgId,
    orgName,
    orgCode,
    orgDivision,
    orgParentId,
    orgManagerRoleId,
    orgDesc,
    selectedOrgUnit,
    editPersonId,
    firstName,
    lastName,
    personnelCode,
    roleId,
    shiftId,
    shiftCodeId,
    personOrgUnitId,
    supervisorId,
    personPermGroupId,
    disciplineScope,
    scopedOrgUnitIds,
    scopedAssetIds,
    personApprovalChain,
    hidePartsDetail,
    personDuties,
    phone,
    enableLogin,
    password,
    isActive,
    perms,
    editGroupId,
    grpName,
    grpDesc,
    grpTargetRoleId,
    grpScopeMode,
    grpScopedOrgUnitIds,
    grpScopedAssetIds,
    grpIsAdmin,
    grpActions,
    grpApprovalChain,
    editRoleId,
    roleTitle,
    roleRank,
    parentRoleId,
    roleDuties,
    editShiftTypeId,
    stName,
    stShiftCount,
    stHoursPerShift,
    stCycleDays,
    stCycleStart,
    stNotes,
    stSlots,
    stCodes,
    stRotationMap,
    respAssetId,
    respPersonId,
    respRole,
    respTitle,
    respNotes,
    onRegisterSave,
    onRegisterCancel,
    onNotifySaved,
    onNotifyError,
    onDataMutated,
  ]);

  const toggleModulePerm = (modKey: string) => {
    setPerms((prev) => {
      const exists = prev.modules.includes(modKey);
      return {
        ...prev,
        modules: exists ? prev.modules.filter((m) => m !== modKey) : [...prev.modules, modKey],
      };
    });
  };

  const getApprovalDraft = (p: PersonnelMember) => {
    return (
      approvalDrafts[p.id] ?? {
        role_id: p.role_id ? String(p.role_id) : roles[0] ? String(roles[0].id) : '',
        shift_id: p.shift_id ? String(p.shift_id) : shifts[0] ? String(shifts[0].id) : '',
        shift_code_id: p.shift_code_id
          ? String(p.shift_code_id)
          : shiftCodes[0]
            ? String(shiftCodes[0].id)
            : '',
        org_unit_id: p.org_unit_id ? String(p.org_unit_id) : orgUnitsFlat[0] ? String(orgUnitsFlat[0].id) : '',
        supervisor_id: p.supervisor_id ? String(p.supervisor_id) : '',
        permission_group_id: p.permission_group_id ? String(p.permission_group_id) : '',
        discipline_scope: p.discipline_scope || 'همه',
        scoped_org_unit_ids: p.scoped_org_unit_ids ?? [],
        scoped_asset_ids: p.scoped_asset_ids ?? [],
        approval_chain: p.approval_chain ?? [],
        hide_parts_detail: Boolean(p.hide_parts_detail),
        modules: p.permissions?.modules ?? ['assets_tree', 'work_orders', 'em_logs', 'work_reports', 'personal_events'],
        can_edit: p.permissions?.can_edit ?? true,
        can_delete: p.permissions?.can_delete ?? false,
        is_admin: false,
      }
    );
  };

  const handleDecision = async (person: PersonnelMember, action: 'approve' | 'reject') => {
    if (!isApprover) return;
    const d = getApprovalDraft(person);
    try {
      await api.approvePersonnel(person.id, {
        action,
        role_id: d.role_id ? Number(d.role_id) : null,
        shift_id: d.shift_id ? Number(d.shift_id) : null,
        shift_code_id: d.shift_code_id ? Number(d.shift_code_id) : null,
        org_unit_id: d.org_unit_id ? Number(d.org_unit_id) : null,
        supervisor_id: d.supervisor_id ? Number(d.supervisor_id) : null,
        permission_group_id: d.permission_group_id ? Number(d.permission_group_id) : null,
        discipline_scope: d.discipline_scope,
        scoped_org_unit_ids: d.scoped_org_unit_ids,
        scoped_asset_ids: d.scoped_asset_ids,
        approval_chain: d.approval_chain,
        hide_parts_detail: d.hide_parts_detail,
        permissions: {
          modules: d.modules,
          can_edit: d.can_edit,
          can_delete: d.can_delete,
          is_admin: d.is_admin,
        },
      });
      await refreshAll();
      onDataMutated();
      onRefreshAppAuth?.();
      onNotifySaved(
        action === 'approve'
          ? `ثبت‌نام «${person.full_name}» با محدوده دسترسی تعیین‌شده تایید و فعال شد.`
          : `درخواست ثبت‌نام «${person.full_name}» رد شد.`,
      );
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در بررسی درخواست ثبت‌نام');
    }
  };

  const filteredOrgTree = (() => {
    if (divisionFilter === 'همه') return orgUnitsTree;
    const filterFn = (nodes: OrgUnit[]): OrgUnit[] => {
      const res: OrgUnit[] = [];
      for (const n of nodes) {
        const filteredChildren = filterFn(n.children ?? []);
        if (n.division === divisionFilter || filteredChildren.length > 0) {
          res.push({ ...n, children: filteredChildren });
        }
      }
      return res;
    };
    return filterFn(orgUnitsTree);
  })();

  const filteredPersonnel = personnel.filter((p) => {
    if (!personSearch.trim()) return true;
    const q = personSearch.trim().toLowerCase();
    return (
      p.full_name.toLowerCase().includes(q) ||
      p.personnel_code.toLowerCase().includes(q) ||
      (p.role_title || '').toLowerCase().includes(q) ||
      (p.org_unit_name || '').toLowerCase().includes(q)
    );
  });

  const divisionList = Array.from(new Set([...orgDivisions, ...orgUnitsFlat.map((u) => u.division)]));

  const equipmentNodesForScope = assets.filter((a) => a.level <= 3);
  const availableRoles = currentUserIsDeveloper ? roles : roles.filter((r) => r.title !== 'توسعه‌دهنده');

  return (
    <div className="space-y-4 text-xs">
      <SectionDataTools
        sectionKey="personnel_org"
        moduleKey="personnel_org"
        currentUser={currentUser}
        title="خروجی و ایمپورت پرسنل، واحدهای سازمانی و شیفت‌ها"
        onImported={() => {
          void refreshAll();
          onDataMutated();
        }}
        onNotifySaved={onNotifySaved}
        onNotifyError={onNotifyError}
      />

      {/* Sub-navigation tabs */}
      <div className="no-print flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 w-fit">
        {[
          { id: 'org_tree', label: `ساختار درختی سازمان (${orgUnitsFlat.length})` },
          ...(isApprover || pendingApprovals.length > 0
            ? [
                {
                  id: 'approvals',
                  label: `تایید ثبت‌نام‌ها (${pendingApprovals.length})`,
                  highlight: pendingApprovals.length > 0,
                },
              ]
            : []),
          { id: 'personnel', label: `پرسنل و دسترسی ورود (${personnel.length})` },
          { id: 'permission_groups', label: `ایجاد دسترسی‌های گروهی (${permissionGroups.length})` },
          { id: 'roles', label: `سمت‌ها و مشاغل (${availableRoles.length})` },
          { id: 'shifts', label: `شیفت‌ها و کدهای نوبت‌کاری (${shiftTypes.length})` },
          { id: 'responsibilities', label: `اتصال به تجهیزات و توارث (${responsibilities.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
              tab === t.id
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : t.highlight
                  ? 'text-amber-700 dark:text-amber-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Organizational Structure Tree (separable by division: فنی، تولید، کنترل کیفی...) */}
      {tab === 'org_tree' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className={`${(editOrgId ? canEdit : canCreate) ? 'lg:col-span-6' : 'lg:col-span-12'} space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <select
                value={divisionFilter}
                onChange={(e) => setDivisionFilter(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="همه">همه حوزه‌ها (فنی، تولید، کنترل کیفی و...)</option>
                {divisionList.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              {canCreate && (
                <div className="flex items-center gap-1.5">
                  {selectedOrgUnit && (
                    <button
                      type="button"
                      onClick={() => startNewOrgUnit(selectedOrgUnit)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      + زیرواحد برای «{selectedOrgUnit.name}»
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => startNewOrgUnit(null)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium cursor-pointer"
                  >
                    + واحد ریشه جدید
                  </button>
                </div>
              )}
            </div>

            <TreeBrowser
              items={filteredOrgTree}
              selectedId={editOrgId ?? selectedOrgUnit?.id}
              onSelect={(unit) => loadOrgUnitIntoDraft(unit)}
              getLabel={(u) => u.name}
              getSubLabel={(u) => `${u.division}${u.manager_role_title ? ` · ${u.manager_role_title}` : ''}`}
              getCode={(u) => u.code}
              getBadge={(u) =>
                u.personnel_count ? { text: `${u.personnel_count} نفر`, toneClass: 'text-blue-700 dark:text-blue-400' } : undefined
              }
              title="درخت ساختار سازمانی (تفکیک‌پذیر بر اساس حوزه)"
              placeholder="جستجو در واحدها، کد یا حوزه..."
              maxHeightClass="max-h-72"
              defaultExpandDepth={3}
            />

            {selectedOrgUnit && (selectedOrgUnit.members?.length ?? 0) > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1.5">
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  اعضای واحد «{selectedOrgUnit.name}» ({selectedOrgUnit.members?.length} نفر):
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {selectedOrgUnit.members?.map((m) => (
                    <div key={m.id} className="py-1.5 flex items-center justify-between gap-2">
                      <span>
                        <span className="font-medium text-slate-900 dark:text-slate-100">{m.full_name}</span>{' '}
                        <span className="text-slate-400 font-mono-tabular">({m.personnel_code})</span>
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {m.role_title || '—'} · {m.shift_name || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {(editOrgId ? canEdit : canCreate) && (
            <div className="lg:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40 h-fit">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-slate-800">
                <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                  {editOrgId ? `ویرایش واحد: ${orgName}` : 'ایجاد واحد سازمانی جدید'}
                </h4>
                {editOrgId && canDelete && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteOrgUnit(editOrgId);
                      await refreshAll();
                      startNewOrgUnit(null);
                      onDataMutated();
                      onNotifySaved('واحد سازمانی حذف شد.');
                    }}
                    className="text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                  >
                    حذف واحد
                  </button>
                )}
              </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span>نام واحد / دپارتمان *</span>
                <input
                  type="text"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder="مثلاً: واحد کنترل کیفی، کارگاه مکانیک"
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
              <label className="block space-y-1">
                <span>کد واحد</span>
                <input
                  type="text"
                  value={orgCode}
                  onChange={(e) => setOrgCode(e.target.value)}
                  placeholder="تولید خودکار"
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>حوزه تخصصی (تفکیک سازمانی) *</span>
                <select
                  value={orgDivision}
                  onChange={(e) => setOrgDivision(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {divisionList.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span>واحد بالادستی (والد در درخت)</span>
                <select
                  value={orgParentId}
                  onChange={(e) => setOrgParentId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">ریشه اصلی سازمان (بدون والد)</option>
                  {orgUnitsFlat
                    .filter((u) => u.id !== editOrgId)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.division})
                      </option>
                    ))}
                </select>
              </label>
              <label className="block space-y-1 sm:col-span-2">
                <span>سمت مسئول / مدیر این واحد</span>
                <select
                  value={orgManagerRoleId}
                  onChange={(e) => setOrgManagerRoleId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">انتخاب سمت مسئول...</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      رده {r.hierarchy_rank} — {r.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span>شرح وظایف واحد</span>
              <textarea
                rows={2}
                value={orgDesc}
                onChange={(e) => setOrgDesc(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
          </div>
          )}
        </div>
      )}

      {/* TAB 2: Pending User Registration Approvals (Rank 1-2 & Admin) */}
      {tab === 'approvals' && (
        <div className="space-y-3">
          {!isApprover && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-amber-800 dark:text-amber-200">
              تایید کاربران جدید فقط برای مدیر کل سیستم یا مسئولین سلسله‌مراتب دارای مجوز تایید مجاز است.
            </div>
          )}
          {pendingApprovals.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-slate-500">
              درخواست ثبت‌نام در انتظار تایید وجود ندارد.
            </div>
          ) : (
            pendingApprovals.map((p) => {
              const d = getApprovalDraft(p);
              const updateDraft = (patch: Partial<typeof d>) =>
                setApprovalDrafts((prev) => ({ ...prev, [p.id]: { ...d, ...patch } }));
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                    <div>
                      <span className="text-sm font-bold text-slate-900 dark:text-slate-100">{p.full_name}</span>
                      <span className="font-mono-tabular text-slate-500 dark:text-slate-400 mr-2">
                        نام کاربری / شماره پرسنلی: {p.personnel_code}
                      </span>
                      {p.phone && <span className="font-mono-tabular text-slate-400 mr-2">· {p.phone}</span>}
                    </div>
                    <span className="text-amber-700 dark:text-amber-400 font-medium">در انتظار تایید</span>
                  </div>

                  {p.responsibilities && (
                    <div className="text-slate-600 dark:text-slate-300">تخصص / شرح: {p.responsibilities}</div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <label className="block space-y-1">
                      <span>واحد سازمانی</span>
                      <select
                        value={d.org_unit_id}
                        onChange={(e) => updateDraft({ org_unit_id: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">بدون واحد</option>
                        {orgUnitsFlat.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} ({u.division})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span>سمت</span>
                      <select
                        value={d.role_id}
                        onChange={(e) => updateDraft({ role_id: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">بدون سمت</option>
                        {availableRoles.map((r) => (
                          <option key={r.id} value={r.id}>
                            رده {r.hierarchy_rank} — {r.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span>کد شیفت</span>
                      <select
                        value={d.shift_code_id}
                        onChange={(e) => updateDraft({ shift_code_id: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">بدون کد شیفت</option>
                        {shiftCodes.map((sc) => (
                          <option key={sc.id} value={sc.id}>
                            کد {sc.code} ({sc.shift_type_name})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span>مدیر مستقیم</span>
                      <select
                        value={d.supervisor_id}
                        onChange={(e) => updateDraft({ supervisor_id: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">تعیین نشده</option>
                        {personnel
                          .filter((x) => x.id !== p.id)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.full_name} ({x.role_title || '—'})
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="block space-y-1">
                      <span>تخصص مجاز</span>
                      <select
                        value={d.discipline_scope}
                        onChange={(e) => updateDraft({ discipline_scope: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        {disciplines.map((disc) => (
                          <option key={disc} value={disc}>
                            {disc}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="flex items-end pb-1.5">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={d.hide_parts_detail}
                          onChange={(e) => updateDraft({ hide_parts_detail: e.target.checked })}
                        />
                        <span>محدودیت اپراتور (عدم نمایش قطعات و انبار)</span>
                      </label>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      محدوده بخش‌ها/دستگاه‌های مجاز (خالی = کل کارخانه):
                    </div>
                    <div className="flex flex-wrap gap-2 max-h-24 overflow-y-auto">
                      {equipmentNodesForScope.map((node) => {
                        const checked = d.scoped_asset_ids.includes(node.id);
                        return (
                          <label key={node.id} className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                updateDraft({
                                  scoped_asset_ids: checked
                                    ? d.scoped_asset_ids.filter((id) => id !== node.id)
                                    : [...d.scoped_asset_ids, node.id],
                                })
                              }
                            />
                            <span>
                              {node.name} ({node.level_label})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {permissionGroups.length > 0 && (
                    <label className="block space-y-1">
                      <span>گروه دسترسی گروهی (الگو)</span>
                      <select
                        value={d.permission_group_id}
                        onChange={(e) => {
                          const gid = e.target.value;
                          const g = permissionGroups.find((x) => String(x.id) === gid);
                          if (g) {
                            updateDraft({
                              permission_group_id: gid,
                              modules: g.permissions?.modules ?? d.modules,
                              can_edit: g.permissions?.can_edit ?? d.can_edit,
                              can_delete: g.permissions?.can_delete ?? d.can_delete,
                              is_admin: Boolean(g.permissions?.is_admin),
                              scoped_org_unit_ids: g.scoped_org_unit_ids ?? d.scoped_org_unit_ids,
                              scoped_asset_ids: g.scoped_asset_ids ?? d.scoped_asset_ids,
                              approval_chain: g.approval_chain ?? d.approval_chain,
                            });
                          } else {
                            updateDraft({ permission_group_id: gid });
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">بدون گروه (دستی)</option>
                        {permissionGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <div className="space-y-1.5">
                    <div className="font-medium text-slate-700 dark:text-slate-200">ماژول‌ها و مجوزهای تاییدشده:</div>
                    <div className="flex flex-wrap gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={d.can_edit}
                          onChange={(e) => updateDraft({ can_edit: e.target.checked })}
                        />
                        <span>مجوز ثبت/ویرایش</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={d.can_delete}
                          onChange={(e) => updateDraft({ can_delete: e.target.checked })}
                        />
                        <span>مجوز حذف</span>
                      </label>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                      {permissionModules.map((mod) => (
                        <label key={mod.key} className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={d.modules.includes(mod.key)}
                            onChange={() => {
                              const exists = d.modules.includes(mod.key);
                              updateDraft({
                                modules: exists
                                  ? d.modules.filter((m) => m !== mod.key)
                                  : [...d.modules, mod.key],
                              });
                            }}
                          />
                          <span className="truncate">{mod.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {isApprover && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleDecision(p, 'approve')}
                        className="px-4 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer"
                      >
                        تایید و فعال‌سازی حساب
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDecision(p, 'reject')}
                        className="px-3.5 py-1.5 rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                      >
                        رد درخواست
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: Personnel + Login Credentials (username = personnel_code) + RBAC Permissions */}
      {tab === 'personnel' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {(editPersonId ? canEdit : canCreate) && (
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                {editPersonId ? 'ویرایش مشخصات و دسترسی فرد' : 'ثبت پرسنل جدید'}
              </h4>
              {editPersonId && canCreate && (
                <button
                  type="button"
                  onClick={resetPersonDraft}
                  className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  + فرد جدید
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>نام *</span>
                <input
                  type="text"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
              <label className="block space-y-1">
                <span>نام خانوادگی *</span>
                <input
                  type="text"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>شماره پرسنلی (نام کاربری) *</span>
                <input
                  type="text"
                  value={personnelCode}
                  onChange={(e) => setPersonnelCode(e.target.value)}
                  placeholder="PRS-105"
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>تلفن تماس</span>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>واحد سازمانی</span>
                <select
                  value={personOrgUnitId}
                  onChange={(e) => setPersonOrgUnitId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">بدون واحد سازمانی</option>
                  {orgUnitsFlat.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.division})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span>مدیر مستقیم (گزارش‌دهی)</span>
                <select
                  value={supervisorId}
                  onChange={(e) => setSupervisorId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">تعیین نشده</option>
                  {personnel
                    .filter((x) => x.id !== editPersonId)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.full_name} ({x.role_title || '—'})
                      </option>
                    ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="block space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span>سمت / شغل سازمانی</span>
                  {canCreate && (
                    <button
                      type="button"
                      onClick={() => setShowQuickRole((v) => !v)}
                      className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {showQuickRole ? 'بستن' : '+ سمت جدید'}
                    </button>
                  )}
                </div>
                <select
                  value={roleId}
                  onChange={(e) => setRoleId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">بدون سمت</option>
                  {availableRoles.map((r) => (
                    <option key={r.id} value={r.id}>
                      رده {r.hierarchy_rank} — {r.title}
                    </option>
                  ))}
                </select>
                {showQuickRole && (
                  <div className="mt-1.5 p-2 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 space-y-1.5">
                    <input
                      type="text"
                      value={quickRoleTitle}
                      onChange={(e) => setQuickRoleTitle(e.target.value)}
                      placeholder="عنوان سمت یا شغل جدید..."
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={quickRoleRank}
                        onChange={(e) => setQuickRoleRank(Number(e.target.value) || 5)}
                        title="رده سلسله‌مراتب"
                        className="w-16 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!quickRoleTitle.trim()) {
                            onNotifyError('عنوان سمت / شغل جدید را وارد کنید.');
                            return;
                          }
                          try {
                            const res = await api.saveRole({
                              title: quickRoleTitle.trim(),
                              hierarchy_rank: quickRoleRank,
                            });
                            await refreshAll();
                            setRoleId(String(res.item.id));
                            setQuickRoleTitle('');
                            setShowQuickRole(false);
                            onNotifySaved(`سمت «${res.item.title}» به لیست اضافه و انتخاب شد.`);
                          } catch (err) {
                            onNotifyError(err instanceof Error ? err.message : 'خطا در افزودن سمت');
                          }
                        }}
                        className="flex-1 px-2 py-1 rounded bg-blue-700 text-white font-medium cursor-pointer"
                      >
                        افزودن
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <label className="block space-y-1">
                <span>کد شیفت (نوبت‌کاری چرخشی)</span>
                <select
                  value={shiftCodeId}
                  onChange={(e) => setShiftCodeId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                >
                  <option value="">بدون کد شیفت</option>
                  {shiftCodes.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      کد {sc.code} — {sc.shift_type_name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>حوزه تخصص فنی</span>
                <select
                  value={disciplineScope}
                  onChange={(e) => setDisciplineScope(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {disciplines.map((disc) => (
                    <option key={disc} value={disc}>
                      {disc}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span>شیفت ثابت (اختیاری)</span>
                <select
                  value={shiftId}
                  onChange={(e) => setShiftId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">—</option>
                  {shifts.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.start_time}-{s.end_time})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Scoped Asset + Org Unit Access & Permission Group & Approval Chain */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2.5">
              {permissionGroups.length > 0 && (
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    قالب گروه دسترسی (اختیاری — اعمال خودکار الگو):
                  </span>
                  <select
                    value={personPermGroupId}
                    onChange={(e) => {
                      const gid = e.target.value;
                      setPersonPermGroupId(gid);
                      const g = permissionGroups.find((x) => String(x.id) === gid);
                      if (g) {
                        setPerms({
                          modules: g.permissions?.modules ?? perms.modules,
                          can_edit: g.permissions?.can_edit ?? perms.can_edit,
                          can_delete: g.permissions?.can_delete ?? perms.can_delete,
                          is_admin: Boolean(g.permissions?.is_admin),
                        });
                        if (g.scoped_org_unit_ids?.length) setScopedOrgUnitIds(g.scoped_org_unit_ids);
                        if (g.scoped_asset_ids?.length) setScopedAssetIds(g.scoped_asset_ids);
                        if (g.approval_chain?.length) setPersonApprovalChain(g.approval_chain);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">تنظیم دستی دسترسی‌های این فرد</option>
                    {permissionGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    واحدهای سازمانی مجاز زیرمجموعه ({scopedOrgUnitIds.length} مورد):
                  </span>
                  {scopedOrgUnitIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setScopedOrgUnitIds([])}
                      className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      پاک کردن انتخاب
                    </button>
                  )}
                </div>
                <div className="max-h-20 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1">
                  {orgUnitsFlat.map((u) => {
                    const checked = scopedOrgUnitIds.includes(u.id);
                    return (
                      <label key={u.id} className="inline-flex items-center gap-1.5 cursor-pointer text-[11px]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setScopedOrgUnitIds((prev) =>
                              checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                            )
                          }
                        />
                        <span className="truncate">
                          {u.name} ({u.division})
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  محدوده بخش‌ها/تجهیزات مجاز (خالی = زیرمجموعه تعریف‌شده / کل):
                </span>
                {scopedAssetIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setScopedAssetIds([])}
                    className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    باز کردن دسترسی کل
                  </button>
                )}
              </div>
              <div className="max-h-24 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1">
                {equipmentNodesForScope.map((node) => {
                  const checked = scopedAssetIds.includes(node.id);
                  return (
                    <label key={node.id} className="inline-flex items-center gap-1.5 cursor-pointer text-[11px]">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setScopedAssetIds((prev) =>
                            checked ? prev.filter((id) => id !== node.id) : [...prev, node.id],
                          )
                        }
                      />
                      <span className="truncate">
                        {node.name} ({node.level_label})
                      </span>
                    </label>
                  );
                })}
              </div>
              <label className="inline-flex items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800 cursor-pointer text-[11px] text-amber-800 dark:text-amber-300">
                <input
                  type="checkbox"
                  checked={hidePartsDetail}
                  onChange={(e) => setHidePartsDetail(e.target.checked)}
                />
                <span>عدم نمایش جزئیات قطعات و انبار (سطح اپراتور تولید)</span>
              </label>

              {/* Multi-Stage Personal Approval Chain */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    زنجیره تایید چندمرحله‌ای اختصاصی ({personApprovalChain.length} مرحله):
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPersonApprovalChain((prev) => [
                        ...prev,
                        {
                          order: prev.length + 1,
                          stage_title: `مرحله ${prev.length + 1}`,
                          approver_mode: 'direct_supervisor',
                        },
                      ])
                    }
                    className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + افزودن مرحله تایید
                  </button>
                </div>
                {personApprovalChain.map((step, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-1 items-center text-[11px]">
                    <input
                      type="text"
                      value={step.stage_title}
                      onChange={(e) =>
                        setPersonApprovalChain((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, stage_title: e.target.value } : x)),
                        )
                      }
                      placeholder="عنوان مرحله"
                      className="col-span-4 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <select
                      value={step.approver_mode}
                      onChange={(e) =>
                        setPersonApprovalChain((prev) =>
                          prev.map((x, i) =>
                            i === idx
                              ? { ...x, approver_mode: e.target.value as ApprovalChainStep['approver_mode'] }
                              : x,
                          ),
                        )
                      }
                      className="col-span-4 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      {APPROVER_MODE_LABELS.map((m) => (
                        <option key={m.key} value={m.key}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <div className="col-span-3">
                      {step.approver_mode === 'role' ? (
                        <select
                          value={step.role_id ? String(step.role_id) : ''}
                          onChange={(e) =>
                            setPersonApprovalChain((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, role_id: e.target.value ? Number(e.target.value) : null } : x,
                              ),
                            )
                          }
                          className="w-full px-1 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        >
                          <option value="">سمت...</option>
                          {availableRoles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.title}
                            </option>
                          ))}
                        </select>
                      ) : step.approver_mode === 'person' ? (
                        <select
                          value={step.approver_id ? String(step.approver_id) : ''}
                          onChange={(e) =>
                            setPersonApprovalChain((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, approver_id: e.target.value ? Number(e.target.value) : null } : x,
                              ),
                            )
                          }
                          className="w-full px-1 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        >
                          <option value="">فرد...</option>
                          {personnel.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.full_name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-slate-400">خودکار</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setPersonApprovalChain((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 text-red-700 cursor-pointer text-center"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <label className="block space-y-1">
              <span>شرح وظایف و مسئولیت‌ها</span>
              <textarea
                rows={2}
                value={personDuties}
                onChange={(e) => setPersonDuties(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>

            {/* Login Credentials & RBAC Matrix */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-800 dark:text-slate-200">حساب ورود (Login) و دسترسی</span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableLogin}
                    onChange={(e) => setEnableLogin(e.target.checked)}
                  />
                  <span>فعال‌سازی حساب ورود</span>
                </label>
              </div>

              {enableLogin && (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <span>نام کاربری (خودکار = شماره پرسنلی)</span>
                    <div className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/70 font-mono-tabular text-slate-700 dark:text-slate-200 select-none">
                      {personnelCode.trim() || '—'}
                    </div>
                  </div>
                  <label className="block space-y-1">
                    <span>{editPersonId ? 'رمز عبور جدید (اختیاری)' : 'رمز عبور *'}</span>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="حداقل ۴ کاراکتر"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                    />
                  </label>
                </div>
              )}

              <div className="flex flex-wrap gap-3 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={perms.is_admin}
                    onChange={(e) => setPerms({ ...perms, is_admin: e.target.checked })}
                  />
                  <span className="font-semibold text-blue-700 dark:text-blue-400">مدیر کل (دسترسی کامل)</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={perms.can_edit}
                    onChange={(e) => setPerms({ ...perms, can_edit: e.target.checked })}
                  />
                  <span>مجوز ثبت و ویرایش</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={perms.can_delete}
                    onChange={(e) => setPerms({ ...perms, can_delete: e.target.checked })}
                  />
                  <span>مجوز حذف</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  <span>حساب فعال</span>
                </label>
              </div>

              {!perms.is_admin && (
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {permissionModules.map((mod) => (
                    <label key={mod.key} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={perms.modules.includes(mod.key)}
                        onChange={() => toggleModulePerm(mod.key)}
                      />
                      <span className="truncate">{mod.label}</span>
                    </label>
                  ))}
                </div>
              )}

              {/* Granular Per-User / Per-Session Permission Matrix */}
              {editPersonId && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      ماتریس دسترسی ریزدانه (ماژول × عملیات / نشست)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowGranularMatrix((v) => !v)}
                      className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {showGranularMatrix ? 'بستن ماتریس' : 'تنظیم مجوزهای ریزدانه'}
                    </button>
                  </div>

                  {showGranularMatrix && (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5">
                          <span>دامنه اعمال:</span>
                          <select
                            value={overrideScopeSession}
                            onChange={(e) => setOverrideScopeSession(e.target.value)}
                            className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular text-[11px]"
                          >
                            <option value="">همه نشست‌های این کاربر (دائمی)</option>
                            {activeSessions.map((s) => (
                              <option key={s.session_token_hash} value={s.session_token_hash}>
                                فقط نشست {s.session_prefix}... (انقضا: {formatDate(s.expires_at, prefs)})
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          onClick={async () => {
                            const filtered = overridesList.filter(
                              (ov) => (ov.session_token_hash || '') === overrideScopeSession,
                            );
                            await api.savePermissionOverrides({
                              personnel_id: editPersonId,
                              session_token_hash: overrideScopeSession,
                              overrides: filtered,
                            });
                            await loadOverridesForPerson(editPersonId);
                            onNotifySaved('مجوزهای ریزدانه ماژول‌ها ذخیره شد.');
                          }}
                          className="px-3 py-1 rounded bg-blue-700 text-white font-semibold cursor-pointer"
                        >
                          ذخیره ماتریس ریزدانه
                        </button>
                      </div>

                      <div className="overflow-x-auto max-h-60">
                        <table className="w-full text-[11px]">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                              <th className="py-1.5 px-2 text-right">ماژول</th>
                              {permissionActions.map((act) => (
                                <th key={act} className="py-1.5 px-1 text-center">
                                  {ACTION_LABELS_FA[act] ?? act}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                            {permissionModules.map((mod) => {
                              const existing = overridesList.find(
                                (ov) =>
                                  ov.module_key === mod.key &&
                                  (ov.session_token_hash || '') === overrideScopeSession,
                              ) ?? {
                                session_token_hash: overrideScopeSession,
                                module_key: mod.key,
                                can_view: perms.is_admin || perms.modules.includes(mod.key),
                                can_create: perms.is_admin || (perms.modules.includes(mod.key) && perms.can_edit),
                                can_edit: perms.is_admin || (perms.modules.includes(mod.key) && perms.can_edit),
                                can_delete: perms.is_admin || (perms.modules.includes(mod.key) && perms.can_delete),
                                can_export: perms.is_admin || perms.modules.includes(mod.key),
                                can_import: perms.is_admin,
                                can_approve: perms.is_admin,
                              };
                              const toggleOv = (field: keyof PermissionOverrideItem) => {
                                setOverridesList((prev) => {
                                  const without = prev.filter(
                                    (x) =>
                                      !(
                                        x.module_key === mod.key &&
                                        (x.session_token_hash || '') === overrideScopeSession
                                      ),
                                  );
                                  const nextVal = !Boolean(existing[field]);
                                  return [...without, { ...existing, [field]: nextVal }];
                                });
                              };
                              return (
                                <tr key={mod.key}>
                                  <td className="py-1 px-2 font-medium truncate max-w-[140px]">{mod.label}</td>
                                  {permissionActions.map((act) => {
                                    const colKey = `can_${act}` as keyof PermissionOverrideItem;
                                    return (
                                      <td key={act} className="py-1 px-1 text-center">
                                        <input
                                          type="checkbox"
                                          checked={Boolean(existing[colKey])}
                                          onChange={() => toggleOv(colKey)}
                                        />
                                      </td>
                                    );
                                  })}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          )}

          <div className={`${(editPersonId ? canEdit : canCreate) ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-2.5`}>
            {recoveryBanner && (
              <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold text-amber-900 dark:text-amber-200">
                    کد یک‌بارمصرف بازیابی رمز عبور برای «{recoveryBanner.target_name}»
                  </div>
                  <div className="text-[11px] text-amber-800 dark:text-amber-300">
                    نام کاربری / کد پرسنلی: <span className="font-mono-tabular font-semibold">{recoveryBanner.personnel_code}</span> · کد بازیابی:{' '}
                    <span className="font-mono-tabular font-bold text-sm select-all">{recoveryBanner.recovery_code}</span> · اعتبار تا:{' '}
                    <span className="font-mono-tabular">
                      {recoveryBanner.expires_at_jalali || formatDateTime(recoveryBanner.expires_at, prefs, true)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(recoveryBanner.recovery_code);
                      onNotifySaved('کد بازیابی در حافظه کپی شد.');
                    }}
                    className="px-2.5 py-1 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-medium cursor-pointer"
                  >
                    کپی کد
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecoveryBanner(null)}
                    className="px-2 py-1 rounded-lg border border-amber-400 dark:border-amber-700 text-[11px] cursor-pointer"
                  >
                    بستن
                  </button>
                </div>
              </div>
            )}
            <input
              type="text"
              value={personSearch}
              onChange={(e) => setPersonSearch(e.target.value)}
              placeholder="جستجوی پرسنل بر اساس نام، شماره پرسنلی، سمت یا واحد سازمانی..."
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 text-right font-medium">نام و کد پرسنلی</th>
                    <th className="py-2.5 px-3 text-right font-medium">واحد / سمت / شیفت</th>
                    <th className="py-2.5 px-3 text-right font-medium">دارایی‌ها (با توارث)</th>
                    <th className="py-2.5 px-3 text-center font-medium">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {filteredPersonnel.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {p.full_name}
                          {p.approval_status === 'pending' && (
                            <span className="mr-1.5 text-[10px] text-amber-700 dark:text-amber-400">(در انتظار تایید)</span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400">
                          {p.personnel_code} · {p.has_login ? `نام کاربری: ${p.username}` : 'بدون حساب ورود'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                        <div className="font-medium">
                          {p.role_title || '—'}
                          {p.org_unit_name ? ` · ${p.org_unit_name}` : ''}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {p.shift_code ? `کد شیفت ${p.shift_code}` : p.shift_name || 'بدون شیفت'} · تخصص:{' '}
                          {p.discipline_scope || 'همه'}
                          {p.supervisor_name ? ` · مدیر: ${p.supervisor_name}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                        <div className="truncate max-w-xs">{p.responsibilities || '—'}</div>
                        <div className="text-[11px] text-blue-700 dark:text-blue-400 tabular-nums">
                          محدوده: {p.scoped_asset_ids?.length ? `${p.scoped_asset_ids.length} بخش` : 'کل کارخانه'}
                          {p.hide_parts_detail ? ' · بدون دسترسی قطعات' : ''} ·{' '}
                          {p.permissions.is_admin ? 'دسترسی کامل' : `${p.permissions.modules.length} ماژول`}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap space-x-2 space-x-reverse">
                        {canEdit && (!p.is_developer || currentUserIsDeveloper) && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditPersonId(p.id);
                              setFirstName(p.first_name);
                              setLastName(p.last_name);
                              setPersonnelCode(p.personnel_code);
                              setRoleId(p.role_id ? String(p.role_id) : '');
                              setShiftId(p.shift_id ? String(p.shift_id) : '');
                              setShiftCodeId(p.shift_code_id ? String(p.shift_code_id) : '');
                              setPersonOrgUnitId(p.org_unit_id ? String(p.org_unit_id) : '');
                              setSupervisorId(p.supervisor_id ? String(p.supervisor_id) : '');
                              setPersonPermGroupId(p.permission_group_id ? String(p.permission_group_id) : '');
                              setDisciplineScope(p.discipline_scope || 'همه');
                              setScopedOrgUnitIds(p.scoped_org_unit_ids ?? []);
                              setScopedAssetIds(p.scoped_asset_ids ?? []);
                              setPersonApprovalChain(p.approval_chain ?? []);
                              setHidePartsDetail(Boolean(p.hide_parts_detail));
                              setPersonDuties(p.responsibilities);
                              setPhone(p.phone);
                              setEnableLogin(Boolean(p.has_login));
                              setPassword('');
                              setIsActive(Boolean(p.is_active));
                              setPerms(p.permissions);
                              void loadOverridesForPerson(p.id);
                            }}
                            className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            ویرایش
                          </button>
                        )}
                        {isApprover && p.has_login && !p.is_developer && (
                          <button
                            type="button"
                            disabled={issuingRecoveryId === p.id}
                            onClick={async () => {
                              setIssuingRecoveryId(p.id);
                              try {
                                const res = await api.issueRecoveryCode(p.id);
                                setRecoveryBanner(res);
                                onNotifySaved(`کد بازیابی ۲۴ ساعته برای «${res.target_name}» صادر شد.`);
                              } catch (err) {
                                onNotifyError(err instanceof Error ? err.message : 'خطا در صدور کد بازیابی رمز');
                              } finally {
                                setIssuingRecoveryId(null);
                              }
                            }}
                            className="text-amber-700 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-50"
                          >
                            {issuingRecoveryId === p.id ? 'صدور...' : 'کد بازیابی رمز'}
                          </button>
                        )}
                        {canDelete && !p.is_developer && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deletePersonnel(p.id);
                              await refreshAll();
                              onDataMutated();
                              onNotifySaved(`«${p.full_name}» حذف شد.`);
                            }}
                            className="text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                          >
                            حذف
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Dynamic Hierarchy Roles & Job Titles */}
      {tab === 'roles' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {(editRoleId ? canEdit : canCreate) && (
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                {editRoleId ? 'ویرایش سمت / شغل سازمانی' : 'افزودن سمت و شغل جدید'}
              </h4>
              {editRoleId && canCreate && (
                <button
                  type="button"
                  onClick={resetRoleDraft}
                  className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  + سمت / شغل جدید
                </button>
              )}
            </div>
            <label className="block space-y-1">
              <span>عنوان سمت / شغل *</span>
              <input
                type="text"
                value={roleTitle}
                onChange={(e) => setRoleTitle(e.target.value)}
                placeholder="مثلاً: مسئول IT، سرپرست برق، تکنسین جوشکاری، کنترل کیفی..."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>رده سلسله‌مراتب (۱ بالاترین)</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={roleRank}
                  onChange={(e) => setRoleRank(Number(e.target.value) || 1)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>سمت بالادستی (گزارش‌دهی به)</span>
                <select
                  value={parentRoleId}
                  onChange={(e) => setParentRoleId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">بالاترین رده (بدون والد)</option>
                  {roles
                    .filter((r) => r.id !== editRoleId)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <label className="block space-y-1">
              <span>شرح وظایف پیش‌فرض این سمت / شغل</span>
              <textarea
                rows={2}
                value={roleDuties}
                onChange={(e) => setRoleDuties(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <button
              type="button"
              onClick={async () => {
                if (!roleTitle.trim()) {
                  onNotifyError('عنوان سمت / شغل را وارد کنید.');
                  return;
                }
                try {
                  await api.saveRole({
                    id: editRoleId ?? undefined,
                    title: roleTitle,
                    hierarchy_rank: roleRank,
                    parent_role_id: parentRoleId ? Number(parentRoleId) : null,
                    default_duties: roleDuties,
                  });
                  resetRoleDraft();
                  await refreshAll();
                  onNotifySaved('سمت / شغل جدید در لیست ذخیره شد.');
                } catch (err) {
                  onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره سمت');
                }
              }}
              className="w-full py-2 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white font-semibold cursor-pointer"
            >
              {editRoleId ? 'به‌روزرسانی سمت / شغل' : '+ افزودن به لیست سمت‌ها و مشاغل'}
            </button>
          </div>
          )}

          <div className={`${(editRoleId ? canEdit : canCreate) ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-2`}>
            {roles.map((r) => (
              <div
                key={r.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-white dark:bg-slate-900 flex items-center justify-between gap-3"
              >
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    <span className="font-mono-tabular text-blue-700 dark:text-blue-400 ml-2">رده {r.hierarchy_rank}</span>
                    {r.title}
                    {r.parent_role_title && (
                      <span className="text-[11px] font-normal text-slate-400 mr-2">
                        (گزارش‌دهی به: {r.parent_role_title})
                      </span>
                    )}
                  </div>
                  <div className="text-slate-500 dark:text-slate-400 mt-0.5">{r.default_duties || '—'}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditRoleId(r.id);
                        setRoleTitle(r.title);
                        setRoleRank(r.hierarchy_rank);
                        setParentRoleId(r.parent_role_id ? String(r.parent_role_id) : '');
                        setRoleDuties(r.default_duties);
                      }}
                      className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      ویرایش
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteRole(r.id);
                        await refreshAll();
                        onNotifySaved(`سمت «${r.title}» حذف شد.`);
                      }}
                      className="text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                    >
                      حذف
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: Configurable Shift Types, Numeric Codes, Global Rotation Sequence & Roster Calculator */}
      {tab === 'shifts' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Shift System Builder (Build from Scratch) */}
            {(canCreate || canEdit) && (
            <div className="lg:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                  تعریف سیستم شیفت، کدهای شیفت و جدول توالی چرخه (ساخت از صفر)
                </h4>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => applyPresetShiftCount(3, 8)}
                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] cursor-pointer"
                  >
                    الگوی ۳ شیفت ۸ساعته
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPresetShiftCount(4, 12)}
                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] cursor-pointer"
                  >
                    الگوی ۴ شیفت ۱۲ساعته
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPresetShiftCount(4, 8)}
                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] cursor-pointer"
                  >
                    الگوی ۴ شیفت ۸ساعته
                  </button>
                </div>
              </div>

              {/* Saved Shift Types Selector */}
              <div className="flex flex-wrap items-center gap-1.5">
                {shiftTypes.map((st) => (
                  <div key={st.id} className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => loadShiftTypeIntoEditor(st)}
                      className={`px-2.5 py-1 rounded-md border text-[11px] cursor-pointer ${
                        editShiftTypeId === st.id
                          ? 'border-blue-600 bg-blue-700 text-white'
                          : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
                      }`}
                    >
                      {st.name}
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteShiftType(st.id);
                          setEditShiftTypeId(null);
                          setStName('');
                          setStSlots([]);
                          setStCodes([]);
                          setStRotationMap({});
                          await refreshAll();
                          onNotifySaved(`سیستم شیفت «${st.name}» حذف شد.`);
                        }}
                        title="حذف سیستم شیفت"
                        className="px-1.5 py-1 rounded border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 text-[11px] cursor-pointer"
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
                {canCreate && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditShiftTypeId(null);
                      setStName('');
                      setStShiftCount(3);
                      setStHoursPerShift(8);
                      setStCycleDays(3);
                      setStCycleStart(getCurrentTehranDateIso());
                      setStNotes('');
                      setStSlots([]);
                      setStCodes([]);
                      setStRotationMap({});
                    }}
                    className="px-2.5 py-1 rounded-md border border-dashed border-blue-500 text-blue-700 dark:text-blue-400 text-[11px] cursor-pointer"
                  >
                    + ایجاد سیستم شیفت جدید از صفر
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <label className="block space-y-1 col-span-2">
                  <span>عنوان سیستم شیفت *</span>
                  <input
                    type="text"
                    value={stName}
                    onChange={(e) => setStName(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </label>
                <label className="block space-y-1">
                  <span>تعداد کدهای شیفت</span>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={stShiftCount}
                    onChange={(e) => setStShiftCount(Math.max(1, Number(e.target.value) || 3))}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
                <label className="block space-y-1">
                  <span>ساعت هر شیفت</span>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    step={0.5}
                    value={stHoursPerShift}
                    onChange={(e) => setStHoursPerShift(Math.max(1, Number(e.target.value) || 8))}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
                <div className="block space-y-1 col-span-2">
                  <span>تاریخ شروع شمارش چرخه</span>
                  <JalaliDatePicker value={stCycleStart} onChange={setStCycleStart} prefs={prefs} />
                </div>
                <label className="block space-y-1 col-span-2">
                  <span>طول دوره چرخه (تعداد روز)</span>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={stCycleDays}
                    onChange={(e) => setStCycleDays(Math.max(1, Math.min(31, Number(e.target.value) || 4)))}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
              </div>

              {/* Editable Time Slots */}
              <div className="space-y-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">بازه ساعتی نوبت‌ها (مثلاً صبح/عصر/شب یا ۱۲ ساعته):</span>
                  <button
                    type="button"
                    onClick={() =>
                      setStSlots((prev) => [
                        ...prev,
                        { slot_key: `slot_${prev.length + 1}`, label: `نوبت ${prev.length + 1}`, start_time: '07:00', end_time: '15:00' },
                      ])
                    }
                    className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + افزودن نوبت ساعتی
                  </button>
                </div>
                <div className="space-y-1">
                  {stSlots.map((sl, idx) => (
                    <div key={`${sl.slot_key}-${idx}`} className="grid grid-cols-12 gap-1.5 items-center">
                      <input
                        type="text"
                        value={sl.label}
                        onChange={(e) =>
                          setStSlots((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))
                        }
                        className="col-span-5 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <input
                        type="time"
                        value={sl.start_time}
                        onChange={(e) =>
                          setStSlots((prev) => prev.map((x, i) => (i === idx ? { ...x, start_time: e.target.value } : x)))
                        }
                        className="col-span-3 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                      <input
                        type="time"
                        value={sl.end_time}
                        onChange={(e) =>
                          setStSlots((prev) => prev.map((x, i) => (i === idx ? { ...x, end_time: e.target.value } : x)))
                        }
                        className="col-span-3 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                      />
                      <button
                        type="button"
                        onClick={() => setStSlots((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 text-red-700 text-center cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Editable Numeric Shift Codes */}
              <div className="space-y-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">کدهای عددی شیفت (مثلاً ۳۱-۳۳ یا ۴۱-۴۴):</span>
                  <button
                    type="button"
                    onClick={() =>
                      setStCodes((prev) => [...prev, { code: `${stShiftCount}${prev.length + 1}`, label: `کد جدید` }])
                    }
                    className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + افزودن کد
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {stCodes.map((c, idx) => (
                    <div key={idx} className="flex items-center gap-1">
                      <input
                        type="text"
                        value={c.code}
                        onChange={(e) =>
                          setStCodes((prev) => prev.map((x, i) => (i === idx ? { ...x, code: e.target.value, label: `کد ${e.target.value}` } : x)))
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular text-center"
                      />
                      {stCodes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setStCodes((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-red-700 cursor-pointer"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Rotation Sequence Table Grid */}
              <div className="space-y-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                <div className="font-semibold">جدول توالی چرخه (هر روز کدام کد در کدام نوبت یا OFF است):</div>
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-1.5 px-2 text-right">روز چرخه</th>
                        {stCodes.map((c, idx) => (
                          <th key={idx} className="py-1.5 px-2 text-center font-mono-tabular">
                            کد {c.code}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {Array.from({ length: stCycleDays }, (_, dIdx) => (
                        <tr key={dIdx}>
                          <td className="py-1 px-2 font-mono-tabular font-medium whitespace-nowrap">
                            روز {dIdx + 1}
                          </td>
                          {stCodes.map((c, cIdx) => {
                            const key = `${dIdx}:${c.code}`;
                            const val = stRotationMap[key] || 'OFF';
                            return (
                              <td key={cIdx} className="py-1 px-1">
                                <select
                                  value={val}
                                  onChange={(e) =>
                                    setStRotationMap((prev) => ({ ...prev, [key]: e.target.value }))
                                  }
                                  className="w-full px-1 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                                >
                                  <option value="OFF">استراحت (OFF)</option>
                                  {stSlots.map((sl) => (
                                    <option key={sl.slot_key} value={sl.slot_key}>
                                      {sl.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            )}

            {/* Right: Shift Forecast & On-Duty Calculator */}
            <div className={`${canCreate || canEdit ? 'lg:col-span-6' : 'lg:col-span-12'} space-y-3`}>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                  <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                    محاسبه خودکار مسئولین و پرسنل شیفت‌های آینده
                  </h4>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRosterDate(getCurrentTehranDateIso());
                        setRosterTime(getCurrentTehranTimeHm());
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium cursor-pointer"
                    >
                      هم‌اکنون
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const next = await api.calculateShiftRoster({
                          date: rosterDate,
                          time: rosterTime,
                          days: rosterDays,
                          org_unit_id: rosterOrgUnitId || undefined,
                        });
                        setRoster(next);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                    >
                      محاسبه برنامه شیفت
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="block space-y-1">
                    <span>تاریخ شروع</span>
                    <JalaliDatePicker value={rosterDate} onChange={setRosterDate} prefs={prefs} />
                  </div>
                  <label className="block space-y-1">
                    <span>ساعت بررسی</span>
                    <input
                      type="time"
                      value={rosterTime}
                      onChange={(e) => setRosterTime(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span>تعداد روز آینده</span>
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={rosterDays}
                      onChange={(e) => setRosterDays(Math.max(1, Math.min(31, Number(e.target.value) || 7)))}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span>فیلتر واحد</span>
                    <select
                      value={rosterOrgUnitId}
                      onChange={(e) => setRosterOrgUnitId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="">همه واحدها</option>
                      {orgUnitsFlat.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* On Duty Now Box */}
                {roster && (
                  <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-1.5">
                    <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                      افراد حاضر در تاریخ{' '}
                      <span className="font-mono-tabular">{formatDate(roster.reference_date, prefs)}</span> ساعت{' '}
                      <span className="font-mono-tabular">{roster.reference_time}</span> ({roster.on_duty_now.length} نفر):
                    </div>
                    {roster.on_duty_now.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {roster.on_duty_now.map((p) => (
                          <span
                            key={`${p.id}-${p.shift_code}`}
                            className="px-2 py-1 rounded border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-slate-900 text-[11px]"
                          >
                            {p.full_name} · کد {p.shift_code} ({p.slot_label} · {p.discipline_scope})
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500">پرسنلی با کد شیفت فعال در این ساعت یافت نشد.</div>
                    )}
                  </div>
                )}

                {/* Calendar Preview */}
                {roster && (
                  <div className="space-y-2 max-h-96 overflow-y-auto">
                    {roster.calendar.map((day) => (
                      <div
                        key={day.date}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-1.5"
                      >
                        <div className="font-semibold text-slate-800 dark:text-slate-100">
                          {day.weekday} · <span className="font-mono-tabular">{formatDate(day.date, prefs)}</span>
                        </div>
                        {day.shift_types.map((stDay) => (
                          <div key={stDay.shift_type_id} className="text-[11px] space-y-1 pr-2 border-r-2 border-slate-200 dark:border-slate-700">
                            <div className="text-slate-500 dark:text-slate-400">
                              {stDay.shift_type_name} (روز {stDay.cycle_day_number} از {stDay.cycle_days})
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                              {stDay.slots.map((sl) => (
                                <div key={sl.slot_key} className="rounded bg-slate-50 dark:bg-slate-950/50 px-2 py-1">
                                  <span className="font-medium">{sl.label}</span>{' '}
                                  <span className="font-mono-tabular text-slate-400">
                                    ({sl.start_time}-{sl.end_time}):
                                  </span>{' '}
                                  {sl.assigned_codes.length > 0
                                    ? sl.assigned_codes
                                        .map(
                                          (ac) =>
                                            `کد ${ac.code}${ac.personnel.length ? ` [${ac.personnel.map((x) => x.full_name).join('، ')}]` : ''}`,
                                        )
                                        .join(' | ')
                                    : '—'}
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Legacy Fixed Shifts Accordion */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
                <button
                  type="button"
                  onClick={() => setShowLegacyShifts((v) => !v)}
                  className="w-full flex items-center justify-between font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <span>شیفت‌های ثابت پایه ({shifts.length})</span>
                  <span className="text-blue-700 dark:text-blue-400">{showLegacyShifts ? 'بستن' : 'نمایش'}</span>
                </button>
                {showLegacyShifts && (
                  <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="grid grid-cols-4 gap-1.5">
                      <input
                        type="text"
                        value={shiftName}
                        onChange={(e) => setShiftName(e.target.value)}
                        placeholder="نام شیفت ثابت..."
                        className="col-span-2 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                      <input
                        type="time"
                        value={shiftStart}
                        onChange={(e) => setShiftStart(e.target.value)}
                        className="px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!shiftName.trim()) return;
                          await api.saveShift({ id: editShiftId ?? undefined, name: shiftName, start_time: shiftStart, end_time: shiftEnd, notes: shiftNotes });
                          resetShiftDraft();
                          await refreshAll();
                        }}
                        className="px-2 py-1 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 cursor-pointer"
                      >
                        افزودن
                      </button>
                    </div>
                    {shifts.map((s) => (
                      <div key={s.id} className="flex items-center justify-between text-[11px]">
                        <span>
                          {s.name} ({s.start_time}-{s.end_time})
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteShift(s.id);
                            await refreshAll();
                          }}
                          className="text-red-700 cursor-pointer"
                        >
                          حذف
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: Permission Groups («ایجاد دسترسی‌های گروهی») + Matrix + Scope + Approval Chain + Bulk Apply */}
      {tab === 'permission_groups' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {(editGroupId ? canEdit : canCreate) && (
            <div className="lg:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-slate-800">
                <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                  {editGroupId ? `ویرایش گروه دسترسی: ${grpName}` : 'ایجاد گروه دسترسی و زنجیره تایید جدید'}
                </h4>
                {editGroupId && canCreate && (
                  <button
                    type="button"
                    onClick={resetGroupDraft}
                    className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + گروه جدید
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span>نام گروه دسترسی *</span>
                  <input
                    type="text"
                    value={grpName}
                    onChange={(e) => setGrpName(e.target.value)}
                    placeholder="مثلاً: سرپرستان مکانیک، اپراتورهای سالن A، انبارداران..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </label>
                <label className="block space-y-1">
                  <span>محدوده رویت زیرمجموعه‌ها</span>
                  <select
                    value={grpScopeMode}
                    onChange={(e) => setGrpScopeMode(e.target.value as typeof grpScopeMode)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="subordinate">فقط زیرمجموعه‌ها (پرسنل، واحدها و تجهیزات زیرمجموعه)</option>
                    <option value="unit">هم‌واحد و زیرشاخه‌های مجاز</option>
                    <option value="all">دسترسی کامل سازمانی (مدیران ارشد)</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span>سمت هدف پیش‌فرض (اختیاری)</span>
                  <select
                    value={grpTargetRoleId}
                    onChange={(e) => setGrpTargetRoleId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="">همه سمت‌ها</option>
                    {availableRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        رده {r.hierarchy_rank} — {r.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span>توضیحات گروه</span>
                  <input
                    type="text"
                    value={grpDesc}
                    onChange={(e) => setGrpDesc(e.target.value)}
                    placeholder="کاربرد یا محدوده این قالب دسترسی..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 space-y-1">
                  <div className="font-medium text-slate-700 dark:text-slate-200">
                    واحدهای سازمانی مجاز ({grpScopedOrgUnitIds.length}):
                  </div>
                  <div className="max-h-24 overflow-y-auto space-y-0.5">
                    {orgUnitsFlat.map((u) => {
                      const checked = grpScopedOrgUnitIds.includes(u.id);
                      return (
                        <label key={u.id} className="flex items-center gap-1.5 cursor-pointer text-[11px]">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setGrpScopedOrgUnitIds((prev) =>
                                checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                              )
                            }
                          />
                          <span className="truncate">{u.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 space-y-1">
                  <div className="font-medium text-slate-700 dark:text-slate-200">
                    تجهیزات / بخش‌های مجاز ({grpScopedAssetIds.length}):
                  </div>
                  <div className="max-h-24 overflow-y-auto space-y-0.5">
                    {equipmentNodesForScope.map((a) => {
                      const checked = grpScopedAssetIds.includes(a.id);
                      return (
                        <label key={a.id} className="flex items-center gap-1.5 cursor-pointer text-[11px]">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setGrpScopedAssetIds((prev) =>
                                checked ? prev.filter((id) => id !== a.id) : [...prev, a.id],
                              )
                            }
                          />
                          <span className="truncate">
                            {a.name} ({a.level_label})
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-blue-700 dark:text-blue-400">
                <input
                  type="checkbox"
                  checked={grpIsAdmin}
                  onChange={(e) => setGrpIsAdmin(e.target.checked)}
                />
                <span>دسترسی مدیر کل برای اعضای این گروه</span>
              </label>

              {!grpIsAdmin && (
                <div className="overflow-x-auto max-h-60 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-1.5 px-2 text-right">ماژول / فرم</th>
                        {permissionActions.map((act) => (
                          <th key={act} className="py-1.5 px-1 text-center">
                            {ACTION_LABELS_FA[act] ?? act}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {permissionModules
                        .filter((m) => m.key !== 'developer')
                        .map((mod) => {
                          const row = grpActions[mod.key] ?? {
                            view: false,
                            create: false,
                            edit: false,
                            delete: false,
                            export: false,
                            import: false,
                            approve: false,
                          };
                          return (
                            <tr key={mod.key}>
                              <td className="py-1 px-2 font-medium truncate max-w-[150px]">{mod.label}</td>
                              {permissionActions.map((act) => (
                                <td key={act} className="py-1 px-1 text-center">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(row[act])}
                                    onChange={() =>
                                      setGrpActions((prev) => ({
                                        ...prev,
                                        [mod.key]: {
                                          ...row,
                                          [act]: !row[act],
                                          ...(act !== 'view' && !row[act] ? { view: true } : {}),
                                        },
                                      }))
                                    }
                                  />
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Group Approval Chain Builder */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    زنجیره تایید پیش‌فرض گروه ({grpApprovalChain.length} مرحله)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setGrpApprovalChain((prev) => [
                        ...prev,
                        { order: prev.length + 1, stage_title: `مرحله ${prev.length + 1}`, approver_mode: 'direct_supervisor' },
                      ])
                    }
                    className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + افزودن مرحله تایید
                  </button>
                </div>
                {grpApprovalChain.map((step, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-1 items-center text-[11px]">
                    <input
                      type="text"
                      value={step.stage_title}
                      onChange={(e) =>
                        setGrpApprovalChain((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, stage_title: e.target.value } : x)),
                        )
                      }
                      className="col-span-4 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <select
                      value={step.approver_mode}
                      onChange={(e) =>
                        setGrpApprovalChain((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, approver_mode: e.target.value as ApprovalChainStep['approver_mode'] } : x,
                          ),
                        )
                      }
                      className="col-span-4 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      {APPROVER_MODE_LABELS.map((m) => (
                        <option key={m.key} value={m.key}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <div className="col-span-3">
                      {step.approver_mode === 'role' ? (
                        <select
                          value={step.role_id ? String(step.role_id) : ''}
                          onChange={(e) =>
                            setGrpApprovalChain((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, role_id: e.target.value ? Number(e.target.value) : null } : x,
                              ),
                            )
                          }
                          className="w-full px-1 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        >
                          <option value="">سمت...</option>
                          {availableRoles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.title}
                            </option>
                          ))}
                        </select>
                      ) : step.approver_mode === 'person' ? (
                        <select
                          value={step.approver_id ? String(step.approver_id) : ''}
                          onChange={(e) =>
                            setGrpApprovalChain((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, approver_id: e.target.value ? Number(e.target.value) : null } : x,
                              ),
                            )
                          }
                          className="w-full px-1 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        >
                          <option value="">فرد...</option>
                          {personnel.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.full_name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-slate-400">خودکار</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setGrpApprovalChain((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 text-red-700 cursor-pointer text-center"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={async () => {
                  if (!grpName.trim()) {
                    onNotifyError('نام گروه دسترسی را وارد کنید.');
                    return;
                  }
                  try {
                    const saved = await api.savePermissionGroup(buildGroupPayload());
                    await refreshAll();
                    loadGroupIntoDraft(saved.item);
                    setApplyTargetGroupId(saved.item.id);
                    onDataMutated();
                    onNotifySaved(`گروه دسترسی «${saved.item.name}» ذخیره شد.`);
                  } catch (err) {
                    onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره گروه دسترسی');
                  }
                }}
                className="w-full py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
              >
                {editGroupId ? 'به‌روزرسانی گروه دسترسی' : '+ ذخیره گروه دسترسی'}
              </button>
            </div>
          )}

          <div className={`${(editGroupId ? canEdit : canCreate) ? 'lg:col-span-6' : 'lg:col-span-12'} space-y-3`}>
            <div className="space-y-2">
              {permissionGroups.map((g) => (
                <div
                  key={g.id}
                  className={`rounded-xl border p-3 bg-white dark:bg-slate-900 space-y-1.5 ${
                    applyTargetGroupId === g.id
                      ? 'border-blue-500 ring-1 ring-blue-500/30'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900 dark:text-slate-100">{g.name}</span>
                      <span className="mr-2 text-[11px] text-blue-700 dark:text-blue-400">
                        {g.scope_mode === 'all' ? 'کل سازمان' : g.scope_mode === 'unit' ? 'هم‌واحد' : 'زیرمجموعه'}
                        {g.members_count !== undefined ? ` · ${g.members_count} عضو` : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {(canEdit || isApprover) && (
                        <button
                          type="button"
                          onClick={() => setApplyTargetGroupId(g.id)}
                          className="text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                        >
                          انتخاب برای اعمال
                        </button>
                      )}
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => loadGroupIntoDraft(g)}
                          className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          ویرایش
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deletePermissionGroup(g.id);
                            if (editGroupId === g.id) resetGroupDraft();
                            if (applyTargetGroupId === g.id) setApplyTargetGroupId(null);
                            await refreshAll();
                            onNotifySaved(`گروه دسترسی «${g.name}» حذف شد.`);
                          }}
                          className="text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                        >
                          حذف
                        </button>
                      )}
                    </div>
                  </div>
                  {g.description && <div className="text-slate-500">{g.description}</div>}
                  <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                    <span>ماژول‌ها: {g.permissions?.is_admin ? 'همه (مدیر کل)' : g.permissions?.modules?.length ?? 0}</span>
                    <span>واحدهای مجاز: {g.scoped_org_unit_ids?.length ?? 0}</span>
                    <span>تجهیزات مجاز: {g.scoped_asset_ids?.length ?? 0}</span>
                    <span>مراحل تایید: {g.approval_chain?.length ?? 0}</span>
                  </div>
                </div>
              ))}
              {permissionGroups.length === 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-slate-500">
                  هنوز گروه دسترسی تعریف نشده است. از فرم مقابل اولین قالب دسترسی گروهی را ایجاد کنید.
                </div>
              )}
            </div>

            {(canEdit || isApprover) && permissionGroups.length > 0 && (
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 space-y-2.5">
                <div className="font-semibold text-sm text-emerald-900 dark:text-emerald-200">
                  اعمال یکجای گروه دسترسی روی پرسنل، سمت یا واحد سازمانی
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="block space-y-1">
                    <span>گروه انتخاب‌شده</span>
                    <select
                      value={applyTargetGroupId ?? ''}
                      onChange={(e) => setApplyTargetGroupId(e.target.value ? Number(e.target.value) : null)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="">انتخاب گروه...</option>
                      {permissionGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span>اعمال به همه اعضای سمت</span>
                    <select
                      value={applyRoleId}
                      onChange={(e) => setApplyRoleId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="">—</option>
                      {availableRoles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span>اعمال به همه اعضای واحد</span>
                    <select
                      value={applyOrgUnitId}
                      onChange={(e) => setApplyOrgUnitId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="">—</option>
                      {orgUnitsFlat.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="space-y-1">
                  <div className="font-medium text-slate-700 dark:text-slate-200">
                    یا انتخاب مستقیم پرسنل ({applyPersonIds.length} نفر):
                  </div>
                  <div className="max-h-32 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2">
                    {personnel
                      .filter((p) => !p.is_developer)
                      .map((p) => {
                        const checked = applyPersonIds.includes(p.id);
                        return (
                          <label key={p.id} className="inline-flex items-center gap-1 cursor-pointer text-[11px]">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setApplyPersonIds((prev) =>
                                  checked ? prev.filter((id) => id !== p.id) : [...prev, p.id],
                                )
                              }
                            />
                            <span className="truncate">{p.full_name}</span>
                          </label>
                        );
                      })}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={applyBusy || !applyTargetGroupId}
                  onClick={async () => {
                    if (!applyTargetGroupId) return;
                    if (applyPersonIds.length === 0 && !applyRoleId && !applyOrgUnitId) {
                      onNotifyError('حداقل یک فرد، سمت یا واحد سازمانی برای اعمال انتخاب کنید.');
                      return;
                    }
                    setApplyBusy(true);
                    try {
                      const res = await api.applyPermissionGroup(applyTargetGroupId, {
                        personnel_ids: applyPersonIds.length > 0 ? applyPersonIds : undefined,
                        role_id: applyRoleId ? Number(applyRoleId) : undefined,
                        org_unit_id: applyOrgUnitId ? Number(applyOrgUnitId) : undefined,
                      });
                      setApplyPersonIds([]);
                      setApplyRoleId('');
                      setApplyOrgUnitId('');
                      await refreshAll();
                      onDataMutated();
                      onRefreshAppAuth?.();
                      onNotifySaved(`دسترسی‌های گروهی برای ${res.applied_count} پرسنل اعمال شد.`);
                    } catch (err) {
                      onNotifyError(err instanceof Error ? err.message : 'خطا در اعمال دسترسی گروهی');
                    } finally {
                      setApplyBusy(false);
                    }
                  }}
                  className="w-full py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {applyBusy ? 'در حال اعمال...' : 'اعمال یکجای دسترسی گروهی'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: Hierarchical Asset Responsibilities with Cascading Inheritance */}
      {tab === 'responsibilities' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {(canCreate || canEdit) && (
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
              انتساب مسئول به گره درختی (با توارث خودکار به زیرمجموعه‌ها)
            </h4>
            <p className="text-slate-500 dark:text-slate-400">
              هر مسئولیت ثبت‌شده در سطوح بالاتر (مانند کارخانه یا بخش‌ها)، به‌صورت خودکار به تمام زیرمجموعه‌ها به ارث می‌رسد.
            </p>

            <TreeBrowser
              items={resolvedAssetsTree}
              selectedId={respAssetId}
              onSelect={(node) => setRespAssetId(node.id)}
              getLabel={(n) => n.name}
              getSubLabel={(n) => n.level_label}
              getCode={(n) => n.code}
              title="انتخاب بخش، دستگاه یا تجهیز از درخت دارایی:"
              maxHeightClass="max-h-48"
              defaultExpandDepth={2}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>فرد مسئول</span>
                <select
                  value={respPersonId}
                  onChange={(e) => setRespPersonId(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {personnel.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.role_title || 'بدون سمت'}
                      {p.org_unit_name ? ` · ${p.org_unit_name}` : ''})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span>نقش اتصال روی تجهیز</span>
                <select
                  value={respRole}
                  onChange={(e) => setRespRole(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {RESPONSIBILITY_ROLES.map((rr) => (
                    <option key={rr.key} value={rr.key}>
                      {rr.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-1.5">
              <span>عنوان وظیفه / مسئولیت روی این گره *</span>
              <div className="flex flex-wrap gap-1">
                {QUICK_TASK_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setRespTitle(preset)}
                    className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                      respTitle === preset
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={respTitle}
                onChange={(e) => setRespTitle(e.target.value)}
                placeholder="مثلاً: مسئول برق، اپراتور، کنترل کیفی (QC)، مدیر تولید..."
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>

            <label className="block space-y-1">
              <span>توضیحات وظیفه</span>
              <input
                type="text"
                value={respNotes}
                onChange={(e) => setRespNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
          </div>
          )}

          <div className={`${canCreate || canEdit ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-2.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                {showAllDirectResp
                  ? `کل انتساب‌های مستقیم سامانه (${responsibilities.length})`
                  : `مسئولین گره انتخاب‌شده (مستقیم + ارث‌بری: ${selectedAssetResps.length})`}
              </div>
              <button
                type="button"
                onClick={() => setShowAllDirectResp((v) => !v)}
                className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
              >
                {showAllDirectResp ? 'نمایش مسئولین گره انتخابی (با توارث)' : 'مشاهده کل جدول انتساب‌ها'}
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 text-right font-medium">دارایی / منشأ توارث</th>
                    <th className="py-2.5 px-3 text-right font-medium">مسئول و سمت</th>
                    <th className="py-2.5 px-3 text-right font-medium">نوع مسئولیت</th>
                    <th className="py-2.5 px-3 text-center font-medium">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {(showAllDirectResp ? responsibilities : selectedAssetResps).map((r, idx) => (
                    <tr key={`${r.id}-${r.is_inherited ? 'inh' : 'dir'}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{r.asset_name}</div>
                        {r.is_inherited ? (
                          <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                            ارث‌بری خودکار از: {r.inherited_from_name} ({r.inherited_from_level_label})
                          </div>
                        ) : (
                          <div className="text-[11px] font-mono-tabular text-slate-400">
                            مستقیم · {r.level_label} · {r.asset_code}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium">{r.full_name}</div>
                        <div className="text-[11px] text-slate-400">
                          {r.role_title || '—'} · {r.shift_name || '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-blue-700 dark:text-blue-400">
                          {r.responsibility_title}
                          {r.responsibility_role_label ? ` · ${r.responsibility_role_label}` : ''}
                        </div>
                        {r.notes && <div className="text-[11px] text-slate-400">{r.notes}</div>}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {!r.is_inherited ? (
                          canDelete ? (
                            <button
                              type="button"
                              onClick={async () => {
                                await api.deleteResponsibility(r.id);
                                await refreshAll();
                                onDataMutated();
                                onNotifySaved('مسئولیت حذف شد.');
                              }}
                              className="text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                            >
                              حذف
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">مستقیم</span>
                          )
                        ) : (
                          <span className="text-[11px] text-slate-400">از والد</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {(showAllDirectResp ? responsibilities : selectedAssetResps).length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-500">
                        مسئولیتی برای این گره یافت نشد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
