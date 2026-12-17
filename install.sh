#!/usr/bin/env bash
# ==============================================================================
# OverWatch Radio Console — Debian 13 (Trixie) Automated Installer
# License: GNU General Public License v3.0 (GPL-3.0-or-later)
#
# Installs and configures:
#   1. System dependencies & Node.js 22 LTS (NodeSource or Debian repo)
#   2. OverWatch Radio Console into /opt/overwatch with /opt/overwatch/instances
#   3. Dedicated least-privilege system user (`overwatch`) & hardened systemd unit
#   4. (Optional: --with-asl3) Official AllStarLink 3 Debian 13 packages
#      (asl3 + asl3-update-nodelist)
#   5. (Optional: --with-caddy) Caddy Web Server HTTPS reverse proxy (port 443 -> 3000)
#
# Usage:
#   sudo bash install.sh [OPTIONS]
#
# Options:
#   --install-dir <path>   Application root (default: /opt/overwatch)
#   --source-dir <path>    Local OverWatch source directory (default: directory of install.sh)
#   --repo-url <url>       Git repository URL (default: https://github.com/shawpbx/OverWatch-Radio-Console.git)
#   --branch <name>        Git branch when using --repo-url (default: main)
#   --with-asl3            Install AllStarLink 3 (asl3 + asl3-update-nodelist) for Debian 13
#   --with-caddy           Install and configure Caddy HTTPS reverse proxy
#   --domain <host>        Public FQDN or LAN hostname for Caddy (default: LAN self-signed TLS)
#   --enable-sudoers       Install scoped /etc/sudoers.d/overwatch for systemd/ASL3 control
#   --check-update         Check GitHub (main) for newer commits without making changes
#   --update               Pull latest code from GitHub, rebuild, and restart overwatch-console
#   --skip-os-check        Bypass Debian 13 (Trixie) OS check
#   --uninstall            Stop and remove OverWatch systemd service (preserves data backups)
#   -h, --help             Show this help message
# ==============================================================================

set -euo pipefail
umask 027

# Defaults
DEFAULT_REPO_URL="https://github.com/shawpbx/OverWatch-Radio-Console.git"
INSTALL_DIR="/opt/overwatch"
INSTANCE_ROOT="/opt/overwatch/instances"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="${SCRIPT_DIR}"
REPO_URL=""
GIT_BRANCH="main"
SERVICE_USER="overwatch"
SERVICE_NAME="overwatch-console"
APP_PORT="3000"
WITH_ASL3=0
WITH_CADDY=0
CADDY_DOMAIN=""
ENABLE_SUDOERS=0
CHECK_UPDATE_ONLY=0
UPDATE_ONLY=0
POST_UPDATE_ONLY=0
SKIP_OS_CHECK=0
UNINSTALL=0

TMP_DIR=""
cleanup() {
  if [[ -n "${TMP_DIR}" && -d "${TMP_DIR}" ]]; then
    rm -rf "${TMP_DIR}"
  fi
}
trap cleanup EXIT

# Colors (disabled when non-TTY)
if [[ -t 1 ]]; then
  C_BLUE='\033[1;34m'
  C_GREEN='\033[1;32m'
  C_YELLOW='\033[1;33m'
  C_RED='\033[1;31m'
  C_RESET='\033[0m'
else
  C_BLUE='' C_GREEN='' C_YELLOW='' C_RED='' C_RESET=''
fi

log_info()  { printf "%b[INFO]%b  %s\n" "${C_BLUE}" "${C_RESET}" "$*"; }
log_ok()    { printf "%b[OK]%b    %s\n" "${C_GREEN}" "${C_RESET}" "$*"; }
log_warn()  { printf "%b[WARN]%b  %s\n" "${C_YELLOW}" "${C_RESET}" "$*"; }
log_err()   { printf "%b[ERROR]%b %s\n" "${C_RED}" "${C_RESET}" "$*" >&2; }

usage() {
  sed -n '2,31p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --install-dir)
        [[ $# -ge 2 ]] || { log_err "--install-dir requires a path"; exit 1; }
        INSTALL_DIR="$2"
        INSTANCE_ROOT="${INSTALL_DIR}/instances"
        shift 2
        ;;
      --source-dir)
        [[ $# -ge 2 ]] || { log_err "--source-dir requires a path"; exit 1; }
        SOURCE_DIR="$2"
        shift 2
        ;;
      --repo-url)
        [[ $# -ge 2 ]] || { log_err "--repo-url requires a URL"; exit 1; }
        REPO_URL="$2"
        shift 2
        ;;
      --branch)
        [[ $# -ge 2 ]] || { log_err "--branch requires a branch name"; exit 1; }
        GIT_BRANCH="$2"
        shift 2
        ;;
      --with-asl3)
        WITH_ASL3=1
        shift
        ;;
      --with-caddy)
        WITH_CADDY=1
        shift
        ;;
      --domain)
        [[ $# -ge 2 ]] || { log_err "--domain requires a hostname"; exit 1; }
        CADDY_DOMAIN="$2"
        WITH_CADDY=1
        shift 2
        ;;
      --enable-sudoers)
        ENABLE_SUDOERS=1
        shift
        ;;
      --check-update)
        CHECK_UPDATE_ONLY=1
        shift
        ;;
      --update)
        UPDATE_ONLY=1
        REPO_URL="${DEFAULT_REPO_URL}"
        shift
        ;;
      --post-update)
        POST_UPDATE_ONLY=1
        shift
        ;;
      --skip-os-check)
        SKIP_OS_CHECK=1
        shift
        ;;
      --uninstall)
        UNINSTALL=1
        shift
        ;;
      -h|--help)
        usage
        ;;
      *)
        log_err "Unknown option: $1 (use --help for usage)"
        exit 1
        ;;
    esac
  done
}

validate_inputs() {
  if [[ "${CHECK_UPDATE_ONLY}" -eq 0 && ${EUID} -ne 0 ]]; then
    log_err "This installer must be run as root (e.g., sudo bash install.sh)."
    exit 1
  fi

  # Validate install directory path (absolute, no traversal, safe characters)
  if [[ ! "${INSTALL_DIR}" =~ ^/[A-Za-z0-9._/-]+$ ]] || [[ "${INSTALL_DIR}" == *".."* ]] || [[ "${INSTALL_DIR}" == "/" ]]; then
    log_err "Invalid --install-dir path: ${INSTALL_DIR}"
    exit 1
  fi

  if [[ -n "${CADDY_DOMAIN}" && ! "${CADDY_DOMAIN}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,251}[A-Za-z0-9]$ ]]; then
    log_err "Invalid --domain value: ${CADDY_DOMAIN}"
    exit 1
  fi

  if [[ -n "${REPO_URL}" && ! "${REPO_URL}" =~ ^https://[A-Za-z0-9._/@:-]+$ ]]; then
    log_err "Invalid --repo-url (must be an https:// Git URL): ${REPO_URL}"
    exit 1
  fi

  if [[ ! "${GIT_BRANCH}" =~ ^[A-Za-z0-9._/-]{1,80}$ ]] || [[ "${GIT_BRANCH}" == *".."* ]]; then
    log_err "Invalid --branch name: ${GIT_BRANCH}"
    exit 1
  fi
}

check_os() {
  if [[ ! -r /etc/os-release ]]; then
    log_err "Cannot read /etc/os-release."
    exit 1
  fi
  # shellcheck disable=SC1091
  source /etc/os-release

  log_info "Detected OS: ${PRETTY_NAME:-Unknown} (ID=${ID:-unknown}, VERSION_CODENAME=${VERSION_CODENAME:-unknown})"

  if [[ "${SKIP_OS_CHECK}" -eq 0 ]]; then
    if [[ "${ID:-}" != "debian" || "${VERSION_CODENAME:-}" != "trixie" ]]; then
      log_warn "OverWatch Radio Console + ASL3 targets Debian 13 (Trixie)."
      if [[ "${WITH_ASL3}" -eq 1 ]]; then
        log_err "Refusing to install Debian 13 ASL3 packages on ${PRETTY_NAME:-non-Trixie OS}. Pass --skip-os-check to override."
        exit 1
      fi
      log_warn "Continuing core installation on ${PRETTY_NAME:-this OS}; pass --skip-os-check to silence this notice."
    fi
  fi
}

uninstall_overwatch() {
  log_info "Stopping and disabling ${SERVICE_NAME}.service..."
  systemctl disable --now "${SERVICE_NAME}.service" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE_NAME}.service"
  rm -f "/etc/sudoers.d/overwatch"
  rm -f "/etc/sudoers.d/overwatch-asterisk"
  rm -f "/etc/polkit-1/rules.d/49-overwatch-asterisk.rules"
  systemctl daemon-reload

  log_ok "Service ${SERVICE_NAME} removed."
  log_warn "Application files and saved state in ${INSTALL_DIR} were preserved."
  log_info "To remove all files permanently, run: sudo rm -rf ${INSTALL_DIR}"
  exit 0
}

check_github_updates() {
  local app_dir="${INSTALL_DIR}/app"
  local local_sha=""
  if [[ -d "${app_dir}/.git" ]] && command -v git >/dev/null 2>&1; then
    local_sha="$(git -C "${app_dir}" rev-parse HEAD 2>/dev/null || true)"
  elif [[ -f "${app_dir}/.overwatch-commit" ]]; then
    local_sha="$(tr -d '[:space:]' < "${app_dir}/.overwatch-commit" 2>/dev/null || true)"
  elif [[ -d "${SCRIPT_DIR}/.git" ]] && command -v git >/dev/null 2>&1; then
    local_sha="$(git -C "${SCRIPT_DIR}" rev-parse HEAD 2>/dev/null || true)"
  fi

  local api_url="https://api.github.com/repos/shawpbx/OverWatch-Radio-Console/commits/${GIT_BRANCH}"
  log_info "Checking GitHub (${GIT_BRANCH}) for OverWatch Radio Console updates..."

  local remote_info
  if command -v curl >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
    remote_info="$(curl -fsSL -H 'Accept: application/vnd.github+json' -H 'User-Agent: OverWatchRadioConsole/1.0' "${api_url}" \
      | python3 -c 'import json,sys; d=json.load(sys.stdin); sha=d.get("sha",""); msg=(d.get("commit",{}).get("message","") or "").splitlines()[0]; dt=d.get("commit",{}).get("author",{}).get("date",""); print(sha); print(dt); print(msg)' 2>/dev/null || true)"
  fi

  local remote_sha=""
  local remote_date=""
  local remote_msg=""
  if [[ -n "${remote_info}" ]]; then
    remote_sha="$(printf "%s\n" "${remote_info}" | sed -n '1p')"
    remote_date="$(printf "%s\n" "${remote_info}" | sed -n '2p')"
    remote_msg="$(printf "%s\n" "${remote_info}" | sed -n '3p')"
  elif command -v git >/dev/null 2>&1; then
    remote_sha="$(git ls-remote "${DEFAULT_REPO_URL}" "refs/heads/${GIT_BRANCH}" 2>/dev/null | awk '{print $1}' | head -n1)"
  fi

  if [[ -z "${remote_sha}" ]]; then
    log_err "Unable to reach GitHub to check for updates."
    exit 1
  fi

  echo "  Installed commit : ${local_sha:-untracked}"
  echo "  GitHub (${GIT_BRANCH})     : ${remote_sha:0:7} (${remote_date:-latest})"
  if [[ -n "${remote_msg}" ]]; then
    echo "  Latest commit    : ${remote_msg}"
  fi

  if [[ -n "${local_sha}" && "${remote_sha}" == "${local_sha}"* ]]; then
    log_ok "OverWatch Radio Console is up to date."
    exit 0
  fi

  log_warn "An update is available on GitHub!"
  log_info "Update in-place without reinstalling:"
  echo "  sudo bash ${app_dir}/install.sh --update"
  exit 0
}

install_base_packages() {
  log_info "Installing base system packages..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    wget \
    gnupg \
    git \
    rsync \
    iproute2 \
    usbutils \
    alsa-utils \
    build-essential \
    python3
  log_ok "Base system packages ready."
}

install_nodejs() {
  local need_node=1
  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
    if [[ "${major}" -ge 20 ]]; then
      log_ok "Found Node.js $(node -v) (meets >= v20 requirement)."
      need_node=0
    else
      log_warn "Found older Node.js $(node -v); upgrading to Node.js 22 LTS..."
    fi
  fi

  if [[ "${need_node}" -eq 1 ]]; then
    log_info "Installing Node.js 22 LTS via NodeSource APT repository..."
    install -d -m 0755 /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
      | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    chmod 0644 /etc/apt/keyrings/nodesource.gpg
    cat >/etc/apt/sources.list.d/nodesource.list <<'EOF'
deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main
EOF
    chmod 0644 /etc/apt/sources.list.d/nodesource.list
    apt-get update -y
    apt-get install -y nodejs
    log_ok "Installed Node.js $(node -v) and npm $(npm -v)."
  fi
}

install_asl3() {
  log_info "Installing AllStarLink 3 (ASL3) for Debian 13 (Trixie)..."
  TMP_DIR="$(mktemp -d)"
  local deb_file="${TMP_DIR}/asl-apt-repos.deb13_all.deb"

  wget -q --show-progress -O "${deb_file}" \
    "https://repo.allstarlink.org/public/asl-apt-repos.deb13_all.deb"
  dpkg -i "${deb_file}"
  apt-get update -y
  DEBIAN_FRONTEND=noninteractive apt-get install -y asl3 asl3-update-nodelist

  log_ok "Installed asl3 and asl3-update-nodelist."
}

create_service_user() {
  if ! id -u "${SERVICE_USER}" >/dev/null 2>&1; then
    log_info "Creating dedicated system user '${SERVICE_USER}'..."
    useradd --system \
      --home-dir "${INSTALL_DIR}" \
      --no-create-home \
      --shell /usr/sbin/nologin \
      "${SERVICE_USER}"
  else
    log_ok "System user '${SERVICE_USER}' already exists."
  fi

  # Add to audio/plugdev/dialout groups if present (for USB CM108 / serial radio interfaces)
  for grp in audio plugdev dialout asterisk; do
    if getent group "${grp}" >/dev/null 2>&1; then
      usermod -aG "${grp}" "${SERVICE_USER}" || true
    fi
  done
}

deploy_application_files() {
  log_info "Preparing ${INSTALL_DIR} and ${INSTANCE_ROOT}..."
  install -d -m 0750 -o "${SERVICE_USER}" -g "${SERVICE_USER}" "${INSTALL_DIR}"
  install -d -m 0750 -o "${SERVICE_USER}" -g "${SERVICE_USER}" "${INSTANCE_ROOT}"
  install -d -m 0750 -o "${SERVICE_USER}" -g "${SERVICE_USER}" "${INSTALL_DIR}/data"

  local app_dir="${INSTALL_DIR}/app"
  install -d -m 0755 "${app_dir}"

  if [[ -z "${REPO_URL}" && ( ! -f "${SOURCE_DIR}/package.json" || ! -f "${SOURCE_DIR}/server.ts" ) ]]; then
    log_info "Local source files not found in ${SOURCE_DIR}; defaulting to ${DEFAULT_REPO_URL}"
    REPO_URL="${DEFAULT_REPO_URL}"
  fi

  if [[ -n "${REPO_URL}" ]]; then
    log_info "Cloning OverWatch Radio Console from ${REPO_URL} (branch: ${GIT_BRANCH})..."
    TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
    git clone --depth 1 --branch "${GIT_BRANCH}" "${REPO_URL}" "${TMP_DIR}/repo"
    SOURCE_DIR="${TMP_DIR}/repo"
  fi

  if [[ ! -f "${SOURCE_DIR}/package.json" || ! -f "${SOURCE_DIR}/server.ts" ]]; then
    log_err "Could not find package.json and server.ts in ${SOURCE_DIR}."
    log_err "Run install.sh from the OverWatch Radio Console repository directory, or pass --source-dir / --repo-url."
    exit 1
  fi

  if [[ "$(realpath "${SOURCE_DIR}")" != "$(realpath "${app_dir}")" ]]; then
    log_info "Syncing application source from ${SOURCE_DIR} to ${app_dir}..."
    rsync -a --delete \
      --exclude 'node_modules' \
      --exclude 'dist' \
      --exclude 'data' \
      --exclude '.env' \
      --exclude '.git' \
      --exclude '.overwatch-commit' \
      "${SOURCE_DIR}/" "${app_dir}/"
  fi

  if [[ -f "${app_dir}/install.sh" ]]; then
    chmod 0755 "${app_dir}/install.sh"
  fi

  # Record deployed Git commit SHA so the Web Console Update button tracks installed version
  if [[ -d "${SOURCE_DIR}/.git" ]] && command -v git >/dev/null 2>&1; then
    local deployed_sha
    deployed_sha="$(git -C "${SOURCE_DIR}" rev-parse HEAD 2>/dev/null || true)"
    if [[ -n "${deployed_sha}" ]]; then
      printf "%s\n" "${deployed_sha}" >"${app_dir}/.overwatch-commit"
      chmod 0644 "${app_dir}/.overwatch-commit"
    fi
  fi

  # Link persistent data directory so upgrades preserve state
  if [[ ! -L "${app_dir}/data" ]]; then
    rm -rf "${app_dir}/data"
    ln -s "${INSTALL_DIR}/data" "${app_dir}/data"
  fi

  # Create .env if not already present (never overwrite existing operator secrets)
  local env_file="${INSTALL_DIR}/.env"
  if [[ ! -f "${env_file}" ]]; then
    log_info "Creating ${env_file}..."
    cat >"${env_file}" <<EOF
# OverWatch Radio Console Environment Configuration
NODE_ENV=production
OVERWATCH_INSTANCE_ROOT=${INSTANCE_ROOT}

# Optional: Set a fixed admin passcode here to override the first-run WebUI setup.
# Leave blank to claim your admin username and password in the browser on first visit.
OVERWATCH_ADMIN_PASSWORD=
EOF
    chmod 0600 "${env_file}"
  else
    log_ok "Preserving existing ${env_file}."
  fi

  chown -R "${SERVICE_USER}:${SERVICE_USER}" "${INSTALL_DIR}"

  log_info "Installing Node.js dependencies and building production WebUI..."
  if [[ -f "${app_dir}/package-lock.json" ]]; then
    su -s /bin/bash "${SERVICE_USER}" -c "cd '${app_dir}' && NODE_ENV=development npm ci --include=dev --include=optional --no-audit --no-fund"
  else
    su -s /bin/bash "${SERVICE_USER}" -c "cd '${app_dir}' && NODE_ENV=development npm install --include=dev --include=optional --no-audit --no-fund"
  fi

  # Verify tsx/esbuild native binary (repairs stale node_modules missing @esbuild/linux-*)
  if ! su -s /bin/bash "${SERVICE_USER}" -c "cd '${app_dir}' && ./node_modules/.bin/tsx -e 'process.exit(0)'" >/dev/null 2>&1; then
    log_warn "Detected missing platform runtime binary (@esbuild/linux-*); performing clean npm reinstall..."
    su -s /bin/bash "${SERVICE_USER}" -c "cd '${app_dir}' && rm -rf node_modules package-lock.json && NODE_ENV=development npm install --include=dev --include=optional --no-audit --no-fund"
  fi

  su -s /bin/bash "${SERVICE_USER}" -c "cd '${app_dir}' && NODE_ENV=development npm run build"

  log_ok "Production build complete."
}

configure_sudoers() {
  if [[ "${ENABLE_SUDOERS}" -eq 0 ]]; then
    return 0
  fi

  log_info "Installing scoped least-privilege sudoers policy at /etc/sudoers.d/overwatch..."
  local sudoers_tmp
  TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
  sudoers_tmp="${TMP_DIR}/overwatch.sudoers"

  cat >"${sudoers_tmp}" <<EOF
# Scoped least-privilege rules for OverWatch Radio Console
Defaults:${SERVICE_USER} !requiretty
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl start overwatch-*
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl stop overwatch-*
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl restart overwatch-*
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl enable overwatch-*
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl disable overwatch-*
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl status overwatch-*
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl start asterisk
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl stop asterisk
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl restart asterisk
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl reboot
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl poweroff
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/journalctl -u overwatch-* *
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/asl3-update-nodelist
EOF

  if command -v visudo >/dev/null 2>&1; then
    visudo -cf "${sudoers_tmp}"
  fi
  install -m 0440 -o root -g root "${sudoers_tmp}" /etc/sudoers.d/overwatch
  log_ok "Scoped sudoers rules installed and validated."
}

configure_asterisk_permissions() {
  # Grant the least-privilege overwatch user group-write access to /etc/asterisk and /etc/asterisk/rpt.d
  # so ASL3 Node Configuration & SimpleUSB Tune can manage modular rpt.d/<node#>.conf files,
  # rpt.conf (#tryinclude rpt.d/*.conf), simpleusb.conf, and iax.conf, while keeping setgid so
  # newly written/renamed files remain group-owned by asterisk (0660).
  if [[ -d /etc/asterisk ]]; then
    if getent group asterisk >/dev/null 2>&1; then
      usermod -aG asterisk "${SERVICE_USER}" || true
      chgrp asterisk /etc/asterisk || true
      chmod g+rwxs /etc/asterisk || true

      # Ensure modular /etc/asterisk/rpt.d directory exists with asterisk:asterisk ownership & 2770 permissions
      if [[ ! -d /etc/asterisk/rpt.d ]]; then
        mkdir -p /etc/asterisk/rpt.d
      fi
      if id -u asterisk >/dev/null 2>&1; then
        chown asterisk:asterisk /etc/asterisk/rpt.d || true
      else
        chgrp asterisk /etc/asterisk/rpt.d || true
      fi
      chmod 2770 /etc/asterisk/rpt.d || true

      # Ensure /etc/asterisk/rpt.conf includes modular rpt.d/*.conf files
      if [[ -f /etc/asterisk/rpt.conf ]]; then
        if ! grep -qiE '^\s*#(try)?include\s+"?(/etc/asterisk/)?rpt\.d/\*\.conf"?' /etc/asterisk/rpt.conf; then
          printf "\n#tryinclude rpt.d/*.conf\n" >> /etc/asterisk/rpt.conf
          log_ok "Appended '#tryinclude rpt.d/*.conf' to /etc/asterisk/rpt.conf."
        fi
      fi

      # Ensure required ASL3 channel drivers are loaded in /etc/asterisk/modules.conf
      if [[ -f /etc/asterisk/modules.conf ]] && command -v python3 >/dev/null 2>&1; then
        python3 - <<'PYEOF'
import pathlib, re

path = pathlib.Path('/etc/asterisk/modules.conf')
text = path.read_text(encoding='utf-8').replace('\r\n', '\n')
lines = text.split('\n')
required = [
    ('chan_dahdi.so', 'load = chan_dahdi.so ; DAHDI Telephony w/PRI & SS7 & MFC/R2'),
    ('chan_simpleusb.so', 'load = chan_simpleusb.so ; SimpleUSB Radio Interface Channel Driver'),
    ('chan_usrp.so', 'load = chan_usrp.so ; USRP Channel Module'),
]

handled = set()
changed = False
in_modules = False
has_modules = False
out = []

for raw in lines:
    stripped = raw.strip()
    sec = re.match(r'^\[([A-Za-z0-9_-]{1,48})\]', stripped)
    if sec:
        in_modules = sec.group(1).lower() == 'modules'
        if in_modules:
            has_modules = True
        out.append(raw)
        continue
    if not in_modules:
        out.append(raw)
        continue
    matched = False
    for mod_name, load_line in required:
        pat = re.compile(r'^\s*(;\s*)?(no)?load\s*=>?\s*' + re.escape(mod_name) + r'(?:\s*;.*|\s*)$', re.IGNORECASE)
        m = pat.match(raw)
        if not m:
            continue
        matched = True
        is_commented = bool(m.group(1))
        is_noload = bool(m.group(2))
        if mod_name not in handled:
            handled.add(mod_name)
            if not is_commented and not is_noload:
                out.append(raw)
            else:
                out.append(load_line)
                changed = True
        elif not is_commented and is_noload:
            changed = True
        else:
            out.append(raw)
        break
    if not matched:
        out.append(raw)

missing = [load_line for mod_name, load_line in required if mod_name not in handled]
if missing:
    changed = True
    if has_modules:
        mod_idx = next(i for i, l in enumerate(out) if re.match(r'^\[modules\](\s|$|;)', l.strip(), re.IGNORECASE))
        ins = len(out)
        for i in range(mod_idx + 1, len(out)):
            if re.match(r'^\[[A-Za-z0-9_-]{1,48}\]', out[i].strip()):
                ins = i
                break
        while ins > mod_idx + 1 and out[ins - 1].strip() == '':
            ins -= 1
        out[ins:ins] = missing
    else:
        out.extend(['', '[modules]', *missing])

if changed:
    path.write_text('\n'.join(out).rstrip() + '\n', encoding='utf-8')
    print('UPDATED')
PYEOF
        if systemctl is-active --quiet asterisk.service 2>/dev/null || systemctl list-unit-files asterisk.service >/dev/null 2>&1; then
          systemctl restart asterisk.service 2>/dev/null || true
        fi
        log_ok "Verified chan_dahdi.so, chan_simpleusb.so, and chan_usrp.so are loaded in /etc/asterisk/modules.conf."
      fi

      for conf in /etc/asterisk/rpt.conf /etc/asterisk/simpleusb.conf /etc/asterisk/iax.conf /etc/asterisk/modules.conf; do
        if [[ -f "${conf}" ]]; then
          chgrp asterisk "${conf}" || true
          chmod g+rw "${conf}" || true
        fi
      done

      shopt -s nullglob
      for node_conf in /etc/asterisk/rpt.d/*.conf; do
        chgrp asterisk "${node_conf}" || true
        chmod g+rw "${node_conf}" || true
      done
      shopt -u nullglob

      # Ensure /etc/asterisk/asterisk.conf allows 'asterisk' group members (including overwatch)
      # to connect to /var/run/asterisk/asterisk.ctl for asterisk -rx and simpleusb-tune-menu
      if [[ -f /etc/asterisk/asterisk.conf ]] && command -v python3 >/dev/null 2>&1; then
        python3 - <<'PYEOF'
import pathlib, re

path = pathlib.Path('/etc/asterisk/asterisk.conf')
text = path.read_text(encoding='utf-8').replace('\r\n', '\n')
lines = text.split('\n')
changed = False

# Uncomment/set astctlpermissions = 0660 and astctlgroup = asterisk inside [files]
in_files = False
has_files = False
found_perm = False
found_grp = False
out = []

for raw in lines:
    stripped = raw.strip()
    sec = re.match(r'^\[([A-Za-z0-9_-]{1,48})\]', stripped)
    if sec:
        in_files = sec.group(1).lower() == 'files'
        if in_files:
            has_files = True
        out.append(raw)
        continue
    if in_files:
        if re.match(r'^\s*;?\s*astctlpermissions\s*=', raw, re.IGNORECASE):
            if not found_perm:
                found_perm = True
                if raw.strip() != 'astctlpermissions = 0660':
                    out.append('astctlpermissions = 0660')
                    changed = True
                else:
                    out.append(raw)
            continue
        if re.match(r'^\s*;?\s*astctlgroup\s*=', raw, re.IGNORECASE):
            if not found_grp:
                found_grp = True
                if raw.strip() != 'astctlgroup = asterisk':
                    out.append('astctlgroup = asterisk')
                    changed = True
                else:
                    out.append(raw)
            continue
    out.append(raw)

missing = []
if not found_perm:
    missing.append('astctlpermissions = 0660')
if not found_grp:
    missing.append('astctlgroup = asterisk')

if missing:
    changed = True
    if has_files:
        fidx = next(i for i, l in enumerate(out) if re.match(r'^\[files\](\s|$|;)', l.strip(), re.IGNORECASE))
        ins = len(out)
        for i in range(fidx + 1, len(out)):
            if re.match(r'^\[[A-Za-z0-9_-]{1,48}\]', out[i].strip()):
                ins = i
                break
        while ins > fidx + 1 and out[ins - 1].strip() == '':
            ins -= 1
        out[ins:ins] = missing
    else:
        out.extend(['', '[files]', *missing])

if changed:
    path.write_text('\n'.join(out).rstrip() + '\n', encoding='utf-8')
PYEOF
        if [[ -S /run/asterisk/asterisk.ctl ]]; then
          chgrp asterisk /run/asterisk /run/asterisk/asterisk.ctl 2>/dev/null || true
          chmod g+rx /run/asterisk 2>/dev/null || true
          chmod g+rw /run/asterisk/asterisk.ctl 2>/dev/null || true
        fi
        log_ok "Configured asterisk.ctl group permissions (0660 asterisk) for live CLI and SimpleUSB Tune."
      fi

      log_ok "Configured asterisk:asterisk ownership and group write access for /etc/asterisk and /etc/asterisk/rpt.d."
    else
      log_warn "Group 'asterisk' not found; skipping /etc/asterisk group ownership update."
    fi
  fi

  # Ensure existing systemd unit ReadWritePaths includes -/etc/asterisk and -/run/asterisk,
  # and SupplementaryGroups=asterisk is attached (for upgrades from older installs)
  local unit_file="/etc/systemd/system/${SERVICE_NAME}.service"
  local unit_changed=0
  if [[ -f "${unit_file}" ]] && ! grep -q -- '-/etc/asterisk' "${unit_file}"; then
    log_info "Updating ${unit_file} ReadWritePaths to allow /etc/asterisk config provisioning..."
    if grep -q '^ReadWritePaths=' "${unit_file}"; then
      sed -i -E 's|^ReadWritePaths=(.*)$|ReadWritePaths=\1 -/etc/asterisk|' "${unit_file}"
    else
      sed -i -E "/^ProtectSystem=/a ReadWritePaths=${INSTALL_DIR} ${INSTANCE_ROOT} -/etc/asterisk" "${unit_file}"
    fi
    unit_changed=1
  fi
  if [[ -f "${unit_file}" ]] && ! grep -q -- '-/run/asterisk' "${unit_file}"; then
    if grep -q '^ReadWritePaths=' "${unit_file}"; then
      sed -i -E 's|^ReadWritePaths=(.*)$|ReadWritePaths=\1 -/run/asterisk|' "${unit_file}"
      unit_changed=1
    fi
  fi
  if [[ -f "${unit_file}" ]] && getent group asterisk >/dev/null 2>&1 && ! grep -q '^SupplementaryGroups=.*asterisk' "${unit_file}"; then
    sed -i -E "/^Group=/a SupplementaryGroups=asterisk" "${unit_file}"
    unit_changed=1
    log_info "Added SupplementaryGroups=asterisk to ${unit_file} for Asterisk CLI socket access."
  fi

  # Grant least-privilege overwatch user scoped permission to restart asterisk.service
  # Prefer Polkit (works with NoNewPrivileges=true); install scoped sudoers fallback if Polkit is unavailable.
  local polkit_ok=0
  if [[ -d /etc/polkit-1/rules.d ]]; then
    cat > /etc/polkit-1/rules.d/49-overwatch-asterisk.rules <<EOF
// Managed by OverWatch Radio Console installer
// Allows least-privilege '${SERVICE_USER}' user to restart asterisk.service after ASL3 config updates.
polkit.addRule(function(action, subject) {
  if (
    action.id == "org.freedesktop.systemd1.manage-units" &&
    action.lookup("unit") == "asterisk.service" &&
    subject.user == "${SERVICE_USER}"
  ) {
    return polkit.Result.YES;
  }
});
EOF
    chmod 0644 /etc/polkit-1/rules.d/49-overwatch-asterisk.rules
    if systemctl is-active --quiet polkit 2>/dev/null || command -v pkaction >/dev/null 2>&1; then
      polkit_ok=1
      log_ok "Installed scoped Polkit rule (/etc/polkit-1/rules.d/49-overwatch-asterisk.rules) for asterisk.service restart."
    fi
  fi

  if [[ -d /etc/sudoers.d ]]; then
    local ast_sudoers_tmp
    TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
    ast_sudoers_tmp="${TMP_DIR}/overwatch-asterisk.sudoers"
    cat > "${ast_sudoers_tmp}" <<EOF
# Managed by OverWatch Radio Console installer — scoped asterisk.service restart
Defaults:${SERVICE_USER} !requiretty
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl restart asterisk.service
${SERVICE_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl restart asterisk
EOF
    if ! command -v visudo >/dev/null 2>&1 || visudo -cf "${ast_sudoers_tmp}" >/dev/null 2>&1; then
      install -m 0440 -o root -g root "${ast_sudoers_tmp}" /etc/sudoers.d/overwatch-asterisk
      log_ok "Installed scoped sudoers fallback (/etc/sudoers.d/overwatch-asterisk) for asterisk.service restart."
    fi
    # If Polkit is not active on this host, sudo needs NoNewPrivileges=false to execute
    if [[ "${polkit_ok}" -eq 0 && -f "${unit_file}" ]] && grep -q '^NoNewPrivileges=true' "${unit_file}"; then
      sed -i 's|^NoNewPrivileges=true$|NoNewPrivileges=false|' "${unit_file}"
      unit_changed=1
      log_info "Polkit not active; enabled sudo execution in ${unit_file} for scoped asterisk.service restart."
    fi
  fi

  if [[ "${unit_changed}" -eq 1 ]]; then
    systemctl daemon-reload
    log_ok "Updated ${unit_file} and reloaded systemd."
  fi
}

install_systemd_service() {
  log_info "Writing hardened systemd unit /etc/systemd/system/${SERVICE_NAME}.service..."
  local no_new_privs="true"
  if [[ "${ENABLE_SUDOERS}" -eq 1 ]]; then
    # sudo requires setuid; keep all other filesystem/kernel hardening enabled
    no_new_privs="false"
  fi

  local supp_groups_line=""
  if getent group asterisk >/dev/null 2>&1; then
    supp_groups_line="SupplementaryGroups=asterisk"
  fi

  cat >"/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=OverWatch Radio Console (Core WebUI & Port Broker)
Documentation=file://${INSTALL_DIR}/app/INSTALL.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
${supp_groups_line}
WorkingDirectory=${INSTALL_DIR}/app
EnvironmentFile=${INSTALL_DIR}/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm start
Restart=on-failure
RestartSec=3

# Security Hardening
NoNewPrivileges=${no_new_privs}
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${INSTALL_DIR} ${INSTANCE_ROOT} -/etc/asterisk -/run/asterisk
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictRealtime=true

[Install]
WantedBy=multi-user.target
EOF
  chmod 0644 "/etc/systemd/system/${SERVICE_NAME}.service"

  systemctl daemon-reload
  systemctl enable --now "${SERVICE_NAME}.service"

  # Wait briefly for HTTP port 3000 to respond
  local retries=15
  while [[ ${retries} -gt 0 ]]; do
    if curl -fsS "http://127.0.0.1:${APP_PORT}/api/auth/session" >/dev/null 2>&1; then
      log_ok "${SERVICE_NAME}.service is active and responding on http://127.0.0.1:${APP_PORT}"
      return 0
    fi
    sleep 1
    retries=$((retries - 1))
  done

  log_warn "${SERVICE_NAME}.service started, but health check timed out. Inspect logs with:"
  log_warn "  sudo journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
}

install_caddy() {
  log_info "Installing Caddy Web Server for HTTPS reverse proxy..."
  DEBIAN_FRONTEND=noninteractive apt-get install -y caddy

  local site_block
  local host_ip
  host_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  host_ip="${host_ip:-127.0.0.1}"

  local port80_busy=0
  if ss -tln 2>/dev/null | grep -qE '(:80\s|\[::\]:80\s)'; then
    port80_busy=1
  fi

  if [[ -n "${CADDY_DOMAIN}" ]]; then
    # If caller passed an IPv4 address to --domain, use Caddy internal TLS instead of Let's Encrypt
    if [[ "${CADDY_DOMAIN}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      log_info "Configuring Caddy HTTPS with local internal TLS for IP: ${CADDY_DOMAIN}"
      site_block="https://${CADDY_DOMAIN}, https://127.0.0.1, https://localhost {
    tls internal
    reverse_proxy 127.0.0.1:${APP_PORT} {
        flush_interval -1
    }
}"
    else
      log_info "Configuring Caddy automatic HTTPS for domain: ${CADDY_DOMAIN}"
      site_block="${CADDY_DOMAIN} {
    reverse_proxy 127.0.0.1:${APP_PORT} {
        flush_interval -1
    }
}"
    fi
  else
    log_info "Configuring Caddy IP-only HTTPS with local internal TLS for ${host_ip} (port 443)..."
    site_block="https://${host_ip}, https://127.0.0.1, https://localhost {
    tls internal
    reverse_proxy 127.0.0.1:${APP_PORT} {
        flush_interval -1
    }
}"
  fi

  install -d -m 0755 /etc/caddy/conf.d
  printf "%s\n" "${site_block}" >/etc/caddy/conf.d/overwatch.caddy
  chmod 0644 /etc/caddy/conf.d/overwatch.caddy

  if ! grep -q "import /etc/caddy/conf.d/\*.caddy" /etc/caddy/Caddyfile 2>/dev/null; then
    if [[ -f /etc/caddy/Caddyfile ]]; then
      cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%Y%m%d%H%M%S)"
    fi
    if [[ "${port80_busy}" -eq 1 && ( -z "${CADDY_DOMAIN}" || "${CADDY_DOMAIN}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ) ]]; then
      log_warn "Port 80 is already in use; disabling Caddy HTTP->HTTPS redirects and binding HTTPS on port 443 only."
      cat >/etc/caddy/Caddyfile <<'EOF'
# Managed by OverWatch Radio Console installer
{
    auto_https disable_redirects
}
import /etc/caddy/conf.d/*.caddy
EOF
    else
      cat >/etc/caddy/Caddyfile <<'EOF'
# Managed by OverWatch Radio Console installer
import /etc/caddy/conf.d/*.caddy
EOF
    fi
  fi
  chmod 0644 /etc/caddy/Caddyfile

  caddy validate --config /etc/caddy/Caddyfile
  systemctl enable caddy
  systemctl restart caddy
  log_ok "Caddy HTTPS reverse proxy is active."
}

print_summary() {
  local host_ip
  host_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  host_ip="${host_ip:-127.0.0.1}"

  echo ""
  echo "=============================================================================="
  echo "  OverWatch Radio Console — Installation Complete"
  echo "=============================================================================="
  echo "  Install Directory : ${INSTALL_DIR}/app"
  echo "  Instance Root     : ${INSTANCE_ROOT}"
  echo "  Environment File  : ${INSTALL_DIR}/.env"
  echo "  Systemd Service   : ${SERVICE_NAME}.service"
  if [[ "${WITH_ASL3}" -eq 1 ]]; then
    echo "  AllStarLink 3     : Installed (asl3 + asl3-update-nodelist)"
  fi
  if [[ "${WITH_CADDY}" -eq 1 ]]; then
    if [[ -n "${CADDY_DOMAIN}" ]]; then
      echo "  Web Console URL   : https://${CADDY_DOMAIN}"
    else
      echo "  Web Console URL   : https://${host_ip}  (self-signed LAN TLS via Caddy)"
    fi
  else
    echo "  Local Console URL : http://127.0.0.1:${APP_PORT}"
    echo "  NOTE: OverWatch uses Secure session cookies. For remote/LAN access,"
    echo "        re-run with --with-caddy (or --domain your.domain.com) for HTTPS."
  fi
  echo ""
  echo "  Next Steps:"
  echo "    1. Open the Web Console URL in your browser."
  echo "    2. Complete the one-time First-Run Admin Setup to set your credentials."
  echo "    3. Configure Station Identity (Callsign & ZIP auto-lookup) and ASL3 nodes."
  echo ""
  echo "  Useful Commands:"
  echo "    sudo systemctl status ${SERVICE_NAME}"
  echo "    sudo journalctl -u ${SERVICE_NAME} -f"
  echo "=============================================================================="
}

main() {
  parse_args "$@"
  validate_inputs

  if [[ "${CHECK_UPDATE_ONLY}" -eq 1 ]]; then
    check_github_updates
  fi

  if [[ "${UNINSTALL}" -eq 1 ]]; then
    uninstall_overwatch
  fi

  if [[ "${POST_UPDATE_ONLY}" -eq 1 ]]; then
    create_service_user
    configure_asterisk_permissions
    log_info "Restarting ${SERVICE_NAME}.service..."
    systemctl restart "${SERVICE_NAME}.service"
    log_ok "OverWatch Radio Console updated and restarted successfully."
    exit 0
  fi

  if [[ "${UPDATE_ONLY}" -eq 1 ]]; then
    log_info "Updating OverWatch Radio Console from ${REPO_URL} (branch: ${GIT_BRANCH})..."
    create_service_user
    deploy_application_files
    # Re-exec the newly synced install.sh so any new permission or systemd unit migrations run immediately
    if [[ -f "${INSTALL_DIR}/app/install.sh" ]]; then
      exec bash "${INSTALL_DIR}/app/install.sh" --post-update --install-dir "${INSTALL_DIR}"
    fi
    configure_asterisk_permissions
    log_info "Restarting ${SERVICE_NAME}.service..."
    systemctl restart "${SERVICE_NAME}.service"
    log_ok "OverWatch Radio Console updated and restarted successfully."
    exit 0
  fi

  check_os
  install_base_packages
  install_nodejs

  if [[ "${WITH_ASL3}" -eq 1 ]]; then
    install_asl3
  fi

  create_service_user
  deploy_application_files
  configure_sudoers
  install_systemd_service
  configure_asterisk_permissions

  if [[ "${WITH_CADDY}" -eq 1 ]]; then
    install_caddy
  fi

  print_summary
}

main "$@"
