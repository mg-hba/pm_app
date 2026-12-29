# راهنمای نصب، راه‌اندازی و پشتیبان‌گیری (v0.0.0.4.3)
# Installation, Cloud SQL, Android & Backup Guide

## 1. Server / Cloud Deployment (PostgreSQL)

### Environment Variables
Set the following environment variables (see `.env.example`):
- `SQL_HOST` / `PG_HOST`: PostgreSQL host or Cloud SQL Unix socket path
- `SQL_PORT` / `PG_PORT`: `5432`
- `SQL_DB_NAME` / `PG_DB_NAME`: Target PostgreSQL database name
- `SQL_USER` / `PG_USER`: PostgreSQL user
- `SQL_PASSWORD` / `PG_PASSWORD`: PostgreSQL password
- `PM_PORT`: `5055` (Python engine) / `3000` (Unified Express proxy)

### Build & Run (Full Stack or Standalone Python)
```bash
# Unified Express + Vite + Python stack (port 3000):
npm install
npm run build
pip install -r requirements.txt
python3 diagnose_env.py
npm start

# Standalone Python server serving built ./dist UI directly (zero Node.js required at runtime):
python3 main0.0.0.4.3.py --host 0.0.0.0 --port 5055
```

---

## 2. Android Pydroid 3 (Offline SQLite Mode)
1. Copy the complete project directory (including `dist/` and `main0.0.0.4.3.py`) onto internal storage (e.g. `/storage/emulated/0/pm_app`).
2. Run `run_pydroid3.py` (or `main0.0.0.4.3.py`).
   - Automatically detects Android / missing PostgreSQL config and enables `PM_FORCE_SQLITE=1`.
   - Stores the database safely outside the code folder at `../database/pm_system.db`, uploads at `../storage/uploads`, and logs at `../pm_logs/pm_runtime.log`.
   - Opens `http://127.0.0.1:8080` automatically in your browser.

---

## 3. Android Termux
```bash
pkg update && pkg install python sqlite
chmod +x start_termux.sh
./start_termux.sh
```
Check environment health at any time:
```bash
python3 diagnose_env.py
```

---

## 4. External File Storage & Optional S3 Adapter
By default, attachments are written to `../storage/uploads`.
To store uploaded files in S3 / MinIO / Cloud Object Storage, set:
- `PM_STORAGE_BACKEND=s3`
- `PM_S3_ENDPOINT=https://s3.example.com`
- `PM_S3_BUCKET=pm-attachments`
- `PM_S3_REGION=us-east-1`
- `PM_S3_ACCESS_KEY=...`
- `PM_S3_SECRET_KEY=...`

---

## 5. Scheduled Backup & Restore
```bash
# Create timestamped backup in ../pm_backups/
python3 scripts/backup_pm.py

# Restore from a backup archive
python3 scripts/restore_pm.py ../pm_backups/pm_backup_v0.0.0.4.3_<timestamp>.tar.gz
```

---

## 6. External REST API (`/api/v1/integrations/*`)
Generate a scoped API key inside **Integrations -> API Keys**, then query:
```bash
curl -H "Authorization: Bearer pmk_..." http://localhost:3000/api/v1/integrations/assets
curl -H "Authorization: Bearer pmk_..." http://localhost:3000/api/v1/integrations/work-orders
curl -H "Authorization: Bearer pmk_..." http://localhost:3000/api/v1/integrations/em-logs
```
Webhooks sign outbound JSON payloads using `X-PM-Signature: sha256=<hmac>` computed with your configured webhook secret.
