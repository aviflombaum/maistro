#!/usr/bin/env bash
set -euo pipefail

# mAIstro installer for macOS
# https://maistro.avi.nyc

REPO_URL="${MAISTRO_REPO_URL:-https://github.com/aviflombaum/maistro.git}"
INSTALL_DIR="${MAISTRO_INSTALL_DIR:-$HOME/.local/share/maistro}"

# The release job stamps the exact tested source commit here.
SOURCE_REVISION=''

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

# 3. Supported terminal check (Ghostty, Rex, or cmux)
CMUX_BIN="/Applications/cmux.app/Contents/Resources/bin/cmux"
GHOSTTY_BIN="/Applications/Ghostty.app/Contents/MacOS/ghostty"
REX_SERVER_BIN="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
FOUND_TERMINALS=()
if [[ -x "$GHOSTTY_BIN" ]] || command -v ghostty >/dev/null 2>&1; then
  FOUND_TERMINALS+=("Ghostty")
fi
if [[ -x "$REX_SERVER_BIN" ]] || [[ -x "/Applications/Rex.app/Contents/MacOS/rex" ]] || command -v rex >/dev/null 2>&1; then
  FOUND_TERMINALS+=("Rex")
fi
if [[ -x "$CMUX_BIN" ]] || command -v cmux >/dev/null 2>&1; then
  FOUND_TERMINALS+=("cmux")
fi
if [[ "${#FOUND_TERMINALS[@]}" -gt 0 ]]; then
  TERM_LIST=$(IFS=", "; echo "${FOUND_TERMINALS[*]}")
  ok "Supported terminal(s) detected: ${TERM_LIST}"
else
  warn "Neither Ghostty, Rex, nor cmux was found."
  warn "Install Ghostty (https://ghostty.org), Rex (https://www.superlogical.com/rex), or cmux (https://cmux.dev) for Live Agents & prompt dispatch."
fi

# 4. bun check (install if missing)
ORIGINAL_PATH="${PATH:-}"
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  warn "Bun is not installed."
  if ( : </dev/tty ) 2>/dev/null; then
    printf "  Install Bun now via https://bun.sh/install? [Y/n] "
    read -r reply </dev/tty || fail "Cancelled before installing Bun."
    case "$reply" in
      ""|[Yy]|[Yy][Ee][Ss]) ;;
      *) fail "Install Bun from https://bun.sh and re-run." ;;
    esac
  fi
  info "Installing Bun..."
  curl -fsSL https://bun.sh/install | bash
  command -v bun >/dev/null 2>&1 || fail "Bun is missing from PATH. Open a new shell and re-run."
fi
ok "Bun detected ($(bun --version))"

# 5. Update only a clean, managed checkout. Never discard local commits.
mkdir -p "$(dirname "$INSTALL_DIR")"
if [[ ! -e "$INSTALL_DIR" ]]; then
  info "Cloning mAIstro into $INSTALL_DIR..."
  git clone --no-checkout --branch main "$REPO_URL" "$INSTALL_DIR"
  git -C "$INSTALL_DIR" checkout -B main "${SOURCE_REVISION:-origin/main}"
else
  [[ -d "$INSTALL_DIR/.git" ]] || fail "$INSTALL_DIR exists and is not a repository."
  cd "$INSTALL_DIR"
  [[ "$(git remote get-url origin)" == "$REPO_URL" ]] || fail "Unexpected origin in $INSTALL_DIR."
  [[ "$(git symbolic-ref --short HEAD)" == main ]] || fail "Switch $INSTALL_DIR to main before updating."
  [[ -z "$(git status --porcelain)" ]] || fail "Resolve local changes in $INSTALL_DIR first."
  info "Updating mAIstro in $INSTALL_DIR..."
  git fetch origin main
  target="${SOURCE_REVISION:-FETCH_HEAD}"
  git merge-base --is-ancestor HEAD "$target" || fail "Cannot fast-forward $INSTALL_DIR to $target."
  git merge --ff-only "$target"
  cd - >/dev/null
fi
cd "$INSTALL_DIR"
ok "Source $(git rev-parse --short HEAD)"

# 6. Setup builds the UI once, including when Configure is completed later.
info "Installing dependencies and linking CLI..."
bun install --frozen-lockfile
bun link
LINKED_BIN="$BUN_INSTALL/bin/maistro"
[[ -x "$LINKED_BIN" && "$LINKED_BIN" -ef bin/maistro.ts ]] || fail "Check the CLI link at $LINKED_BIN."
ok "CLI linked ($LINKED_BIN)"
if [[ "$(PATH="$ORIGINAL_PATH" command -v maistro || true)" != "$LINKED_BIN" ]]; then
  warn "Your shell may not find this maistro first. Run:"
  printf '  export PATH=%q:"$PATH"\n' "$BUN_INSTALL/bin"
fi

# 7. Bun readline can stall when stdin is redirected from /dev/tty on macOS.
# Only Bash reads the controlling terminal during a piped install.
if [[ -t 0 ]]; then
  "$LINKED_BIN" setup
elif ( : </dev/tty ) 2>/dev/null; then
  printf "\n  Choose setup style:\n"
  printf "    1) Omakase (Recommended) — Daemon + mAIstro.app + skills + welcome screen\n"
  printf "    2) Configure — Customize later in your terminal\n"
  printf "  Style (1 or 2) [1]: "
  read -r style_choice </dev/tty || fail "Setup cancelled. Run maistro setup to resume."
  case "$style_choice" in
    ""|1) ;;
    2)
      printf '\n  Setup pending. Run this in your terminal to customize each option:\n  %q setup\n' "$LINKED_BIN"
      exit 0 ;;
    *) fail "Expected 1 or 2. Run maistro setup to resume." ;;
  esac
  printf "  Add mAIstro routing to global agent instructions (~/.claude, ~/.codex, ~/.gemini)? [y/N] "
  read -r route_choice </dev/tty || fail "Setup cancelled. Run maistro setup to resume."
  case "$route_choice" in
    [Yy]|[Yy][Ee][Ss]) routing=--prompt-routing ;;
    ""|[Nn]|[Nn][Oo]) routing=--no-prompt-routing ;;
    *) fail "Expected yes or no. Run maistro setup to resume." ;;
  esac
  "$LINKED_BIN" setup --omakase "$routing"
else
  info "No terminal. Using Omakase without opening the UI or editing global prompts."
  "$LINKED_BIN" setup --omakase --no-open --no-prompt-routing
fi

printf "\n${GREEN}${BOLD}Done!${RESET} Run ${CYAN}maistro doctor${RESET} anytime to verify your daemon, LaunchAgent, and cmux bridge.\n\n"
