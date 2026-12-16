# Security Policy

## Supported Versions

Security fixes are maintained on the active `main` branch and the current `1.0.x` release series of **OverWatch Radio Console**.

| Version / Branch | Supported          |
| ---------------- | ------------------ |
| `main` (latest)  | :white_check_mark: |
| `1.0.x`          | :white_check_mark: |
| `< 1.0.0`        | :x:                |

## Reporting a Vulnerability

If you discover a security vulnerability in **OverWatch Radio Console**, please report it **privately** rather than opening a public GitHub issue or pull request.

- **Security Contact:** [shawpbx+OwC@gmail.com](mailto:shawpbx+OwC@gmail.com)
- **Subject Line:** `[SECURITY] OverWatch Radio Console — <short description>`

### What to Include

To help us investigate and resolve the issue quickly, please include:

1. A clear description of the vulnerability and its potential impact (e.g., authentication bypass, privilege escalation, command injection, RF/PTT safety bypass, or credential exposure).
2. Step-by-step reproduction instructions, affected API endpoints, or proof-of-concept requests.
3. The commit hash or release version tested, along with host OS details (e.g., Debian 13 Trixie, Asterisk/ASL3 version).
4. Any suggested remediation or mitigation, if known.

### Response & Disclosure Timeline

- **Acknowledgment:** Within **72 hours** of receiving your report.
- **Triage & Assessment:** Within **7 days**, we will confirm whether the issue is reproducible and share an expected remediation plan.
- **Coordinated Disclosure:** We ask that you allow reasonable time (typically up to **90 days**, or sooner once a patch is released) before publicly disclosing details so node operators have time to update via `sudo /opt/overwatch/app/install.sh --update`.

## Scope

### In Scope

- Authentication, session management (`overwatch_sid`), CSRF protection, and Role-Based Access Control (Administrator vs. Standard Operator).
- Unauthenticated public status endpoint (`/api/public/asl3-status`) and data exposure boundaries.
- Core API routes (`/api/core/*`), SSE event bus (`/api/events`), plugin API routes (`/api/plugins/*`), and WebSocket endpoints (`/ws/plugins/*`).
- Host integration code: Asterisk/ASL3 configuration writers (`/etc/asterisk/rpt.d/*.conf`, `rpt.conf`, `simpleusb.conf`, `iax.conf`, `modules.conf`), `simpleusb-tune` PTY/CLI wrappers, host power controls (`stop-all`, `reboot`, `shutdown`), and `install.sh` / `/etc/sudoers.d/overwatch` least-privilege rules.
- Backup & restore snapshot handling and GitHub self-updater logic.

### Out of Scope

- Vulnerabilities in upstream third-party projects (such as Asterisk, AllStarLink 3 / `app_rpt`, DVSwitch, Caddy, Node.js, or Debian OS packages) — please report those directly to their respective maintainers.
- Issues requiring pre-existing `root` shell access to the host system.
- Deployments exposing the unencrypted HTTP port (`3000`) directly to the public internet without a TLS reverse proxy or firewall.

## Built-In Security Model & Operator Hardening

OverWatch Radio Console is designed around fail-closed controls for live amateur radio repeaters and nodes:

- **Fail-Closed Auth & RBAC:** All control, plugin, SSE, and WebSocket endpoints require an authenticated session (`HttpOnly; Secure; SameSite=None; Partitioned` cookie) plus per-session `X-CSRF-Token` and `Origin` validation on state-changing requests. Destructive infrastructure routes (host power controls, Port Broker, Plugin Registry, Systemd & Instance management, Station Identity edits, Backup & Restore, and user management) enforce server-side Administrator role checks (`HTTP 403 Forbidden` for Standard Operators).
- **Credential Storage:** Console passwords are stored as salted `scrypt` hashes and verified using timing-safe comparisons. Never commit `.env` or `data/overwatch-state.json` to version control.
- **Least-Privilege Host Execution:** On Debian 13 hosts, `install.sh` runs `overwatch-console.service` under a dedicated unprivileged service user with narrowly scoped, fixed-argument `sudoers` rules and group-scoped `/etc/asterisk` permissions.
- **Recommended Deployment Practice:**
  - Always place OverWatch behind HTTPS (e.g., `install.sh --with-caddy`) and restrict direct external access to port `3000` with a host firewall (`ufw` / `nftables`).
  - Use a strong unique Administrator password and create separate **Standard Operator** accounts for day-to-day radio control.
  - Keep Debian 13, AllStarLink 3, and OverWatch Radio Console updated regularly.
