#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# One-time setup for contributing with Claude Code.
# It points git at guard-git/githooks (DATA-036), whose pre-commit hook refuses source PDFs and raw/
# output (DATA-022). The plugins are enabled in the committed .claude/settings.json,
# but Claude Code does not download plugins automatically, so each clone has to
# install them once.
set -euo pipefail

git -C "$(dirname "$0")/.." config core.hooksPath guard-git/githooks

if ! command -v claude >/dev/null 2>&1; then
  echo "Claude Code CLI not found. Install it first: https://code.claude.com" >&2
  exit 1
fi

# The TypeScript LSP plugin needs the language server binary.
if ! command -v typescript-language-server >/dev/null 2>&1; then
  echo "Installing typescript-language-server (global Bun package)…"
  bun add -g typescript-language-server typescript@6
fi

# The package's own launcher starts with `#!/usr/bin/env node`; this wrapper runs the server on Bun.
# The server runs in whatever project Claude Code opens, so Bun gets no config from it: no .env,
# no bunfig.toml (a preload), no tsconfig.json or jsconfig.json (whose paths can replace the entry),
# and none of the variables that make Bun run other code.
# It runs whether or not the server was already on PATH: the link Bun made is replaced, and an
# outdated wrapper of ours (recognised by its `exec env -u BUN_OPTIONS` line) is regenerated from the
# global node_modules entry. Any other file there is foreign and is left alone.
bin=$(bun pm bin -g)
wrapper="$bin/typescript-language-server"
entry=
if [ -L "$wrapper" ]; then
  entry=$(realpath "$wrapper")
elif [ -f "$wrapper" ] && grep -q '^exec env -u BUN_OPTIONS' "$wrapper"; then
  global=${BUN_INSTALL_GLOBAL_DIR:-${BUN_INSTALL:-$HOME/.bun}/install/global}
  entry=$(realpath "$global/node_modules/typescript-language-server/lib/cli.mjs" 2>/dev/null || true)
  [ -n "$entry" ] || echo "setup-claude: kept $wrapper: its global entry was not found" >&2
fi
if [ -n "$entry" ]; then
  case $entry in
    *$'\n'*)
      echo "Refusing to wrap an entry path that contains a newline: $(printf %s "$entry" | LC_ALL=C tr -c '[:print:]' '?')" >&2
      exit 1
      ;;
  esac
  # One literal argument for /bin/sh: single quotes, each ' written as '\''.
  quoted=$(printf '%s' "$entry" | sed "s/'/'\\\\''/g")
  next="$wrapper.new.$$"
  printf '#!/bin/sh\nexec env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null '"'%s'"' "$@"\n' "$quoted" > "$next"
  chmod 755 "$next"
  if [ -L "$wrapper" ] || ! cmp -s "$next" "$wrapper"; then
    mv -f "$next" "$wrapper"
  else
    rm -f "$next"
  fi
fi
case ":$PATH:" in
  *":$bin:"*) ;;
  *) echo "Warning: $bin is not on your PATH, so Claude Code can't find typescript-language-server there. Add it to PATH (for example in your shell profile) and restart Claude Code." >&2 ;;
esac

# A plugin installed for the user, from any marketplace, is already available
# here, and installing it again from another marketplace fails. If the list
# can't be read, the plugin is installed as usual.
user_plugin() {
  { claude plugin list --json 2>/dev/null || true; } | bun -e '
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
