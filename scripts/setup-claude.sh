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

claude plugin install superpowers@claude-plugins-official --scope project
claude plugin install typescript-lsp@claude-plugins-official --scope project

echo "Done. Start Claude Code in this folder, accept the workspace trust prompt,"
echo "then run /plugin to confirm Superpowers and typescript-lsp are active."
