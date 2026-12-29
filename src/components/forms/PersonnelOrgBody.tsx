import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { DEFAULT_PREFS, formatDate, formatDateTime, formatDigits, type UserLocalePrefs } from '../../i18n';
import type {
  AssetNode,
  AssetResponsibility,
  LeaveSwapItem,
  MonthlyPersonnelSummary,
  OrgRole,
  OrgUnit,
  OvertimeRecord,
  PermissionAction,
  PermissionOverrideItem,
  PersonnelMember,
  ReplacementCandidate,
  ShiftCodeItem,
  ShiftItem,
  ShiftRosterResponse,
  ShiftSlot,
  ShiftTypeItem,
  UserPermissions,
} from '../../types/pm';
import {
  JALALI_MONTHS_FA,
  getCurrentJalaliYM,
  getCurrentTehranDateIso,
  getCurrentTehranTimeHm,
  jalaliMonthBounds,
} from '../../utils/jalali';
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

const OVERTIME_TYPES_FA: Array<{ key: string; label: string }> = [
  { key: 'regular', label: 'اضافه‌کار عادی' },
  { key: 'night', label: 'اضافه‌کار شب‌کاری' },
  { key: 'holiday', label: 'اضافه‌کار تعطیل‌کاری' },
  { key: 'emergency', label: 'اضافه‌کار اضطراری (رفع خرابی)' },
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
  initialLeaveSwaps = [],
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
  const isApprover = Boolean(canApproveUsers || currentUserIsDeveloper || currentUser?.permissions?.is_admin);
  const resolvedAssetsTree =
    propAssetsTree && propAssetsTree.length > 0 ? propAssetsTree : flatAssetsToTree(assets);

  const [tab, setTab] = useState<
    'org_tree' | 'approvals' | 'personnel' | 'roles' | 'shifts' | 'leave_swaps' | 'overtime_hr' | 'responsibilities'
  >(initialPendingApprovals.length > 0 && canApproveUsers ? 'approvals' : 'org_tree');

  const [roles, setRoles] = useState<OrgRole[]>(initialRoles);
  const [shifts, setShifts] = useState<ShiftItem[]>(initialShifts);
  const [shiftTypes, setShiftTypes] = useState<ShiftTypeItem[]>(initialShiftTypes);
  const [shiftCodes, setShiftCodes] = useState<ShiftCodeItem[]>(initialShiftCodes);
  const [roster, setRoster] = useState<ShiftRosterResponse | null>(initialRoster);
  const [personnel, setPersonnel] = useState<PersonnelMember[]>(initialPersonnel);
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
        discipline_scope: string;
        scoped_asset_ids: number[];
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
  const [disciplineScope, setDisciplineScope] = useState<string>('همه');
  const [scopedAssetIds, setScopedAssetIds] = useState<number[]>([]);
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

  // Role Draft
  const [editRoleId, setEditRoleId] = useState<number | null>(null);
  const [roleTitle, setRoleTitle] = useState('');
  const [roleRank, setRoleRank] = useState<number>(5);
  const [parentRoleId, setParentRoleId] = useState<string>('');
  const [roleDuties, setRoleDuties] = useState('');
  const [showQuickRole, setShowQuickRole] = useState(false);
  const [quickRoleTitle, setQuickRoleTitle] = useState('');
  const [quickRoleRank, setQuickRoleRank] = useState<number>(5);

  // Configurable Shift Type + Rotation Sequence State
  const [editShiftTypeId, setEditShiftTypeId] = useState<number | null>(
    initialShiftTypes[0]?.id ?? null,
  );
  const [stName, setStName] = useState(initialShiftTypes[0]?.name ?? 'سیستم ۴ شیفت ۱۲ ساعته');
  const [stShiftCount, setStShiftCount] = useState<number>(initialShiftTypes[0]?.shift_count ?? 4);
  const [stHoursPerShift, setStHoursPerShift] = useState<number>(initialShiftTypes[0]?.hours_per_shift ?? 12);
  const [stCycleDays, setStCycleDays] = useState<number>(initialShiftTypes[0]?.cycle_days ?? 4);
  const [stCycleStart, setStCycleStart] = useState<string>(
    initialShiftTypes[0]?.cycle_start_date ?? getCurrentTehranDateIso(),
  );
  const [stNotes, setStNotes] = useState<string>(initialShiftTypes[0]?.notes ?? '');
  const [stSlots, setStSlots] = useState<ShiftSlot[]>(
    initialShiftTypes[0]?.slots ?? [
      { slot_key: 'day12', label: 'شیفت روزکار', start_time: '07:00', end_time: '19:00' },
      { slot_key: 'night12', label: 'شیفت شب‌کار', start_time: '19:00', end_time: '07:00' },
    ],
  );
  const [stCodes, setStCodes] = useState<Array<{ code: string; label: string }>>(
    initialShiftTypes[0]?.codes?.map((c) => ({ code: c.code, label: c.label })) ?? [
      { code: '41', label: 'کد ۴۱' },
      { code: '42', label: 'کد ۴۲' },
      { code: '43', label: 'کد ۴۳' },
      { code: '44', label: 'کد ۴۴' },
    ],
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

  // Leave / Shift Swap State
  const [leaveSwaps, setLeaveSwaps] = useState<LeaveSwapItem[]>(initialLeaveSwaps);
  const [lsPersonId, setLsPersonId] = useState<number>(
    isApprover ? initialPersonnel[0]?.id || 0 : currentUser?.id || initialPersonnel[0]?.id || 0,
  );
  const [lsReplId, setLsReplId] = useState<number | ''>('');
  const [lsCandidates, setLsCandidates] = useState<ReplacementCandidate[]>([]);
  const [lsType, setLsType] = useState<'leave' | 'swap'>('leave');
  const [lsStartDate, setLsStartDate] = useState<string>(getCurrentTehranDateIso);
  const [lsEndDate, setLsEndDate] = useState<string>(getCurrentTehranDateIso);
  const [lsStartTime, setLsStartTime] = useState<string>('00:00');
  const [lsEndTime, setLsEndTime] = useState<string>('23:59');
  const [lsStatus, setLsStatus] = useState<'pending' | 'approved' | 'rejected'>(
    isApprover ? 'approved' : 'pending',
  );
  const [lsReason, setLsReason] = useState<string>('');

  // Overtime & Monthly HR Report State
  const [curJYear, curJMonth] = getCurrentJalaliYM();
  const [hrYear, setHrYear] = useState<number>(curJYear);
  const [hrMonth, setHrMonth] = useState<number>(curJMonth);
  const [hrFilterPersonId, setHrFilterPersonId] = useState<number | ''>('');
  const [hrOvertimeItems, setHrOvertimeItems] = useState<OvertimeRecord[]>([]);
  const [hrSummary, setHrSummary] = useState<MonthlyPersonnelSummary | null>(null);
  const [hrLoading, setHrLoading] = useState(false);
  const [hrExporting, setHrExporting] = useState(false);
  const [hrOtPersonId, setHrOtPersonId] = useState<number>(currentUser?.id || initialPersonnel[0]?.id || 0);
  const [hrOtDate, setHrOtDate] = useState<string>(getCurrentTehranDateIso);
  const [hrOtStartTime, setHrOtStartTime] = useState('15:00');
  const [hrOtEndTime, setHrOtEndTime] = useState('17:00');
  const [hrOtHours, setHrOtHours] = useState<number>(2);
  const [hrOtType, setHrOtType] = useState<string>('regular');
  const [hrOtDesc, setHrOtDesc] = useState<string>('');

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
    const [rRes, sRes, stRes, scRes, pRes, respRes, ouRes, lsRes, rosterRes] = await Promise.all([
      api.listRoles(),
      api.listShifts(),
      api.listShiftTypes(),
      api.listShiftCodes(),
      api.listPersonnel(),
      api.listResponsibilities(undefined, false),
      api.listOrgUnits(),
      api.listLeaveSwaps(),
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
    setLeaveSwaps(lsRes.items);
    setRoster(rosterRes);
    if (respAssetId) {
      const selRes = await api.listResponsibilities(respAssetId, true);
      setSelectedAssetResps(selRes.items);
    }
  };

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

  useEffect(() => {
    if (tab !== 'leave_swaps') return;
    const targetId = isApprover ? lsPersonId : currentUser?.id || lsPersonId;
    if (!targetId) return;
    if (!isApprover && currentUser?.id && lsPersonId !== currentUser.id) {
      setLsPersonId(currentUser.id);
    }
    void api
      .getReplacementCandidates(targetId)
      .then((res) => setLsCandidates(res.items))
      .catch(() => setLsCandidates([]));
  }, [tab, lsPersonId, isApprover, currentUser?.id]);

  const reloadOvertimeHr = async (y = hrYear, m = hrMonth, filterPid = hrFilterPersonId) => {
    setHrLoading(true);
    try {
      const [dateFrom, dateTo] = jalaliMonthBounds(y, m);
      const [otRes, sumRes] = await Promise.all([
        api.listOvertime({
          date_from: dateFrom,
          date_to: dateTo,
          personnel_id: filterPid === '' ? undefined : filterPid,
        }),
        api.getMonthlyPersonalSummary({
          year: y,
          month: m,
          personnel_id: filterPid === '' ? undefined : filterPid,
        }),
      ]);
      setHrOvertimeItems(otRes.items);
      setHrSummary(sumRes);
    } catch {
      // ignore
    } finally {
      setHrLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'overtime_hr') {
      void reloadOvertimeHr(hrYear, hrMonth, hrFilterPersonId);
    }
  }, [tab, hrYear, hrMonth, hrFilterPersonId]);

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
    setDisciplineScope('همه');
    setScopedAssetIds([]);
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
          discipline_scope: disciplineScope,
          scoped_asset_ids: scopedAssetIds,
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
      } else if (tab === 'roles') {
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
        if (!stName.trim()) {
          onNotifyError('نام سیستم شیفت را وارد کنید.');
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
    disciplineScope,
    scopedAssetIds,
    hidePartsDetail,
    personDuties,
    phone,
    enableLogin,
    password,
    isActive,
    perms,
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
        discipline_scope: p.discipline_scope || 'همه',
        scoped_asset_ids: p.scoped_asset_ids ?? [],
        hide_parts_detail: Boolean(p.hide_parts_detail),
        modules: p.permissions?.modules ?? ['assets_tree', 'work_orders', 'em_logs', 'work_reports'],
        can_edit: p.permissions?.can_edit ?? true,
        can_delete: p.permissions?.can_delete ?? false,
        is_admin: false,
      }
    );
  };

  const handleDecision = async (person: PersonnelMember, action: 'approve' | 'reject') => {
    const d = getApprovalDraft(person);
    try {
      await api.approvePersonnel(person.id, {
        action,
        role_id: d.role_id ? Number(d.role_id) : null,
        shift_id: d.shift_id ? Number(d.shift_id) : null,
        shift_code_id: d.shift_code_id ? Number(d.shift_code_id) : null,
        org_unit_id: d.org_unit_id ? Number(d.org_unit_id) : null,
        supervisor_id: d.supervisor_id ? Number(d.supervisor_id) : null,
        discipline_scope: d.discipline_scope,
        scoped_asset_ids: d.scoped_asset_ids,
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
          {
            id: 'approvals',
            label: `تایید ثبت‌نام‌ها (${pendingApprovals.length})`,
            highlight: pendingApprovals.length > 0,
          },
          { id: 'personnel', label: `پرسنل و دسترسی ورود (${personnel.length})` },
          { id: 'roles', label: `سمت‌ها و مشاغل (${availableRoles.length})` },
          { id: 'shifts', label: `شیفت‌ها و کدهای نوبت‌کاری (${shiftTypes.length})` },
          { id: 'leave_swaps', label: `مرخصی و جایگزینی شیفت (${leaveSwaps.length})` },
          { id: 'overtime_hr', label: 'اضافه‌کار و کارکرد ماهانه' },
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
          <div className="lg:col-span-6 space-y-3">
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

          <div className="lg:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40 h-fit">
            <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-slate-800">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                {editOrgId ? `ویرایش واحد: ${orgName}` : 'ایجاد واحد سازمانی جدید'}
              </h4>
              {editOrgId && (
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
        </div>
      )}

      {/* TAB 2: Pending User Registration Approvals (Rank 1-2 & Admin) */}
      {tab === 'approvals' && (
        <div className="space-y-3">
          {!canApproveUsers && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-amber-800 dark:text-amber-200">
              تایید کاربران جدید فقط برای مدیر کل سیستم یا مسئولین سلسله‌مراتب رده ۱ و ۲ مجاز است.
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

                  {canApproveUsers && (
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
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                {editPersonId ? 'ویرایش مشخصات و دسترسی فرد' : 'ثبت پرسنل جدید'}
              </h4>
              {editPersonId && (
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
                  <button
                    type="button"
                    onClick={() => setShowQuickRole((v) => !v)}
                    className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    {showQuickRole ? 'بستن' : '+ سمت جدید'}
                  </button>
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

            {/* Scoped Asset Subtree Access & Operator Parts Restriction */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  محدوده بخش‌ها/تجهیزات مجاز (خالی = کل کارخانه):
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

          <div className="lg:col-span-7 space-y-2.5">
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
                        {(!p.is_developer || currentUserIsDeveloper) && (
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
                              setDisciplineScope(p.discipline_scope || 'همه');
                              setScopedAssetIds(p.scoped_asset_ids ?? []);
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
                        {!p.is_developer && (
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
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                {editRoleId ? 'ویرایش سمت / شغل سازمانی' : 'افزودن سمت و شغل جدید'}
              </h4>
              {editRoleId && (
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

          <div className="lg:col-span-7 space-y-2">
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
            {/* Left: Shift System Builder (Register ONCE) */}
            <div className="lg:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                  تعریف یک‌باره سیستم شیفت، کدهای شیفت و جدول توالی چرخه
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
                  <button
                    key={st.id}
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
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setEditShiftTypeId(null);
                    setStName('سیستم شیفت سفارشی جدید');
                    applyPresetShiftCount(4, 8);
                  }}
                  className="px-2.5 py-1 rounded-md border border-dashed border-blue-500 text-blue-700 dark:text-blue-400 text-[11px] cursor-pointer"
                >
                  + سیستم شیفت جدید
                </button>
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

            {/* Right: Shift Forecast & On-Duty Calculator */}
            <div className="lg:col-span-6 space-y-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                  <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                    محاسبه خودکار مسئولین و پرسنل شیفت‌های آینده
                  </h4>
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

      {/* TAB 5B: Leave / Shift Swap with Scoped Candidates & Auto Replacement Resolution */}
      {tab === 'leave_swaps' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40 h-fit">
            <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
              ثبت مرخصی یا جایگزینی شیفت (اعمال خودکار در روستر و EM)
            </h4>
            <p className="text-slate-500 dark:text-slate-400">
              در بازه زمانی مرخصی یا جابه‌جایی تاییدشده، محاسبه‌گر شیفت و تگ خودکار خرابی‌های اضطراری به‌صورت خودکار فرد
              جایگزین هم‌واحد و هم‌رده را فراخوانی می‌کند.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>پرسنل متقاضی *</span>
                <select
                  value={isApprover ? lsPersonId : currentUser?.id || lsPersonId}
                  disabled={!isApprover}
                  onChange={(e) => {
                    setLsPersonId(Number(e.target.value));
                    setLsReplId('');
                  }}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-70"
                >
                  {personnel
                    .filter((p) => (isApprover ? true : p.id === (currentUser?.id || lsPersonId)))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} ({p.personnel_code})
                      </option>
                    ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span>فرد جایگزین هم‌واحد</span>
                <select
                  value={lsReplId}
                  onChange={(e) => setLsReplId(e.target.value ? Number(e.target.value) : '')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">بدون جایگزین (فقط ثبت غیبت/مرخصی)</option>
                  {lsCandidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.full_name} ({c.role_title || '—'}
                      {c.org_unit_name ? ` · ${c.org_unit_name}` : ''})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>نوع درخواست</span>
                <select
                  value={lsType}
                  onChange={(e) => setLsType(e.target.value as 'leave' | 'swap')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="leave">مرخصی با جایگزین</option>
                  <option value="swap">جابه‌جایی شیفت (Swap)</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span>وضعیت</span>
                <select
                  value={isApprover ? lsStatus : 'pending'}
                  disabled={!isApprover}
                  onChange={(e) => setLsStatus(e.target.value as 'pending' | 'approved' | 'rejected')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-70"
                >
                  {isApprover && <option value="approved">تاییدشده</option>}
                  <option value="pending">در انتظار تایید</option>
                  {isApprover && <option value="rejected">ردشده</option>}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="block space-y-1">
                <span>از تاریخ</span>
                <JalaliDatePicker value={lsStartDate} onChange={setLsStartDate} prefs={prefs} />
              </div>
              <div className="block space-y-1">
                <span>تا تاریخ</span>
                <JalaliDatePicker value={lsEndDate} onChange={setLsEndDate} prefs={prefs} />
              </div>
              <label className="block space-y-1">
                <span>از ساعت</span>
                <input
                  type="time"
                  value={lsStartTime}
                  onChange={(e) => setLsStartTime(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>تا ساعت</span>
                <input
                  type="time"
                  value={lsEndTime}
                  onChange={(e) => setLsEndTime(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span>توضیحات / علت</span>
              <input
                type="text"
                value={lsReason}
                onChange={(e) => setLsReason(e.target.value)}
                placeholder="مثلاً: مرخصی استحقاقی و جایگزینی شیفت روز"
                className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
            <button
              type="button"
              onClick={async () => {
                const targetPerson = isApprover ? lsPersonId : currentUser?.id || lsPersonId;
                if (!targetPerson) {
                  onNotifyError('پرسنل را انتخاب کنید.');
                  return;
                }
                try {
                  await api.saveLeaveSwap({
                    personnel_id: targetPerson,
                    replacement_personnel_id: lsReplId === '' ? null : lsReplId,
                    request_type: lsType,
                    start_date: lsStartDate,
                    end_date: lsEndDate,
                    start_time: lsStartTime,
                    end_time: lsEndTime,
                    status: isApprover ? lsStatus : 'pending',
                    reason: lsReason.trim(),
                  });
                  setLsReason('');
                  await refreshAll();
                  onNotifySaved('درخواست مرخصی/جایگزینی ثبت و در چرخه شیفت لحاظ شد.');
                } catch (err) {
                  onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت درخواست مرخصی/جایگزینی');
                }
              }}
              className="w-full py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
            >
              ثبت مرخصی / جایگزینی شیفت
            </button>
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2.5 px-3 text-right">متقاضی / نوع</th>
                  <th className="py-2.5 px-3 text-right">جایگزین</th>
                  <th className="py-2.5 px-3 text-right">بازه تاریخ و ساعت</th>
                  <th className="py-2.5 px-3 text-center">وضعیت / عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {leaveSwaps.map((ls) => (
                  <tr key={ls.id}>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {ls.person_name} <span className="font-mono-tabular text-slate-400">({ls.personnel_code})</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {ls.request_type === 'swap' ? 'جابه‌جایی شیفت' : 'مرخصی'} {ls.reason ? `· ${ls.reason}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      {ls.replacement_name ? (
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                          {ls.replacement_name} ({ls.replacement_code})
                        </span>
                      ) : (
                        <span className="text-slate-400">بدون جایگزین</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-[11px]">
                      {formatDate(ls.start_date, prefs)} تا {formatDate(ls.end_date, prefs)} ({ls.start_time}-{ls.end_time})
                      {typeof ls.total_hours === 'number' && ls.total_hours > 0
                        ? ` · ${formatDigits(ls.total_hours, prefs.digits)} ساعت`
                        : ''}
                    </td>
                    <td className="py-2.5 px-3 text-center space-x-2 space-x-reverse whitespace-nowrap">
                      <span
                        className={
                          ls.status === 'approved'
                            ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                            : ls.status === 'rejected'
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }
                      >
                        {ls.status === 'approved' ? 'تاییدشده' : ls.status === 'rejected' ? 'ردشده' : 'در انتظار'}
                      </span>
                      {isApprover && ls.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.updateLeaveSwapStatus(ls.id, 'approved');
                            await refreshAll();
                            onNotifySaved('درخواست مرخصی/جایگزینی تایید شد.');
                          }}
                          className="text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                        >
                          تایید
                        </button>
                      )}
                      {isApprover && ls.status !== 'rejected' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.updateLeaveSwapStatus(ls.id, 'rejected');
                            await refreshAll();
                            onNotifySaved('درخواست مرخصی/جایگزینی رد شد.');
                          }}
                          className="text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                        >
                          رد
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteLeaveSwap(ls.id);
                          await refreshAll();
                          onNotifySaved('رکورد مرخصی/جایگزینی حذف شد.');
                        }}
                        className="text-red-700 hover:underline cursor-pointer"
                      >
                        حذف
                      </button>
                    </td>
                  </tr>
                ))}
                {leaveSwaps.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500">
                      موردی ثبت نشده است.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5C: Overtime Management & Monthly HR Work/Leave/Overtime Report */}
      {tab === 'overtime_hr' && (
        <div className="space-y-4">
          {/* Top Controls & Monthly Export Bar */}
          <div className="no-print flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
            <div className="flex flex-wrap items-end gap-2">
              <label className="block space-y-1">
                <span>سال شمسی</span>
                <input
                  type="number"
                  min={1395}
                  max={1420}
                  value={hrYear}
                  onChange={(e) => setHrYear(Number(e.target.value) || curJYear)}
                  className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>ماه شمسی</span>
                <select
                  value={hrMonth}
                  onChange={(e) => setHrMonth(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {JALALI_MONTHS_FA.map((mName, idx) => (
                    <option key={mName} value={idx + 1}>
                      {mName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span>فیلتر پرسنل</span>
                <select
                  value={hrFilterPersonId}
                  onChange={(e) => setHrFilterPersonId(e.target.value ? Number(e.target.value) : '')}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">همه پرسنل سازمان</option>
                  {personnel.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.personnel_code})
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => void reloadOvertimeHr(hrYear, hrMonth, hrFilterPersonId)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {hrLoading ? 'بروزرسانی...' : 'بروزرسانی گزارش'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={hrExporting}
                onClick={async () => {
                  setHrExporting(true);
                  try {
                    await api.exportPersonalEventsReport({
                      format: 'xlsx',
                      year: hrYear,
                      month: hrMonth,
                      personnel_id: hrFilterPersonId === '' ? undefined : hrFilterPersonId,
                    });
                    onNotifySaved('فایل اکسل چندشیتی گزارش ماهانه دانلود شد.');
                  } catch (err) {
                    onNotifyError(err instanceof Error ? err.message : 'خطا در دانلود اکسل');
                  } finally {
                    setHrExporting(false);
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-medium cursor-pointer disabled:opacity-50"
              >
                خروجی اکسل چندشیتی (.xlsx)
              </button>
              <button
                type="button"
                disabled={hrExporting}
                onClick={async () => {
                  setHrExporting(true);
                  try {
                    await api.exportPersonalEventsReport({
                      format: 'csv',
                      year: hrYear,
                      month: hrMonth,
                      personnel_id: hrFilterPersonId === '' ? undefined : hrFilterPersonId,
                    });
                    onNotifySaved('فایل CSV گزارش ماهانه دانلود شد.');
                  } catch (err) {
                    onNotifyError(err instanceof Error ? err.message : 'خطا در دانلود CSV');
                  } finally {
                    setHrExporting(false);
                  }
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium cursor-pointer disabled:opacity-50"
              >
                خروجی CSV
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-medium cursor-pointer"
              >
                چاپ / خروجی PDF
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Quick Overtime Registration Form */}
            <div className="no-print lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/50 dark:bg-slate-950/40 h-fit">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                ثبت اضافه‌کار پرسنل
              </h4>
              <label className="block space-y-1">
                <span>پرسنل *</span>
                <select
                  value={hrOtPersonId}
                  onChange={(e) => setHrOtPersonId(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {personnel.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.personnel_code})
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <div className="block space-y-1">
                  <span>تاریخ کارکرد *</span>
                  <JalaliDatePicker value={hrOtDate} onChange={setHrOtDate} prefs={prefs} />
                </div>
                <label className="block space-y-1">
                  <span>ساعت اضافه‌کار</span>
                  <input
                    type="number"
                    min={0.5}
                    max={24}
                    step={0.5}
                    value={hrOtHours}
                    onChange={(e) => setHrOtHours(Math.max(0.5, Number(e.target.value) || 0.5))}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span>از ساعت</span>
                  <input
                    type="time"
                    value={hrOtStartTime}
                    onChange={(e) => setHrOtStartTime(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
                <label className="block space-y-1">
                  <span>تا ساعت</span>
                  <input
                    type="time"
                    value={hrOtEndTime}
                    onChange={(e) => setHrOtEndTime(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span>نوع اضافه‌کار</span>
                <select
                  value={hrOtType}
                  onChange={(e) => setHrOtType(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {OVERTIME_TYPES_FA.map((ot) => (
                    <option key={ot.key} value={ot.key}>
                      {ot.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span>شرح کار انجام‌شده</span>
                <input
                  type="text"
                  value={hrOtDesc}
                  onChange={(e) => setHrOtDesc(e.target.value)}
                  placeholder="توضیحات اضافه‌کار..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api.createOvertime({
                      personnel_id: hrOtPersonId,
                      work_date: hrOtDate,
                      start_time: hrOtStartTime,
                      end_time: hrOtEndTime,
                      hours: hrOtHours,
                      overtime_type: hrOtType,
                      reason: hrOtDesc.trim(),
                    });
                    setHrOtDesc('');
                    await reloadOvertimeHr(hrYear, hrMonth, hrFilterPersonId);
                    onNotifySaved('رکورد اضافه‌کار ثبت شد.');
                  } catch (err) {
                    onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت اضافه‌کار');
                  }
                }}
                className="w-full py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
              >
                ثبت اضافه‌کار
              </button>
            </div>

            {/* Overtime Approvals & Records List */}
            <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 font-semibold text-slate-800 dark:text-slate-100">
                فهرست درخواست‌ها و تاییدیه‌های اضافه‌کار ({hrOvertimeItems.length})
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 px-3 text-right">پرسنل</th>
                    <th className="py-2 px-3 text-right">تاریخ و ساعت</th>
                    <th className="py-2 px-3 text-right">مدت / نوع</th>
                    <th className="py-2 px-3 text-center">وضعیت / تایید</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {hrOvertimeItems.map((ot) => (
                    <tr key={ot.id}>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {ot.person_name || '—'} <span className="font-mono-tabular text-slate-400">({ot.personnel_code || '—'})</span>
                        </div>
                        {ot.reason && <div className="text-[11px] text-slate-500">{ot.reason}</div>}
                      </td>
                      <td className="py-2 px-3 font-mono-tabular text-[11px]">
                        {ot.work_date_jalali ? formatDigits(ot.work_date_jalali, prefs.digits) : formatDate(ot.work_date, prefs)}
                        {' · '}
                        {ot.start_time}-{ot.end_time}
                      </td>
                      <td className="py-2 px-3">
                        <span className="font-mono-tabular font-semibold">{formatDigits(ot.hours, prefs.digits)} ساعت</span>
                        <span className="text-[11px] text-slate-500 block">
                          {OVERTIME_TYPES_FA.find((x) => x.key === ot.overtime_type)?.label || ot.overtime_type}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-center whitespace-nowrap space-x-2 space-x-reverse">
                        <span
                          className={
                            ot.status === 'approved'
                              ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                              : ot.status === 'rejected'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }
                        >
                          {ot.status === 'approved' ? 'تاییدشده' : ot.status === 'rejected' ? 'ردشده' : 'در انتظار تایید'}
                        </span>
                        {isApprover && ot.status !== 'approved' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.updateOvertimeStatus(ot.id, 'approved');
                              await reloadOvertimeHr(hrYear, hrMonth, hrFilterPersonId);
                              onNotifySaved('اضافه‌کار تایید شد.');
                            }}
                            className="no-print text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                          >
                            تایید
                          </button>
                        )}
                        {isApprover && ot.status !== 'rejected' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.updateOvertimeStatus(ot.id, 'rejected');
                              await reloadOvertimeHr(hrYear, hrMonth, hrFilterPersonId);
                              onNotifySaved('اضافه‌کار رد شد.');
                            }}
                            className="no-print text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                          >
                            رد
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteOvertime(ot.id);
                            await reloadOvertimeHr(hrYear, hrMonth, hrFilterPersonId);
                            onNotifySaved('رکورد اضافه‌کار حذف شد.');
                          }}
                          className="no-print text-red-700 hover:underline cursor-pointer"
                        >
                          حذف
                        </button>
                      </td>
                    </tr>
                  ))}
                  {hrOvertimeItems.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500">
                        مورد اضافه‌کاری در این ماه ثبت نشده است.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Printable Monthly Summary Table */}
          {hrSummary && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                  گزارش خلاصه کارکرد، مرخصی و اضافه‌کار ماه {hrSummary.jalali_month_name} {formatDigits(hrSummary.jalali_year, prefs.digits)}
                </div>
                <div className="text-[11px] font-mono-tabular text-slate-500">
                  بازه: {formatDate(hrSummary.period_start_iso, prefs)} تا {formatDate(hrSummary.period_end_iso, prefs)}
                </div>
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 px-3 text-right">پرسنل / کد</th>
                    <th className="py-2 px-3 text-right">واحد / سمت</th>
                    <th className="py-2 px-3 text-center">ساعات کارکرد گزارش‌ها</th>
                    <th className="py-2 px-3 text-center">اضافه‌کار تاییدشده</th>
                    <th className="py-2 px-3 text-center">اضافه‌کار در انتظار</th>
                    <th className="py-2 px-3 text-center">ساعات مرخصی تاییدشده</th>
                    <th className="py-2 px-3 text-center">جایگزینی شیفت</th>
                    <th className="py-2 px-3 text-center">تعداد گزارش کار</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {hrSummary.rows.map((row) => (
                    <tr key={row.personnel_id}>
                      <td className="py-2 px-3 font-medium">
                        {row.full_name} <span className="font-mono-tabular text-slate-400">({row.personnel_code})</span>
                      </td>
                      <td className="py-2 px-3 text-slate-500">
                        {row.org_unit_name || '—'} · {row.role_title || '—'}
                      </td>
                      <td className="py-2 px-3 text-center font-mono-tabular">{formatDigits(row.work_hours_total, prefs.digits)}</td>
                      <td className="py-2 px-3 text-center font-mono-tabular text-emerald-700 dark:text-emerald-400 font-semibold">
                        {formatDigits(row.overtime_approved_hours, prefs.digits)}
                      </td>
                      <td className="py-2 px-3 text-center font-mono-tabular text-amber-700 dark:text-amber-400">
                        {formatDigits(row.overtime_pending_hours, prefs.digits)}
                      </td>
                      <td className="py-2 px-3 text-center font-mono-tabular">{formatDigits(row.leave_approved_hours, prefs.digits)}</td>
                      <td className="py-2 px-3 text-center font-mono-tabular">{formatDigits(row.swap_approved_count, prefs.digits)}</td>
                      <td className="py-2 px-3 text-center font-mono-tabular">{formatDigits(row.work_reports_count, prefs.digits)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 6: Hierarchical Asset Responsibilities with Cascading Inheritance */}
      {tab === 'responsibilities' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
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

          <div className="lg:col-span-7 space-y-2.5">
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
