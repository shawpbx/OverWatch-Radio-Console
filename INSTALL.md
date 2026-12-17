# OverWatch Radio Console — Installation & How-To Guide

This guide walks you through installing and running **OverWatch Radio Console** on **Debian 13 (Trixie)** (x86_64 or Raspberry Pi / ARM64) using the included [`install.sh`](./install.sh) script, including optional **AllStarLink 3 (ASL3)** packages and **Caddy** automatic HTTPS.

---

## 1. Prerequisites

- **Operating System**: Debian 13 (Trixie) — recommended for full AllStarLink 3 (`asl3`) compatibility.
- **Privileges**: Root or `sudo` access.
- **Hardware**: Raspberry Pi 4/5, mini PC, or x86_64/ARM64 Linux host (optional CM108 / SHARI / AllScan UCI USB sound card for SimpleUSB ASL3 nodes).
- **Network**: Outbound HTTPS (`443`) for APT packages, RadioID/ZIP/NWS lookups, and AllStarLink registration validation.

---

## 2. Download from GitHub & Install

Source repository: **https://github.com/shawpbx/OverWatch-Radio-Console**

### Method 1 — Clone with Git (Recommended)

```bash
sudo apt update && sudo apt install -y git
git clone https://github.com/shawpbx/OverWatch-Radio-Console.git
cd OverWatch-Radio-Console
```

Then choose an installation profile:

#### Option A — Core Console + AllStarLink 3 + LAN HTTPS (Caddy)

```bash
sudo bash ./install.sh --with-asl3 --with-caddy
```

#### Option B — Core Console + AllStarLink 3 + Public Domain (Automatic Let's Encrypt HTTPS)

Ensure your domain's DNS `A`/`AAAA` record points to your server and TCP ports `80` and `443` are reachable:

```bash
sudo bash ./install.sh --with-asl3 --domain radio.example.org
```

#### Option C — Core Console Only (Localhost / Custom Reverse Proxy)

```bash
sudo bash ./install.sh
```

### Method 2 — Standalone Installer Script Download

If you prefer to download only `install.sh` (it will automatically clone `https://github.com/shawpbx/OverWatch-Radio-Console.git`):

```bash
wget https://raw.githubusercontent.com/shawpbx/OverWatch-Radio-Console/main/install.sh
chmod +x install.sh
sudo ./install.sh --with-asl3 --with-caddy
```

> **Important (HTTPS & Session Cookies):** OverWatch protects admin sessions with `HttpOnly; Secure; SameSite=None; Partitioned` cookies. Browsers allow `Secure` cookies over `http://localhost:3000`, but require **HTTPS** when accessing the console over a LAN IP or domain name. Passing `--with-caddy` (for LAN self-signed TLS) or `--domain <fqdn>` (for automatic Let's Encrypt TLS) handles HTTPS automatically and enables real-time SSE streaming (`flush_interval -1`).

---

## 3. Installer Options Reference

| Flag | Description |
| --- | --- |
| `--with-asl3` | Adds the official Debian 13 AllStarLink 3 APT repo and installs `asl3` + `asl3-update-nodelist`. |
| `--with-caddy` | Installs Caddy and configures an HTTPS reverse proxy on port `443` → `127.0.0.1:3000`. |
| `--domain <fqdn>` | Enables Caddy with automatic Let's Encrypt HTTPS for the specified hostname. |
| `--enable-sudoers` | Installs a scoped `/etc/sudoers.d/overwatch` policy allowing the `overwatch` user to control `overwatch-*` / `asterisk` units and run `asl3-update-nodelist`. |
| `--check-update` | Checks GitHub (`shawpbx/OverWatch-Radio-Console`) for newer commits without modifying any files or restarting services. |
| `--update` | Pulls the latest code directly from GitHub (`shawpbx/OverWatch-Radio-Console`), rebuilds `/opt/overwatch/app`, preserves `.env` and `data/`, and restarts `overwatch-console.service`. |
| `--install-dir <path>` | Custom installation root (default: `/opt/overwatch`). |
| `--source-dir <path>` | Source directory containing `package.json` and `server.ts` (default: directory of `install.sh`). |
| `--repo-url <url>` | Clone OverWatch directly from an `https://` Git repository URL. |
| `--branch <name>` | Git branch to clone when using `--repo-url` (default: `main`). |
| `--skip-os-check` | Bypass the Debian 13 (Trixie) OS check (for testing on other Debian-based systems). |
| `--uninstall` | Stops and removes the `overwatch-console.service` unit while preserving saved state in `/opt/overwatch/data`. |

---

## 4. What `install.sh` Sets Up

1. **System Packages & Node.js 22 LTS**: Installs required utilities (`curl`, `wget`, `iproute2`, `usbutils`, `alsa-utils`, `rsync`) and Node.js 22 LTS if Node `>= 20` is not already installed.
2. **AllStarLink 3 (`--with-asl3`)**: Executes the official Debian 13 ASL3 setup:
   ```bash
   wget https://repo.allstarlink.org/public/asl-apt-repos.deb13_all.deb
   sudo dpkg -i asl-apt-repos.deb13_all.deb
   sudo apt update
   sudo apt install asl3 asl3-update-nodelist
   ```
3. **Isolated Layout & Dedicated User**:
   - System user: `overwatch` (no interactive shell, added to `audio`, `plugdev`, `dialout`, and `asterisk` groups when present).
   - Application code: `/opt/overwatch/app`
   - Persistent state: `/opt/overwatch/data` (symlinked into `app/data` so upgrades never overwrite your config)
   - Isolated plugin instances: `/opt/overwatch/instances/<slug>/`
   - Environment file: `/opt/overwatch/.env` (`chmod 600`)
4. **Hardened Systemd Service**: Installs and enables `/etc/systemd/system/overwatch-console.service` (`ProtectSystem=strict`, `ProtectHome=true`, `PrivateTmp=true`).

---

## 5. First-Time Setup in the Web Console

1. **Open the Web Console**:
   - With `--domain`: `https://<your-domain>`
   - With `--with-caddy` on LAN: `https://<server-ip>` (accept the local Caddy certificate warning on first visit)
   - Localhost only: `http://127.0.0.1:3000`
2. **Claim Admin Credentials**:
   - On first visit, enter your operator username and strong password (minimum 8 characters) to initialize the salted `scrypt` admin account.
   - *(Optional)* To enforce a server-side password via environment variable instead, edit `/opt/overwatch/.env`, set `OVERWATCH_ADMIN_PASSWORD=...`, and run `sudo systemctl restart overwatch-console`.
3. **Configure Station Identity**:
   - Open **Station Identity** in the left sidebar.
   - Enter your **Callsign** and click **Auto-Lookup** to retrieve DMR and NXDN IDs from RadioID.net.
   - Enter your **ZIP / Postal Code** and click **Auto-Fill** to populate City, County (NWS Weather Alerts), State, Maidenhead Grid Square, and IANA Timezone.
4. **Configure AllStarLink 3 (ASL3) Nodes**:
   - Open **AllStarLink 3 (ASL3)** in the left sidebar.
   - Click **`+ Add Node`** to configure Private nodes (`1001–1999`, local only) or Public nodes (`2000+`, validated against `register.allstarlink.org`).
   - Select your **RX Channel Driver** (`USRP`, `DAHDI / pseudo`, or `SimpleUSB`).
   - For **SimpleUSB**, pick a preset profile (**CM108 (Generic)**, **SHARI Node**, or **AllScan UCI**), click **Scan USB Audio Devices** to populate `devstr`, and optionally set a `startup_macro =` DTMF sequence.
   - Review generated `rpt.conf`, `simpleusb.conf`, and `iax.conf` under the **Generated Configs** tab.

---

## 6. Firewall & Port Forwarding Reference

| Service | Port / Protocol | Direction | Purpose |
| --- | --- | --- | --- |
| Caddy HTTPS (WebUI) | `443/tcp` (`80/tcp` for Let's Encrypt) | Inbound | Encrypted Web Console & SSE live feed |
| OverWatch Core (internal) | `3000/tcp` | Localhost (`127.0.0.1`) | Express backend behind Caddy |
| AllStarLink 3 IAX2 | `4569/udp` | Inbound / Outbound | Public ASL3 node linking (port managed by Port Broker) |
| USRP Bridge (Local) | `50001/udp` | Localhost | Internal ASL3 ↔ DVSwitch audio bridge |
| `md380-emu` Pool | `2470–2499/udp` | Localhost | Port Broker pool for AMBE vocoder instances |

---

## 7. Day-2 Operations (Logs, Upgrades, Backups, Uninstall)

### Check Service Status & Live Logs

```bash
sudo systemctl status overwatch-console
sudo journalctl -u overwatch-console -f
```

### Updating OverWatch Radio Console from GitHub (Command Line)

All update methods automatically preserve your `/opt/overwatch/.env`, `/opt/overwatch/data` (admin credentials, Station Identity, Port Broker leases, and ASL3 nodes), and Caddy HTTPS configuration.

#### Option 1 — One-Command Direct Update (No Reinstall — Recommended)

Check whether a newer GitHub commit is available (read-only):

```bash
bash /opt/overwatch/app/install.sh --check-update
```

Pull the latest `main` branch straight from `https://github.com/shawpbx/OverWatch-Radio-Console.git`, rebuild the WebUI, and restart `overwatch-console.service` without reinstalling OS packages or touching `.env`, `data/`, ASL3, or Caddy:

```bash
sudo bash /opt/overwatch/app/install.sh --update
```

#### Option 2 — Update via Your Local Git Clone

If you cloned the repository into `~/OverWatch-Radio-Console`:

```bash
cd ~/OverWatch-Radio-Console
git pull origin main
sudo bash ./install.sh --update
```

If `git pull` reports `Your local changes to the following files would be overwritten by merge` (for example after running `chmod +x install.sh`), reset the clone first (this never touches `/opt/overwatch/data` or `/opt/overwatch/.env`):

```bash
cd ~/OverWatch-Radio-Console
git fetch origin main && git reset --hard origin/main
sudo bash ./install.sh --update
```

*(To also re-apply systemd, ASL3 package checks, or Caddy settings during an update, run `sudo bash ./install.sh --with-asl3 --with-caddy` instead of `--update`.)*

#### Option 3 — Update from the Web Console

1. Click **Check Updates** in the top header bar (or **Update & GPLv3** in the bottom of the left sidebar).
2. Review the latest GitHub commit summary and recent commit history on `shawpbx/OverWatch-Radio-Console`.
3. Click **Update from GitHub** to pull, build, and automatically restart `overwatch-console.service`.

#### Verify the Update

```bash
sudo systemctl status overwatch-console --no-pager
sudo journalctl -u overwatch-console -n 25 --no-pager
```

### Backup & Restore

Use **Backup & Restore** in the Web Console sidebar to download a SHA-256 verified JSON snapshot of Station Identity, Port Broker leases, Systemd policy, Scheduled Jobs, and all ASL3 node configurations before major changes.

### Uninstall

```bash
sudo ./install.sh --uninstall
```

---

## 8. Troubleshooting

- **Cannot log in over `http://<LAN-IP>:3000`**: Browsers block `Secure` session cookies over plain HTTP on non-localhost addresses. Run `sudo ./install.sh --with-caddy` and access `https://<LAN-IP>`.
- **No USB audio devices detected in SimpleUSB scanner**: Confirm your CM108/SHARI/AllScan interface is plugged in and recognized by Linux (`lsusb | grep -i -E '0d8c|c-media|sss'`), and verify the `overwatch` user belongs to the `audio` and `plugdev` groups (`id overwatch`).
- **Port conflict reported by Port Broker**: Open **Port Broker** in the sidebar and click **Scan Host Sockets** to see which local process holds a conflicting UDP/TCP port, then allocate a free port from the named pool.
