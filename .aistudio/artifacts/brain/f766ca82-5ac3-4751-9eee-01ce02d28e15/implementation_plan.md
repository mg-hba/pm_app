# PM (CMMS) System v0.0.0.5 Implementation Plan

Upgrade the industrial CMMS platform to **v0.0.0.5** with zero-default database seeding, global Jalali date-time controls (`هم‌اکنون`), strict subordinate/unit RBAC isolation, Group Access Templates, dedicated **Warehouse Manager (`فرم انباردار`)** and **Administrative Affairs (`فرم امور اداری`)** modules, and configurable multi-stage warehouse part and purchase requisition workflows.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Phase 1 Clarifications Confirmed by User:**
> - **Zero Default Data Injection & Empty Initialization**: All automatic sample and default shift seeding is removed from runtime startup so user-entered records are never polluted or overwritten; existing production and local databases retain all previously stored data cleanly without loss, while managers define shifts and shift codes completely from scratch.
> - **Administrative Affairs (`فرم امور اداری`) Scope**: Combines hierarchical leave/swap and overtime approval queues, full employee administrative dossiers (`پرونده پرسنلی`), and organization-wide administrative rules/settings.
> - **Warehouse Manager (`فرم انباردار`) & Stock Ledger**: Provides complete warehouse control (part creation/editing, replenishment, issue/deduction, stock re-check/audit), records every inventory movement under a traceable **document number (`شماره سند`)**, processes approved maintenance part requisitions, and manages the multi-stage purchase requisition cycle.
> - **Subordinate & Org-Unit Visibility Scope**: Users with delegated personnel, access, or equipment permissions see and manage strictly their subordinate personnel, authorized subordinate org units, and scoped asset branches according to the explicit permissions granted by managers, with upper managers, peer branches, and unrelated machinery completely hidden.

---

## 1. Overview & Core Concept

- **What It Does**: Evolves the dual-backend (PostgreSQL primary + offline SQLite fallback) Preventive Maintenance platform into a strictly permission-scoped, workflow-driven enterprise CMMS (`v0.0.0.5`) tailored for factory operations, maintenance, warehousing, and personnel administration.
- **Target Audience / Persona**:
  - **Technicians & Operators**: Log breakdowns using Jalali timestamps with one-click `هم‌اکنون`, open linked Work Orders from breakdown tickets, view equipment parts, and submit part or purchase requisitions.
  - **Supervisors & Plant Managers**: Define group and per-user access profiles, build shift schedules from scratch, configure multi-stage approval chains per user, and review scoped personnel, part, and purchase requests.
  - **Storekeepers (`انباردار`)**: Control warehouse stock with numbered ledger documents, perform stock re-checks/audits, dispatch approved work-order parts, and verify incoming purchases.
  - **Administrative Officers (`امور اداری`)**: Approve leave/overtime escalations, maintain personnel HR dossiers, and configure attendance/administrative parameters.
- **Key Value**: Eliminates calendar mismatches, unintended data seeding, cross-department data leakage, and untracked spare-parts consumption by linking maintenance tickets directly to auditable approval chains and warehouse documents.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Global Jalali Date-Time & `"هم‌اکنون"` Controls**: Every date and date-time field across Emergency Breakdowns, Stop Resolution, Work Reports, Work Orders, Leave/Overtime, Warehouse Documents, and Administrative Dossiers uses a unified Jalali date-time selector (switching to Gregorian only when English language is explicitly chosen), paired with a single-click **`هم‌اکنون`** button that populates current Tehran date, exact time, and live contextual metadata.
  2. **Clean Form Separation (`رویدادهای پرسنلی` vs `سازمان‌ها و پرسنل`)**: Leave requests, shift swaps, overtime logging, and monthly attendance/performance reports reside exclusively inside **`رویدادهای پرسنل`**, leaving **`سازمان‌ها و پرسنل`** focused on Org Units, Hierarchy Roles, Personnel Roster, Individual & Group Access Templates (**`ایجاد دسترسی‌های گروهی`**), Approval Chain configuration, and from-scratch Shift & Shift-Code builders.
  3. **Maintenance Breakdown → Work Order → Part Request → Warehouse Dispatch**: Clicking any emergency breakdown ticket opens its linked Work Order view showing the target machine, its BOM/spare parts list, and an inline **`درخواست قطعه از انبار`** action. Submitting the request triggers the user's configured hierarchical approval chain; final approval places the request in the Storekeeper's dispatch queue to issue stock under an official exit document.
  4. **Warehouse & Purchase Workflows (`فرم انباردار`)**: Dedicated menu workspace offering tabs for Approved Part Dispatches, Purchase Requisitions (`درخواست خرید به انبار` with requester → supervisor → upper manager → storekeeper receipt verification), Full Inventory & Stock Replenishment/Deduction with Document Numbers (`شماره سند`), Physical Stock Re-Check / Audit (`انبارگردانی و بررسی مجدد`), Ledger History, and Warehouse Settings.
  5. **Administrative Affairs (`فرم امور اداری`)**: Dedicated menu workspace offering tabs for HR Leave & Overtime Approval Queue, Personnel Dossiers (`پرونده پرسنلی` with contract details, Jalali employment milestones, notes, and disk-stored attachments), and Administrative Settings.
- **Visual Identity & SaaS Dashboard Discipline**:
  - Preserves the high-density industrial SaaS light/dark dual theme (`60%` clean neutral canvas, `30%` flat `1px`-bordered structural panels with single-level elevation, `10%` crisp blue/amber/emerald/crimson semantic accents paired with explicit Persian labels).
  - Enforces strict `tabular-nums` alignment across document numbers, stock counts, Jalali timestamps, and shift rotation grids.
  - Applies strict **UI Action Visibility ("Invisible App")**: Create, import, adjust-stock, delete, approve, and status-transition buttons render only when the user holds the matching granular module permission and target row/subordinate authority.
- **Interactive Feedback & States**:
  - Every new and updated workspace tab includes populated, empty-state (with primary "build from scratch" actions), loading skeleton, and validation/error states, plus instant response feedback banners in the standard `Save / Cancel` window chrome.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Strict Zero-Default Database Seeding**
  - *Chosen Approach*: Remove automatic sample factory/assets/parts/EM logs and preset shift/rotation seeding from database initialization; retain only schema creation, idempotent migrations, and version changelog sync.
  - *Why*: Ensures upgraded production databases never receive unwanted demo rows and gives managers a clean slate to define their own shifts, codes, and organizational trees.
  - *Trade-Off*: On a brand-new empty database with zero accounts, the login gate continues to support registering the first Administrator/Developer account directly; all shift and organizational views include clear empty states guiding creation from scratch.
- **Decision 2: Immutable Warehouse Document Ledger Alongside Stock Adjustments**
  - *Chosen Approach*: Every warehouse change (replenishment, manual issue, approved work-order dispatch, purchase receipt, or stock audit variance) writes a numbered ledger document and updates part quantities atomically within a single database transaction.
  - *Why*: Provides full auditability (`شماره سند`) and supports Warehouse Re-Check / Audit workflows without altering existing inventory search performance.
- **Decision 3: Configurable Per-User / Per-Group Approval Chains**
  - *Chosen Approach*: Store an ordered approval chain structure (e.g., Direct Supervisor → Unit Manager → Senior Director, or explicit approver roles/IDs) per user and per access group, defaulting dynamically from the org/supervisor tree if left automatic.
  - *Why*: Gives managers fine-grained control over sensitive part requisitions and purchase approvals for every technician or department without hardcoding company-specific titles.
- **Decision 4: Unified Client + Server Subordinate & Asset Isolation**
  - *Chosen Approach*: Enforce subordinate personnel, allowed org-unit subtree, and scoped asset subtree filters inside backend repositories and mutation checks, mirrored in UI form selectors and action buttons.
  - *Why*: Prevents horizontal or upward privilege escalation (`CWE-639` / `CWE-862`) and guarantees users never view or edit personnel or machinery outside their authorized span.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Workflow Diagram

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  React Workspace SPA (v0.0.0.5)                                              │
│  ┌───────────────────────┬──────────────────────────┬──────────────────────┐ │
│  │ Operations & Maint.   │ Warehouse & HR Modules   │ Admin & RBAC Setup   │ │
│  │ • EM Logs & Work Rpts │ • فرم انباردار           │ • سازمان‌ها و پرسنل   │ │
│  │   (Jalali + هم‌اکنون) │   - Stock + Docs (سند)   │   - ایجـاد دسترسـی‌هـای │ │
│  │ • Work Orders & BOM   │   - Stock Audit          │     گـروهـی           │ │
│  │   - Link from EM      │   - Part Dispatches      │   - Approval Chains  │ │
│  │   - Request Part CTA  │   - Purchase Requests    │   - Scratch Shifts   │ │
│  │ • رویدادهای پرسنلی    │ • فرم امور اداری         │ • Docs & Versions    │ │
│  │   (Leave/Overtime/HR) │   - Approvals & Dossiers │   (0.0.0.5)          │ │
│  └───────────┬───────────┴────────────┬─────────────┴──────────┬───────────┘ │
└──────────────┼────────────────────────┼────────────────────────┼─────────────┘
               │ Strict RBAC & Scope    │ Authenticated API      │
               ▼                        ▼                        ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  Python Form Builder & REST Router (Pure Stdlib / WSGI)                      │
│  • Module + Action RBAC (`view/create/edit/delete/export/import/approve`)    │
│  • Subordinate Person + Org-Unit + Asset Subtree Enforcement                 │
│  • Multi-Stage Approval Routing & Targeted Notifications                     │
└──────────────┬────────────────────────────────────────┬──────────────────────┘
               │                                        │
               ▼                                        ▼
┌──────────────────────────────────┐     ┌─────────────────────────────────────┐
│  PostgreSQL Primary / SQLite     │     │  External Disk / S3 File Storage    │
│  • Core CMMS + Shifts + RBAC     │     │  • HR Dossier Attachments           │
│  • Permission Groups & Chains    │     │  • Warehouse / Audit Docs & Photos  │
│  • Warehouse Docs & Audits       │     │  • Forensic Logs & Backups          │
│  • Part & Purchase Requisitions  │     │                                     │
└──────────────────────────────────┘     └─────────────────────────────────────┘
```

### Multi-Stage Requisition & Warehouse Approval Flow

```
  [EM Breakdown Ticket] ──click──▶ [Work Order View + Machine Spare Parts]
                                            │
                          select part + qty │ ("درخواست قطعه از انبار")
                                            ▼
                              [Part Requisition Created]
                                            │
          ┌─────────────────────────────────┴────────────────────────────────┐
          ▼ (Stage 1..N per user's approval chain)                           ▼
  [Supervisor ─▶ Manager ─▶ Senior Manager]                    [Purchase Requisition]
   (Notifications + Approve/Reject per stage)                  (User ─▶ Sup ─▶ Upper Mgr)
          │ Approved                                                         │ Approved
          ▼                                                                  ▼
  [Storekeeper Dispatch Queue]                               [Storekeeper Receipt Verify]
          │ Confirm Delivery                                                 │ Confirm Receipt
          ▼                                                                  ▼
  [WH-OUT Document + Deduct Stock + Link to WO]              [WH-IN Document + Add Stock]
```

### Data Model & Schema Additions (Both SQLite & PostgreSQL + Pre-Flight Safe)

- **Permission Groups (`permission_groups`)**: Stores reusable named group access profiles (group name, target role/rank metadata, per-module `view/create/edit/delete/export/import/approve` matrix, default org/asset scope behavior, and default approval chain template) plus `personnel.permission_group_id` and `personnel.approval_chain_json`.
- **Warehouse Ledger & Stock Audits (`warehouse_documents`, `warehouse_document_items`, `warehouse_audits`, `warehouse_audit_items`)**: Stores auto-numbered receipts, issues, transfers, adjustments, and physical re-check audits with system quantity vs. counted quantity, discrepancy delta, actor ID, timestamp, and related work-order/requisition references.
- **Part Requisitions (`part_requisitions`)**: Tracks technician requests from breakdown/work order through ordered JSON/relational approval stages (`pending_stage_1..N`, `ready_for_storekeeper`, `delivered`, `rejected`), selected spare part, requested vs. delivered quantity, and warehouse document link.
- **Purchase Requisitions (`purchase_requests`)**: Tracks user purchase requests through configurable multi-stage management approvals (`pending_supervisor`, `pending_upper_manager`, `ready_for_storekeeper`, `received`, `rejected`), unit price/vendor notes, and storekeeper receipt confirmation linked to a `WH-IN` ledger document.
- **Administrative Dossiers & Module Settings (`personnel_dossiers`, `system_settings`)**: Stores employee contract type, employment Jalali date, national/insurance IDs, HR notes, disk attachment links, plus structured JSON settings for **Warehouse (`storekeeper_settings`)** and **Administrative Affairs (`admin_affairs_settings`)**.

### Interactive Component & State Mapping

- **Unified Jalali Date-Time Picker (`JalaliDatePicker` & `JalaliDateTimePicker`)**: Exposes `showNowButton` (`هم‌اکنون`) wired to current Asia/Tehran date/time utilities; replaces all remaining browser `datetime-local` inputs across Emergency Breakdowns, Stop Resolution, Work Reports, and new Warehouse/Admin forms.
- **Permission-Aware Interactive Guards**: Every view checks `canUserDo(currentUser, moduleKey, action)` plus row-level ownership/subordinate checks (`canActOnPerson`, `canEditAsset`) so restricted users never see unauthorized action buttons or non-subordinate records.
- **Zero-Regression Version Upgrade (`0.0.0.5`)**: Unifies entry launcher, runtime config, frontend metadata, build assets, installation/architecture guides, and bilingual (`FA` / `EN`) changelog entries under **`0.0.0.5`**, removing obsolete launcher artifacts and ensuring pre-flight schema migration works identically across upgraded SQLite and live PostgreSQL databases.
