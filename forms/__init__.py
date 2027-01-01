"""
Form module package.
Importing this package registers all standardized PM forms with form_builder.py.
"""

from .assets_form import register_assets_form
from .bom_form import register_bom_form
from .work_orders_form import register_work_orders_form
from .inventory_form import register_inventory_form
from .em_form import register_em_form
from .work_reports_form import register_work_reports_form
from .personnel_form import register_personnel_form
from .personal_events_form import register_personal_events_form
from .storekeeper_form import register_storekeeper_form
from .admin_affairs_form import register_admin_affairs_form
from .archive_form import register_archive_form
from .integrations_form import register_integrations_form
from .developer_form import register_developer_form
from .guide_form import register_guide_form
from .versions_form import register_versions_form


def register_all_forms() -> None:
    register_assets_form()
    register_bom_form()
    register_work_orders_form()
    register_inventory_form()
    register_em_form()
    register_work_reports_form()
    register_personnel_form()
    register_personal_events_form()
    register_storekeeper_form()
    register_admin_affairs_form()
    register_archive_form()
    register_integrations_form()
    register_developer_form()
    register_guide_form()
    register_versions_form()


register_all_forms()
