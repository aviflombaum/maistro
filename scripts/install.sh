#!/usr/bin/env bash
set -euo pipefail

# mAIstro installer for macOS
# https://maistro.avi.nyc

REPO_URL="${MAISTRO_REPO_URL:-https://github.com/aviflombaum/maistro.git}"
INSTALL_DIR="${MAISTRO_INSTALL_DIR:-$HOME/.local/share/maistro}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
RESET='\033[0m'

info()  { printf "${CYAN}==>${RESET} ${BOLD}%s${RESET}\n" "$*"; }
ok()    { printf "${GREEN}  ✓${RESET} %s\n" "$*"; }
warn()  { printf "${YELLOW}  !${RESET} %s\n" "$*"; }
fail()  { printf "${RED}  ✗ %s${RESET}\n" "$*" >&2; exit 1; }

printf "\n${BOLD}mAIstro${RESET} — The orchestration inbox for coding agents\n\n"

# 1. macOS check
if [[ "$(uname -s)" != "Darwin" ]]; then
  fail "mAIstro requires macOS (detected: $(uname -s)). The native Swift menu bar shell and cmux integration are macOS-only."
fi
ok "macOS detected ($(sw_vers -productVersion 2>/dev/null || echo 'Darwin'))"

# 2. git check
if ! command -v git >/dev/null 2>&1; then
  fail "git is required. Install Xcode Command Line Tools with: xcode-select --install"
fi

# 3. cmux prerequisite check (required by `maistro doctor`, allow install now if installing cmux next)
CMUX_BIN="/Applications/cmux.app/Contents/Resources/bin/cmux"
if [[ -x "$CMUX_BIN" ]] || command -v cmux >/dev/null 2>&1; then
  ok "cmux detected"
else
  warn "cmux prerequisite not found at /Applications/cmux.app."
  warn "mAIstro is built for cmux (required by 'maistro doctor' for Live Agents & prompt dispatch)."
  warn "Install cmux from https://cmux.dev before or right after completing setup."
fi

# 4. bun check (install if missing)
ORIGINAL_PATH="${PATH:-}"
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  warn "Bun is not installed."
  SHOULD_INSTALL_BUN="y"
  if [[ -r /dev/tty ]]; then
    printf "  Install Bun now via https://bun.sh/install? [Y/n] "
    read -r reply </dev/tty || reply="y"
    case "${reply:-y}" in
      [Nn]*) SHOULD_INSTALL_BUN="n" ;;
    esac
  fi

  if [[ "$SHOULD_INSTALL_BUN" == "y" ]]; then
    info "Installing Bun..."
    curl -fsSL https://bun.sh/install | bash
    export PATH="$BUN_INSTALL/bin:$PATH"
    command -v bun >/dev/null 2>&1 || fail "Bun installed but 'bun' is still not on PATH. Open a new shell and re-run."
    ok "Bun installed ($(bun --version))"
  else
    fail "Bun is required to run mAIstro. Install from https://bun.sh and re-run."
  fi
else
  ok "Bun detected ($(bun --version))"
fi

# 5. Clone or fast-forward update repository
mkdir -p "$(dirname "$INSTALL_DIR")"
if [[ -d "$INSTALL_DIR/.git" ]]; then
  info "Updating existing mAIstro installation in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" fetch --quiet origin
  git -C "$INSTALL_DIR" pull --ff-only origin main || fail "Could not fast-forward $INSTALL_DIR. Resolve local changes and re-run."
  ok "Updated to $(git -C "$INSTALL_DIR" rev-parse --short HEAD)"
else
  if [[ -e "$INSTALL_DIR" ]]; then
    fail "$INSTALL_DIR exists and is not a git repository. Move or remove it and re-run."
  fi
  info "Cloning mAIstro into $INSTALL_DIR..."
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
  ok "Cloned to $INSTALL_DIR"
fi

# 6. Install dependencies, link CLI, and build UI
info "Installing dependencies and building UI..."
cd "$INSTALL_DIR"
bun install
bun link
bun run build:ui
LINKED_BIN="$(command -v maistro || echo "$BUN_INSTALL/bin/maistro")"
ok "CLI linked ($LINKED_BIN) and UI built"

# 7. Run interactive setup (Omakase or Configure)
# Avoid passing `</dev/tty` into Bun (`node:readline` over redirected `/dev/tty` hits a Bun kqueue EINVAL stall on macOS after ~350ms).
info "Launching maistro setup..."
SETUP_ARGS=()
if [[ ! -t 0 ]]; then
  if [[ -r /dev/tty ]]; then
    printf "\n  Choose setup style:\n"
    printf "    1) Omakase (Recommended) — Daemon + mAIstro.app + skills + welcome screen\n"
    printf "    2) Configure             — Run 'maistro setup' interactively right after install\n\n"
    printf "  Style (1 or 2) [1]: "
    read -r style_choice </dev/tty || style_choice="1"
    if [[ "${style_choice:-1}" == "2" ]]; then
      printf "\n  Run ${CYAN}maistro setup${RESET} directly in your terminal to customize each option.\n"
      SETUP_ARGS=("--skip")
    else
      SETUP_ARGS=("--omakase")
      printf "  Add opt-in mAIstro routing snippet to global agent instructions (~/.claude, ~/.codex, ~/.gemini)? (Y/n): "
      read -r route_choice </dev/tty || route_choice="y"
      case "${route_choice:-y}" in
        [Nn]*) SETUP_ARGS+=("--no-prompt-routing") ;;
        *) SETUP_ARGS+=("--prompt-routing") ;;
      esac
    fi
  else
    SETUP_ARGS=("--omakase" "--no-open")
  fi
fi

if [[ "${SETUP_ARGS[0]:-}" != "--skip" ]]; then
  "$LINKED_BIN" setup "${SETUP_ARGS[@]}"
fi

LINKED_DIR="$(dirname "$LINKED_BIN")"
case ":$ORIGINAL_PATH:" in
  *":$LINKED_DIR:"*) ;;
  *)
    warn "Note: $LINKED_DIR is not in your current shell PATH yet."
    warn "Open a new terminal (or run: export PATH=\"$LINKED_DIR:\$PATH\") before running 'maistro'."
    ;;
esac

printf "\n${GREEN}${BOLD}Done!${RESET} Run ${CYAN}maistro doctor${RESET} anytime to verify your daemon, LaunchAgent, and cmux bridge.\n\n"
