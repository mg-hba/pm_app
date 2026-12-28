# راهنمای نصب، راه‌اندازی و پشتیبان‌گیری (v0.0.0.4.1)
# Installation, Cloud SQL, Android & Backup Guide

## 1. Server / Cloud Deployment (PostgreSQL)

### Environment Variables
Set the following environment variables (see `.env.example`):
- `SQL_HOST` / `PGHOST`: PostgreSQL host or Cloud SQL Unix socket path
- `SQL_PORT` / `PGPORT`: `5432`
- `SQL_DATABASE` / `PGDATABASE`: Target PostgreSQL database name
- `SQL_USER` / `PGUSER`: PostgreSQL user
- `SQL_PASSWORD` / `PGPASSWORD`: PostgreSQL password
- `PM_PORT`: `3000` (default)

### Build & Run
```bash
npm install
npm run build
pip install -r requirements.txt
python3 diagnose_env.py
npm start
```

---

## 2. Android Pydroid 3 (Offline SQLite Mode)
1. Copy the project directory onto internal storage (e.g. `/storage/emulated/0/pm_app`).
2. Install pure-Python packages in Pydroid 3 (if needed): `openpyxl`.
3. Open and run `run_pydroid3.py`.
   - Automatically detects Android / missing PostgreSQL driver and enables `PM_FORCE_SQLITE=1`.
   - Stores the database safely outside the code folder at `../database/pm_system.db` and logs at `../pm_logs/pm_runtime.log`.
   - Open `http://127.0.0.1:3000` in your Android browser.

---

## 3. Android Termux
```bash
pkg update && pkg install python nodejs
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
# Create timestamped backup in ../backups/
python3 scripts/backup_db.py

# Restore from a backup file
python3 scripts/restore_db.py ../backups/<backup_file>
```

---

## 6. External REST API (`/api/v1/integrations/*`)
Generate a scoped API key inside **Integrations → API Keys**, then query:
```bash
curl -H "Authorization: Bearer pmk_..." http://localhost:3000/api/v1/integrations/assets
curl -H "Authorization: Bearer pmk_..." http://localhost:3000/api/v1/integrations/work-orders
curl -H "Authorization: Bearer pmk_..." http://localhost:3000/api/v1/integrations/em-logs
```
Webhooks sign outbound JSON payloads using `X-PM-Signature: sha256=<hmac>` computed with your configured webhook secret.
