# OverWatch Radio Console

**OverWatch Radio Console** is a modular, fail-closed web operations console for amateur radio repeaters, AllStarLink 3 nodes, and cross-mode digital voice bridges (DVSwitch, DMR, NXDN, YSF, P25, D-STAR).

Licensed under the **GNU General Public License v3.0 (GPLv3)** — see [`LICENSE.md`](./LICENSE.md) and [`CREDITS.md`](./CREDITS.md).

---

## Core Architecture (Milestone 1)

1. **WebUI Shell & Live Health Status Bar**
   - Real-time top telemetry bar displaying Station Callsign, Station Local Time (IANA timezone), CPU, RAM, Disk, Thermal Sensor (`°C`), Running Services count, and Port Broker conflict state.
   - Clean plugin-driven sidebar that dynamically exposes UI panels for active plugins.

2. **Authentication & Fail-Closed Security**
   - First-run admin password setup (salted `scrypt` hash) or server-side `OVERWATCH_ADMIN_PASSWORD` environment override.
   - `HttpOnly; Secure; SameSite=None; Partitioned` session cookies and per-session CSRF token + Origin verification on all state-changing routes.
   - Fail-closed middleware automatically wraps `/api/core/*`, `/api/events`, and every mounted plugin route at `/api/plugins/<pluginId>/*`.

3. **Station Identity & Automatic Lookups**
   - Stores Callsign, Repeater Suffix, 7-digit DMR ID, NXDN ID, ZIP / Postal Code, City / Site Location, County (with NWS County Zone), State / Region, Maidenhead Grid Square, and IANA Timezone.
   - **Callsign Auto-Lookup**: Queries RadioID.net (`radioid.net/api/dmr/user/` & `radioid.net/api/nxdn/user/`) to populate DMR and NXDN IDs automatically.
   - **ZIP Auto-Fill**: Queries `api.zippopotam.us` and the National Weather Service API (`api.weather.gov`) to populate City, County, State, 6-character Maidenhead Grid Square, and IANA Timezone automatically.

4. **Central Port Broker**
   - Global UDP/TCP lease registry and named port pools (including `md380-emu` UDP `2470–2499`, `asl-iax` UDP `4569–4599`, `dvswitch-usrp` UDP `50001–50099`, and `plugin-http` TCP `8100–8199`).
   - Live host socket scanning (`ss` / `/proc/net/*`), conflict detection, and dynamic free-port allocation.

5. **Plugin Registry & Dependency Tree**
   - Strict plugin manifest (`id`, `dependencies`, `requiredBinaries`, `ports`, `systemdUnits`, `routerFactory`, `uiComponent`).
   - Enforces topological dependency checks for Install, Enable, Disable, and Remove actions.

6. **Systemd & Instance Isolation Engine**
   - Fixed-argument `systemctl` and `journalctl` execution (`execFile`, `shell: false`) enforcing `/opt/overwatch/instances/<slug>/` path confinement, `@<slug>` templated units, and configurable disabled-at-boot defaults.

7. **Shared Plugin Hooks**
   - **Unified SSE Event Bus** (`/api/events`): Live health metrics, service status, active TX/RX state, and Last Heard feed.
   - **Core Scheduler**: Cron and interval jobs for Announcements, Weather Alerts, ASL3 Nodelist updates, and diagnostics.
   - **Audio Target Registry**: Shared interface with per-target TX mutex so voice plugins (ASL3, DVSwitch, Diagnostics) expose audio targets that Announcements and Weather Alerts can key up cleanly.

8. **Backup & Restore**
   - Exports and imports SHA-256 integrity-verified JSON snapshots covering Core settings, Port Broker pools & leases, Systemd policy, Scheduler jobs, and per-plugin state (excluding admin password hashes and active session tokens).

---

## Plugin #1: AllStarLink 3 (ASL3) — Debian 13 (Trixie)

OverWatch ships with **Plugin #1: AllStarLink 3 (`allstarlink3`)**, supporting Debian 13 (Trixie) package provisioning, Port Broker IAX2 (`4569`) & USRP (`50001`) leases, isolated `@asl-<node>` instance config generation (`rpt.conf`, `iax.conf`), ASL3 Audio Target registration, `asl3-update-nodelist` scheduling, and DTMF/node link control.

### Official Debian 13 (Trixie) Installation Commands

```bash
cd /tmp
wget https://repo.allstarlink.org/public/asl-apt-repos.deb13_all.deb
sudo dpkg -i asl-apt-repos.deb13_all.deb
sudo apt update
sudo apt install asl3 asl3-update-nodelist
```

- **`asl3`**: Core AllStarLink 3 (`asterisk` / `app_rpt`) package and dependencies.
- **`asl3-update-nodelist`**: Official ASL3 Nodelist Updater utility.

---

## Automated Debian 13 (Trixie) Installation (`install.sh`)

For full step-by-step instructions, CLI flags, firewall ports, Caddy HTTPS setup, and troubleshooting, see **[`INSTALL.md`](./INSTALL.md)**.

```bash
sudo apt update && sudo apt install -y git
git clone https://github.com/shawpbx/OverWatch-Radio-Console.git
cd OverWatch-Radio-Console
chmod +x install.sh

# Core Console + AllStarLink 3 (Debian 13) + Caddy LAN HTTPS
sudo ./install.sh --with-asl3 --with-caddy

# Or with a public domain for automatic Let's Encrypt HTTPS
sudo ./install.sh --with-asl3 --domain radio.example.org

# Update an existing installation directly from GitHub
sudo /opt/overwatch/app/install.sh --update
```

---

## Running Locally & Deployment

### Environment Variables

See `.env.example`:

- `OVERWATCH_ADMIN_PASSWORD` *(optional)* — Server-side admin password override. When unset, OverWatch displays a one-time first-run setup form in the WebUI.
- `OVERWATCH_INSTANCE_ROOT` *(default: `/opt/overwatch/instances`)* — Confined root path for isolated plugin instances.

### Commands

```bash
npm install
npm run dev      # Starts Express + Vite console on port 3000
npm run build    # Compiles production frontend bundle
npm run lint     # TypeScript type-check (tsc --noEmit)
npm start        # Runs Express server
```

---

## Credits & License

- See [`CREDITS.md`](./CREDITS.md) for full ecosystem, design inspiration, public feed, and contributor acknowledgments.
- Copyright © 2026 OverWatch Radio Console Contributors. Distributed under the **GNU General Public License v3.0 (GPL-3.0-or-later)**. See [`LICENSE.md`](./LICENSE.md) for the complete license text.
