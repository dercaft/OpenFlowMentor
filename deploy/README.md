# Generic Linux deployment templates

These files are generic examples and do not describe any existing production host. Configure the system user, application path, Nginx host name, TLS certificate and storage path for your own environment.

## Requirements

Use Python 3.9 or later, systemd and Nginx with HTTPS. The application listens on `127.0.0.1:8000` by default. Keep it bound to loopback behind a reverse proxy.

## Configure secrets

Copy `app.env.example` to a root-readable environment file outside the source checkout. Set `APP_ORIGIN` to the exact HTTPS origin used by your site. Set `DEEPSEEK_API_KEY` only on the server. Generate a private registration token for `APP_REGISTRATION_TOKEN` or leave registration unrestricted only if that is intended.

Keep the environment file readable by the service manager and not by ordinary users. Never commit the populated environment file.

## Install

Adapt paths before running these commands. Use a dedicated service account and preserve existing user data when upgrading.

```sh
sudo install -d -o root -g root -m 0755 /opt/flowmentor
sudo install -o root -g root -m 0644 server.py index.html /opt/flowmentor/
sudo install -o root -g root -m 0644 deploy/flowmentor.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now flowmentor
curl --fail http://127.0.0.1:8000/api/health
```

Configure `nginx.conf.example` for your own host and valid certificate paths. Run `nginx -t` before reloading Nginx. Verify the health endpoint and test registration, note CRUD, canvas persistence and model-backed features on your own deployment.

## Backups

User and note data are kept in SQLite under the configured data directory. Back up the database using SQLite's online backup API or another consistent backup procedure before upgrades. Do not copy an active database file without accounting for its WAL files.
