#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# One-time setup for contributing with Claude Code.
# It points git at .githooks, whose pre-commit hook refuses source PDFs and raw/
# output (DATA-022). The plugins are enabled in the committed .claude/settings.json,
# but Claude Code does not download plugins automatically, so each clone has to
# install them once.
set -euo pipefail

git -C "$(dirname "$0")/.." config core.hooksPath .githooks

if ! command -v claude >/dev/null 2>&1; then
  echo "Claude Code CLI not found. Install it first: https://code.claude.com" >&2
  exit 1
fi

# The TypeScript LSP plugin needs the language server binary.
if ! command -v typescript-language-server >/dev/null 2>&1; then
  echo "Installing typescript-language-server (global npm package)…"
  npm install -g typescript-language-server typescript
fi

# A plugin installed for the user, from any marketplace, is already available
# here, and installing it again from another marketplace fails. If the list
# can't be read, the plugin is installed as usual.
user_plugin() {
  { claude plugin list --json 2>/dev/null || true; } | node -e '
    let text = "";
    process.stdin.on("data", (chunk) => (text += chunk));
    process.stdin.on("end", () => {
      const name = process.argv[1];
      let list = [];
      try {
        list = JSON.parse(text);
      } catch {}
      const found = (Array.isArray(list) ? list : []).find(
        (p) => p?.scope === "user" && typeof p.id === "string" && p.id.startsWith(`${name}@`),
      );
      if (found) process.stdout.write(found.id);
    });
  ' "$1"
}

install_plugin() {
  local name=${1%@*} installed
  installed=$(user_plugin "$name")
  if [ -n "$installed" ]; then
    echo "$name is already installed for your user ($installed); skipping."
  else
    claude plugin install "$1" --scope project
  fi
}

install_plugin superpowers@claude-plugins-official
install_plugin typescript-lsp@claude-plugins-official

echo "Done. Start Claude Code in this folder, accept the workspace trust prompt,"
echo "then run /plugin to confirm Superpowers and typescript-lsp are active."
