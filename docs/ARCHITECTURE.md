# مستندات معماری و توسعه سامانه جامع PM (نسخه 0.0.0.5.1)

## ساختار لایه‌های برنامه

- `main0.0.0.5.1.py`: نقطه ورود واحد پایتون نسخه `0.0.0.5.1` با تشخیص خودکار محیط اجرا (سرور Cloud SQL PostgreSQL، سرور خصوصی، PythonAnywhere، اندروید Pydroid 3 / Termux) و سرو رابط کاربری بیلدشده از پوشه `dist/`.
- `run_pydroid3.py` و `start_termux.sh`: لانچرهای آماده اجرای آفلاین موبایل همراه با بررسی خودکار سلامت محیط (`diagnose_env.py`).
- `config.py`: تنظیمات مرکزی شامل نسخه (`0.0.0.5.1`)، مسیرهای بیرونی دیتابیس/فایل‌ها/لاگ‌ها/بکاپ‌ها (`../database`، `../storage`، `../pm_logs`، `../pm_backups`)، سطوح قابل تعریف دارایی و ماتریس دسترسی‌ها (شامل `storekeeper`، `admin_affairs` و `archive`).
- `form_builder.py`: چارچوب استاندارد تعریف فرم‌ها و صفحات سامانه با هدر، بدنه و فوتر یکپارچه.
- `forms/`: ماژول‌های ارائه‌دهنده فرم شامل دارایی‌ها و BOM، دستور کارها، انبار قطعات، **انباردار و کنترل اسناد (`storekeeper_form.py`)**، خرابی‌های EM، گزارش کار، **بایگانی و سوابق اسناد (`archive_form.py`)**، **امور اداری، پرونده پرسنلی و شیفت‌ها (`admin_affairs_form.py`)**، سازمان و پرسنل و گروه‌های دسترسی، `رویدادهای پرسنل [نام کاربر]`، یکپارچه‌سازی، مدیریت سیستم، راهنما و تغییرات نسخه‌ها.
- `db_manager/`: مخازن داده سازگار با PostgreSQL و SQLite (`scope_helper.py`، `AssetsRepository`، `InventoryRepository`، `WarehouseRepository`، `AdminAffairsRepository`، `MaintenanceRepository` (با شماره‌گذاری سند `EM`/`WO`، تاریخچه ویرایش و زنجیره تایید بستن)، `ArchiveRepository`، `PersonnelRepository`، `OvertimeRepository`، `ShiftEngine`، `BackupRepository`، `StorageRepository`، `IntegrationsRepository`، `jalali_util.py`، `xlsx_codec.py` و `forensic_logger.py`) بدون تزریق داده‌های پیش‌فرض هنگام راه‌اندازی و با کنترل کامل دسترسی سلسله‌مراتبی.
- `server/`: مسیریاب API (`router.py`) و وب‌سرور دوحالته Flask / stdlib (`app.py`) با احراز هویت `HttpOnly`، اعمال مجوز سطح عملیات (`view/create/edit/delete/export/import/approve`) و مسدودسازی ۴۰۳ برای تمام مسیرهای کد و مستندات.
- `src/` و `dist/`: رابط کاربری React + TypeScript + Tailwind CSS همراه با تقویم جلالی سراسری، دکمه لحظه‌ای «هم‌اکنون»، جستجوی چندشرطی هم‌زمان قطعات، دکمه‌های تایید/لغو اختصاصی هر بخش و بیلد آماده اجرا در `dist/`.
- `database/schema.sql`: اسکیمای مرجع جداول و تاریخچه ویرایش/بایگانی؛ فایل دیتابیس آفلاین در محیط واقعی خارج از پوشه کد (`../database/pm_system.db`) نگهداری می‌شود.
- `docs/`: مستندات فنی و یادداشت‌های انتشار هر نسخه (`0.0.0.1.md` تا `0.0.0.5.1.md` و نسخه انگلیسی).
