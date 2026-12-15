#!/bin/sh
# Installation en une ligne du harness-kit pour opencode :
#   curl -fsSL https://raw.githubusercontent.com/PublicVar/opencode-harness-kit/main/install.sh | sh
# Clone (ou met à jour) le dépôt dans $HARNESS_KIT_DIR puis lance install.mjs avec les arguments reçus.
set -eu
REPO="${HARNESS_KIT_REPO:-https://github.com/PublicVar/opencode-harness-kit.git}"
DIR="${HARNESS_KIT_DIR:-$HOME/.local/share/opencode-harness-kit}"

for t in git node; do
  command -v "$t" >/dev/null 2>&1 || { echo "[install] $t introuvable dans le PATH." >&2; exit 1; }
done

if [ -d "$DIR/.git" ]; then
  echo "[install] mise à jour de $DIR"
  git -C "$DIR" pull --ff-only --quiet
else
  echo "[install] clonage dans $DIR"
  mkdir -p "$(dirname "$DIR")"
  git clone --depth 1 --quiet "$REPO" "$DIR"
fi

exec node "$DIR/install.mjs" "$@"
