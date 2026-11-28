#!/usr/bin/env node
// PreToolUse hook (Bash): blocks git operations that would commit source PDFs
// or raw extraction output. See LEGAL.md and CLAUDE.md.
// Exit code 2 blocks the tool call; stderr is shown to Claude.
import { execFileSync } from "node:child_process";

const FORBIDDEN = [/\.pdf$/i, /(^|\/)raw\//];

let input = "";
for await (const chunk of process.stdin) input += chunk;

let command = "";
try {
  command = JSON.parse(input)?.tool_input?.command ?? "";
} catch {
  process.exit(0);
}

if (!/\bgit\b/.test(command)) process.exit(0);

const block = (msg) => {
  process.stderr.write(`Blocked by .claude/hooks/guard-git.mjs: ${msg}\n`);
  process.exit(2);
};

// Forced adds bypass .gitignore, which is our first line of defense.
if (/\bgit\s+add\b[^;&|]*\s(-f|--force)\b/.test(command)) {
  block("`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).");
}

// Explicitly adding a forbidden path.
if (/\bgit\s+add\b/.test(command)) {
  const args = command.split(/\s+/);
  const bad = args.filter((a) => FORBIDDEN.some((re) => re.test(a.replace(/^["']|["']$/g, ""))));
  if (bad.length) block(`source PDFs / raw extraction output must never be committed: ${bad.join(", ")}`);
}

// Committing with forbidden files already staged.
if (/\bgit\s+commit\b/.test(command)) {
  try {
    const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const bad = staged.filter((f) => FORBIDDEN.some((re) => re.test(f)));
    if (bad.length) block(`staged files include forbidden paths: ${bad.join(", ")}. Unstage them first.`);
  } catch {
    // Not a git repo or git unavailable; nothing to check.
  }
}

process.exit(0);
