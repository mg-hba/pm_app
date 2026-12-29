# مستندات معماری و توسعه سامانه جامع PM (نسخه 0.0.0.4.3)

## ساختار لایه‌های برنامه

- `main0.0.0.4.3.py`: نقطه ورود واحد پایتون نسخه `0.0.0.4.3` با تشخیص خودکار محیط اجرا (سرور Cloud SQL PostgreSQL، سرور خصوصی، PythonAnywhere، اندروید Pydroid 3 / Termux) و سرو رابط کاربری بیلدشده از پوشه `dist/`.
- `run_pydroid3.py` و `start_termux.sh`: لانچرهای آماده اجرای آفلاین موبایل همراه با بررسی خودکار سلامت محیط (`diagnose_env.py`).
- `config.py`: تنظیمات مرکزی شامل نسخه (`0.0.0.4.3`)، مسیرهای بیرونی دیتابیس/فایل‌ها/لاگ‌ها/بکاپ‌ها (`../database`، `../storage`، `../pm_logs`، `../pm_backups`)، سطوح قابل تعریف دارایی و ماتریس دسترسی‌ها.
- `form_builder.py`: کلاس `FormBuilder` به عنوان درگاه استاندارد تمام صفحات و فرم‌های سامانه با هدر، بدنه پویا و فوتر یکپارچه.
- `forms/`: ماژول‌های ارائه‌دهنده فرم شامل دارایی‌ها و BOM، دستور کارها، انبار قطعات، خرابی‌های EM، گزارش کار، سازمان و پرسنل، فرم پویای `رویدادهای پرسنل [نام کاربر]`، یکپارچه‌سازی، کنسول توسعه‌دهنده، راهنما و تغییرات نسخه‌ها.
- `db_manager/`: مخازن داده سازگار با PostgreSQL و SQLite (`AssetsRepository`، `InventoryRepository`، `MaintenanceRepository`، `PersonnelRepository`، `OvertimeRepository`، `ShiftEngine`، `BackupRepository`، `StorageRepository`، `IntegrationsRepository`، `jalali_util.py`، `xlsx_codec.py` و `forensic_logger.py`) به‌همراه مهاجرت پیش‌نیاز SQLite (`_preflight_sqlite_migrations`) پیش از اجرای اسکیما.
- `server/`: مسیریاب API (`router.py`) و وب‌سرور دوحالته Flask / stdlib (`app.py`) با احراز هویت `HttpOnly` و مسدودسازی ۴۰۳ برای تمام مسیرهای کد و مستندات.
- `src/` و `dist/`: رابط کاربری React + TypeScript + Tailwind CSS همراه با تقویم جلالی سراسری (`JalaliDatePicker`)، مدیریت پنجره واکنش‌گرا و بیلد آماده اجرا در `dist/`.
- `database/schema.sql`: اسکیمای مرجع جداول؛ فایل دیتابیس آفلاین در محیط واقعی خارج از پوشه کد (`../database/pm_system.db`) نگهداری می‌شود.
- `docs/`: مستندات فنی و یادداشت‌های انتشار هر نسخه (`0.0.0.1.md` تا `0.0.0.4.3.md` و نسخه انگلیسی).
