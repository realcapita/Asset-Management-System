# Deploying Real Capita IMS on an Ubuntu VPS

This guide puts the system on one Ubuntu server with HTTPS, automatic start
after reboot, daily backups, updates and rollback. Commands are for
**Ubuntu 24.04 LTS**. Replace `ims.example.com` with your own address.

## 1. Server you need

| Item | Minimum | Recommended |
|---|---|---|
| CPU | 1 vCPU | 2 vCPU |
| RAM | 2 GB **plus 2 GB swap** (the build needs about 2 GB) | 4 GB |
| Disk | 20 GB SSD | 40 GB SSD (database, uploads and 30 days of backups) |
| System | Ubuntu 24.04 LTS | Ubuntu 24.04 LTS |
| Node.js | 22.12 or newer | 22 LTS or 24 LTS |
| PostgreSQL | 16 | 16 or 17 |

You also need a domain name (for example `ims.example.com`) pointing to the
server's IP address, so HTTPS can be set up.

## 2. Prepare the server

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y nginx postgresql postgresql-contrib unzip curl
# Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # must show v22.12 or newer

# Firewall: only SSH and web
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable

# Swap (only if the server has less than 4 GB RAM)
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# A separate user that runs the app
sudo adduser --system --group --home /opt/real-capita-ims rcims
sudo mkdir -p /var/lib/real-capita-ims/uploads /var/backups/real-capita-ims
sudo chown -R rcims:rcims /var/lib/real-capita-ims /var/backups/real-capita-ims
```

## 3. Database

Choose a strong database password (for example `openssl rand -base64 24`).

```bash
sudo -u postgres psql -c "CREATE ROLE rcims LOGIN CREATEDB PASSWORD 'THE-DB-PASSWORD';"
sudo -u postgres psql -c "CREATE DATABASE real_capital_ims OWNER rcims;"
```

PostgreSQL listens only on the server itself by default. Keep it that way.

## 4. Put the project on the server

Copy the handover zip (made with `npm run handover-zip`) to the server, then:

```bash
sudo mkdir -p /opt/releases
sudo unzip real-capita-ims-YYYY-MM-DD.zip -d /opt/releases/
sudo mv /opt/releases/real-capita-ims /opt/releases/2026-12-25    # use the date
sudo ln -sfn /opt/releases/2026-12-25 /opt/real-capita-ims/app
sudo chown -R rcims:rcims /opt/releases
```

`/opt/real-capita-ims/app` always points to the version that runs. This makes
updates and rollback a matter of changing that link.

## 5. Settings file (.env)

Keep the settings outside the release folder so every version uses the same:

```bash
sudo -u rcims nano /opt/real-capita-ims/.env
```

```ini
DATABASE_URL=postgresql://rcims:THE-DB-PASSWORD@localhost:5432/real_capital_ims
APP_ORIGIN=https://ims.example.com
SETUP_CODE=PUT-A-LONG-RANDOM-CODE-HERE
IMS_UPLOAD_DIR=/var/lib/real-capita-ims/uploads
BACKUP_DIR=/var/backups/real-capita-ims
PGPOOL_MAX=10
```

- `APP_ORIGIN`: the exact address people type in the browser (with
  `https://`, without a trailing `/`). Without it, saving is refused behind
  nginx, because the app only accepts changes from its own address.
- `SETUP_CODE`: make one with `openssl rand -base64 18`. Needed once, on the
  setup screen. Without it, setup stays locked.
- If the database password has special characters (`@ : / ? #`), write them
  URL-encoded (for example `@` as `%40`).

```bash
sudo chmod 600 /opt/real-capita-ims/.env
sudo ln -sfn /opt/real-capita-ims/.env /opt/real-capita-ims/app/.env
```

Never put test switches in this file (`E2E_*`, `PG_INTEGRATION_*`,
`PG_READONLY_SCRIPT_APPROVED`, `RESTORE_TO_SCRATCH_APPROVED`, `IMS_MANUAL_TEST_DB`).

## 6. Install and build

```bash
cd /opt/real-capita-ims/app
sudo -u rcims npm ci
sudo -u rcims env NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=2048 npm run build
```

## 7. Start automatically (also after reboot)

```bash
sudo nano /etc/systemd/system/real-capita-ims.service
```

```ini
[Unit]
Description=Real Capita IMS
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=rcims
WorkingDirectory=/opt/real-capita-ims/app
Environment=NODE_ENV=production
Environment=NEXT_TELEMETRY_DISABLED=1
ExecStart=/usr/bin/npm run start -- -p 3000 -H 127.0.0.1
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now real-capita-ims
systemctl status real-capita-ims          # should say "active (running)"
curl -s http://127.0.0.1:3000/api/health  # {"status":"ok"}
```

Logs: `journalctl -u real-capita-ims -f`

## 8. HTTPS with nginx

```bash
sudo nano /etc/nginx/sites-available/real-capita-ims
```

```nginx
server {
    listen 80;
    server_name ims.example.com;

    # Uploads are max 5 MB; restoring a backup from the app can be larger.
    client_max_body_size 70m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 120s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/real-capita-ims /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

# Free HTTPS certificate, renewed automatically
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d ims.example.com --redirect
```

Keep the `Host` and `X-Forwarded-Proto` lines. If saving shows
"Cross-origin request rejected", check that `APP_ORIGIN` in `.env` is exactly
the address in the browser, then `sudo systemctl restart real-capita-ims`.

## 9. First start

1. Open `https://ims.example.com`. The setup screen appears.
2. Fill in the administrator's name, username, email, password and the
   `SETUP_CODE` from `.env`. Press **Create administrator**.
3. The 9 group companies with their types and designations are ready. Setup
   is now closed for good. You can remove the `SETUP_CODE` line from `.env`.
4. Check that nothing is visible without signing in (run it from any computer
   with the project and Node.js, or on the server):

   ```bash
   cd /opt/real-capita-ims/app && npm run check:private -- https://ims.example.com
   ```

   Every line must say PASS.

## 10. Backups

`npm run backup` saves the database **and** the uploaded files, with a check
file (`manifest.json`), into `BACKUP_DIR/<date_time>_real_capital_ims/`.

Daily at 02:30, keeping 30 days:

```bash
sudo -u rcims crontab -e
```

```cron
30 2 * * * cd /opt/real-capita-ims/app && npm run backup >> /var/backups/real-capita-ims/backup.log 2>&1
0 4 * * * find /var/backups/real-capita-ims -mindepth 1 -maxdepth 1 -type d -mtime +30 -exec rm -rf {} +
```

**Keep a copy away from the server** (another computer or cloud storage),
for example every night with `rsync` or `rclone`. A backup that only lives on
the same server is lost with the server.

If `pg_dump` is not found, install the client tools of the same or a newer
PostgreSQL version (`sudo apt install postgresql-client`) or set `PG_BIN` in
`.env` to their folder.

## 11. Restore a backup

Test a restore every few months on a separate database:

```bash
cd /opt/real-capita-ims/app
npm run restore -- /var/backups/real-capita-ims/2026-12-25_02-30-00_real_capital_ims \
  --db real_capital_ims_restore_test --uploads /tmp/restore-test-uploads --yes
```

It prints "Restore done and checked" when every table, the app data and every
file match the backup.

To really go back to a backup:

```bash
sudo systemctl stop real-capita-ims
cd /opt/real-capita-ims/app
npm run restore -- /var/backups/real-capita-ims/FOLDER --db real_capital_ims --replace --yes
sudo systemctl start real-capita-ims
```

`--replace` keeps the current database under the name
`real_capital_ims_before_restore_<date>` and the current uploads folder under
`uploads-before-restore-<date>`, so nothing is lost. Remove them later when
everything is fine.

## 12. Update to a new version

```bash
# 1. Backup first
cd /opt/real-capita-ims/app && sudo -u rcims npm run backup

# 2. Unpack the new version next to the old one
sudo unzip real-capita-ims-NEW.zip -d /opt/releases/
sudo mv /opt/releases/real-capita-ims /opt/releases/NEW-DATE
sudo ln -sfn /opt/real-capita-ims/.env /opt/releases/NEW-DATE/.env
sudo chown -R rcims:rcims /opt/releases/NEW-DATE
cd /opt/releases/NEW-DATE
sudo -u rcims npm ci
sudo -u rcims env NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=2048 npm run build

# 3. Switch and restart
sudo ln -sfn /opt/releases/NEW-DATE /opt/real-capita-ims/app
sudo systemctl restart real-capita-ims
curl -s http://127.0.0.1:3000/api/health
```

Then sign in and check the main pages.

## 13. Roll back

If the new version has a problem:

```bash
sudo ln -sfn /opt/releases/OLD-DATE /opt/real-capita-ims/app
sudo systemctl restart real-capita-ims
```

If the new version had already changed data in a way the old version cannot
read, also restore the backup taken in step 12.1 (see section 11).

## 14. Security checklist

- [ ] HTTPS works and `http://` redirects to `https://`.
- [ ] `npm run check:private -- https://ims.example.com` shows only PASS.
- [ ] `.env` has permission 600 and is not inside a web folder.
- [ ] Only ports 22, 80 and 443 are open (`sudo ufw status`).
- [ ] PostgreSQL is not reachable from the internet.
- [ ] Backups run every night and a copy is kept off the server.
- [ ] Ubuntu security updates: `sudo apt install unattended-upgrades`.

What the app already does: no default or demo accounts; setup needs the
one-time code and closes after the first administrator; passwords are stored
as salted hashes; 5 wrong passwords lock an account for 10 minutes; sign-in
cookies are `HttpOnly`, `SameSite=Lax` and `Secure` in production; every API
checks the session and the role's permissions; uploads are checked by their
real content type and limited to 5 MB; search engines are told not to index
(`X-Robots-Tag`, robots meta tag, `robots.txt`).
