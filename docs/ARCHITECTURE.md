# مستندات معماری و توسعه سامانه جامع PM (نسخه 0.0.0.5)

## ساختار لایه‌های برنامه

- `main0.0.0.5.py`: نقطه ورود واحد پایتون نسخه `0.0.0.5` با تشخیص خودکار محیط اجرا (سرور Cloud SQL PostgreSQL، سرور خصوصی، PythonAnywhere، اندروید Pydroid 3 / Termux) و سرو رابط کاربری بیلدشده از پوشه `dist/`.
- `run_pydroid3.py` و `start_termux.sh`: لانچرهای آماده اجرای آفلاین موبایل همراه با بررسی خودکار سلامت محیط (`diagnose_env.py`).
- `config.py`: تنظیمات مرکزی شامل نسخه (`0.0.0.5`)، مسیرهای بیرونی دیتابیس/فایل‌ها/لاگ‌ها/بکاپ‌ها (`../database`، `../storage`، `../pm_logs`، `../pm_backups`)، سطوح قابل تعریف دارایی و ماتریس دسترسی‌ها (شامل `storekeeper` و `admin_affairs`).
- `form_builder.py`: کلاس `FormBuilder` به عنوان درگاه استاندارد تمام صفحات و فرم‌های سامانه با هدر، بدنه پویا و فوتر یکپارچه.
- `forms/`: ماژول‌های ارائه‌دهنده فرم شامل دارایی‌ها و BOM، دستور کارها، انبار قطعات، **فرم انباردار و کنترل اسناد (`storekeeper_form.py`)**، خرابی‌های EM، گزارش کار، **فرم امور اداری و پرونده پرسنلی (`admin_affairs_form.py`)**، سازمان و پرسنل و گروه‌های دسترسی، فرم پویای `رویدادهای پرسنل [نام کاربر]`، یکپارچه‌سازی، کنسول توسعه‌دهنده، راهنما و تغییرات نسخه‌ها.
- `db_manager/`: مخازن داده سازگار با PostgreSQL و SQLite (`scope_helper.py`، `AssetsRepository`، `InventoryRepository`، `WarehouseRepository`، `AdminAffairsRepository`، `MaintenanceRepository`، `PersonnelRepository`، `OvertimeRepository`، `ShiftEngine`، `BackupRepository`، `StorageRepository`، `IntegrationsRepository`، `jalali_util.py`، `xlsx_codec.py` و `forensic_logger.py`) بدون تزریق داده‌های پیش‌فرض هنگام راه‌اندازی و همراه با ایزوله‌سازی کامل سلسله‌مراتبی.
- `server/`: مسیریاب API (`router.py`) و وب‌سرور دوحالته Flask / stdlib (`app.py`) با احراز هویت `HttpOnly`، اعمال مجوز سطح عملیات (`view/create/edit/delete/export/import/approve`) و مسدودسازی ۴۰۳ برای تمام مسیرهای کد و مستندات.
- `src/` و `dist/`: رابط کاربری React + TypeScript + Tailwind CSS همراه با تقویم جلالی سراسری (`JalaliDatePicker` / `JalaliDateTimePicker`)، دکمه لحظه‌ای «هم‌اکنون»، حذف دکمه‌های غیرمجاز در رابط کاربری و بیلد آماده اجرا در `dist/`.
- `database/schema.sql`: اسکیمای مرجع جداول؛ فایل دیتابیس آفلاین در محیط واقعی خارج از پوشه کد (`../database/pm_system.db`) نگهداری می‌شود.
- `docs/`: مستندات فنی و یادداشت‌های انتشار هر نسخه (`0.0.0.1.md` تا `0.0.0.5.md` و نسخه انگلیسی).
