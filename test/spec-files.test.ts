// SPDX-License-Identifier: Apache-2.0
// The spec-gap-audit skill and the spec-auditor agent (GUARD-016), and the workflow agents (GUARD-034).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { root } from "./helpers/repo.ts";

/** The front matter of a Markdown file as `key: value` pairs, and the text after it. */
function split(file: string): { meta: Record<string, string>; body: string } {
  const lines = readFileSync(join(root, file), "utf8").split("\n");
  expect(lines[0], file).toBe("---");
  const end = lines.indexOf("---", 1);
  expect(end, file).toBeGreaterThan(0);
  const meta: Record<string, string> = {};
  for (const l of lines.slice(1, end)) {
    const colon = l.indexOf(":");
    meta[l.slice(0, colon)] = l.slice(colon + 1).trim();
  }
  return { meta, body: lines.slice(end + 1).join("\n") };
}

const SKILL = "skills/spec-gap-audit/SKILL.md";
const AGENT = "agents/spec-auditor.md";

describe("the skill [GUARD-016]", () => {
  const { meta, body } = split(SKILL);

  it("[GUARD-016] has the name, the description and the allowed tools", () => {
    expect(Object.keys(meta).sort()).toEqual([
      "allowed-tools",
      "description",
      "name",
    ]);
    expect(meta["name"]).toBe("spec-gap-audit");
    expect(meta["allowed-tools"]).toBe(
      "Read Grep Glob Bash(git diff *) Bash(git log *) Bash(git status *) Bash(git show *) Bash(git ls-files *) Bash(bun run spec:check) Bash(bun run spec:check *)",
    );
    for (const part of [
      "Audit the current branch for gaps",
      "docs/specs",
      "the code and tests",
      "before finishing any feature or bug fix",
      "before opening a PR",
      "whether specs and code agree",
    ]) {
      expect(meta["description"], part).toContain(part);
    }
  });

  it("[GUARD-016] runs the check as `bun run spec:check` and the git diffs against origin/main", () => {
    expect(body).toContain("`bun run spec:check`");
    expect(body).toContain("git diff --stat origin/main...HEAD");
    expect(body).toContain("git diff origin/main...HEAD");
    expect(body).toContain("`git status`");
  });

  it("[GUARD-016] names the gap types, the report columns and both verdicts", () => {
    for (const t of [
      "Unspecced behavior",
      "Spec drift",
      "Untested requirement",
      "Cited, not checked",
      "Mis-tagged citation",
      "Orphan spec change",
      "Stale ID",
      "Broken reference",
      "Design doc mismatch",
    ])
      expect(body, t).toContain(`**${t}:**`);
    expect(body).toContain(
      "Gap type | Severity (Critical, Important or Minor) | File:line | ID | Evidence | Suggested fix",
    );
    expect(body).toContain("**IN SYNC**");
    expect(body).toContain("**GAPS FOUND (n)**, with the counts by severity");
    expect(body).toContain("The table may be long");
    expect(body).toContain("Don't edit files during the audit");
    expect(body).toContain(
      "Return the report as text unless the caller names an output path.",
    );
  });

  it("[GUARD-016] compares the citing tests' assertions with each requirement's facts, with the split-parent rule", () => {
    expect(body).toContain(
      "compare their assertions with the requirement's distinct facts",
    );
    expect(body).toContain(
      "an index parent (a table or one-line summary) keeps at least one citing test, and its children's facts are cited by the child ID, not the parent",
    );
  });

  it("[GUARD-016] has a full-audit mode, a docs-and-tests mapping, a check of IDs in code comments, and a keyword probe of the whole test directory", () => {
    expect(body).toContain(
      "**Base ref:** when the caller gives one, use it in place of `origin/main`.",
    );
    expect(body).toContain(
      "**Full audit:** when the caller asks for the whole spec, or there is no diff",
    );
    expect(body).toContain(
      "skip this step and step 3 and go from every requirement to its tests (step 4)",
    );
    expect(body).toContain(
      "For a change to docs or tests only, map each changed requirement to its citing tests to their assertions",
    );
    expect(body).toContain(
      "**Check citations in code.** `spec:check` counts a bracketed `[ID]` anywhere in a test file, including comments and `describe` titles, as a citation, and reads no source file or bare ID. Grep for requirement IDs in source comments, test file headers and `describe` titles",
    );
    expect(body).toContain("doesn't state the cited fact (step 6)");
    expect(body).toContain(
      "Probe each fact by keyword across the whole test directory",
    );
    expect(body).toContain("don't trust describe-level tags");
  });

  it("[GUARD-016] checks that each cross-repo reference's target states the cited fact, and names the spec file the host names", () => {
    expect(body).toContain(
      "read the target requirement and confirm it states the cited fact; follow an index parent to its children",
    );
    expect(body).toContain(
      "`docs/specs/*.md`, or the spec file the host names (guard-git: `docs/spec.md`)",
    );
  });
});

describe("the agent [GUARD-016]", () => {
  const { meta, body } = split(AGENT);

  it("[GUARD-016] has the name, a read-only description, the tools, the model and the preloaded skill", () => {
    expect(Object.keys(meta).sort()).toEqual([
      "description",
      "model",
      "name",
      "skills",
      "tools",
    ]);
    expect(meta["name"]).toBe("spec-auditor");
    expect(meta["tools"]).toBe("Read, Grep, Glob, Bash");
    expect(meta["model"]).toBe("sonnet");
    expect(meta["skills"]).toBe("spec-gap-audit");
    expect(meta["description"]).toMatch(
      /^Read-only auditor .*docs\/specs.*Use proactively after implementing a feature or bug fix and before opening a PR\.$/,
    );
  });

  it("[GUARD-016] follows the skill by name, reads docs/specs/README.md, never edits, and limits Bash", () => {
    expect(body).toContain("Follow the `spec-gap-audit` skill");
    expect(body).not.toContain("SKILL.md");
    expect(body).toContain("Read `docs/specs/README.md` first");
    expect(body).toContain("You never edit files.");
    expect(body).toContain(
      "`git diff`, `git log`, `git status`, `git show`, `git ls-files` and `bun run spec:check`",
    );
    expect(body).toContain(
      "or the spec file the host names (guard-git: `docs/spec.md`)",
    );
    expect(body).toContain(
      "Return the report as text unless the caller names an output path.",
    );
    expect(body).toContain("the file and line");
    expect(body).toContain("proposed spec wording, in the bullet format");
    expect(body).toContain(
      "**IN SYNC** or **GAPS FOUND (n)**, with the counts by severity",
    );
    expect(body).toContain("its severity: Critical, Important or Minor");
    expect(body).toContain(
      "including its base-ref handling and its full-audit mode",
    );
  });
});

describe("both files [GUARD-016]", () => {
  it.each([SKILL, AGENT])(
    "[GUARD-016] %s names no .claude/ path and no scripts/spec-check.mjs",
    (file) => {
      const text = readFileSync(join(root, file), "utf8");
      expect(text).not.toContain(".claude/");
      expect(text).not.toContain("spec-check.mjs");
      expect(text).toContain("bun run spec:check");
    },
  );
});

const READ_ONLY_TOOLS = "Read, Grep, Glob, Bash, Write";
const REVIEW_TOOLS = "Read, Grep, Glob, LSP, Bash, Write";
const BASE_KEYS = [
  "name",
  "description",
  "model",
  "maxTurns",
  "effort",
  "color",
];
const CACHE_KEYS = ["experimental", "  cacheTtl"];
const REPORT_ONLY = "Write your report only to the report file you are given.";
const WORKFLOW_AGENTS = [
  {
    name: "corpus-runner",
    keys: ["tools", "autoCompactWindow", "omitClaudeMd"],
    job: "Runs extraction, corpus, PDF and test commands",
    model: "sonnet",
    effort: "low",
    maxTurns: "120",
    tools: READ_ONLY_TOOLS,
    rules: [
      "you never edit code",
      "Write details to the report file you are given.",
      "Never commit `raw/`",
      "Never scan Starfinder PDFs in a Supplement folder.",
      "For Society scenarios, extract only pages with a Chronicle Code.",
    ],
  },
  {
    name: "fix-wave",
    keys: ["autoCompactWindow"],
    job: "Fixes one group of related review findings",
    model: "sonnet",
    effort: "medium",
    maxTurns: "80",
    rules: [
      "Don't dispatch subagents",
      "Never push",
      "Add a failing test before each behavior fix",
    ],
  },
  {
    name: "implementer",
    keys: ["disallowedTools", "autoCompactWindow"],
    job: "Implements one planned task",
    model: "sonnet",
    effort: "medium",
    maxTurns: "90",
    disallowedTools: "Agent",
    rules: [
      "Don't dispatch subagents",
      "Never push",
      "Write a failing test before each behavior change",
    ],
  },
  {
    name: "reviewer",
    keys: ["tools", ...CACHE_KEYS],
    job: "whole-branch, plan and design reviews",
    model: "opus",
    effort: "high",
    maxTurns: "60",
    tools: REVIEW_TOOLS,
    rules: [
      REPORT_ONLY,
      "you never edit code",
      "Report only findings backed by evidence",
    ],
  },
  {
    name: "rules-reviewer",
    keys: ["tools", ...CACHE_KEYS],
    job: "checks a design or document against the rulebooks",
    model: "sonnet",
    effort: "high",
    maxTurns: "60",
    tools: READ_ONLY_TOOLS,
    rules: [
      REPORT_ONLY,
      "you never edit the document",
      "Report only findings backed by that evidence",
      "Never open Starfinder PDFs in a Supplement folder, and use only Chronicle pages from Society scenarios.",
    ],
  },
  {
    name: "task-reviewer",
    keys: ["tools", ...CACHE_KEYS],
    job: "a single task's diff",
    model: "sonnet",
    effort: "medium",
    maxTurns: "60",
    tools: REVIEW_TOOLS,
    rules: [
      REPORT_ONLY,
      "you never edit code",
      "Report only findings backed by evidence",
    ],
  },
];

describe("the workflow agents [GUARD-034]", () => {
  it("[GUARD-034] agents/ holds exactly the spec-auditor and the workflow agents", () => {
    expect(readdirSync(join(root, "agents")).sort()).toEqual(
      ["spec-auditor", ...WORKFLOW_AGENTS.map((a) => a.name)]
        .map((n) => `${n}.md`)
        .sort(),
    );
  });

  it.each(WORKFLOW_AGENTS)(
    "[GUARD-034] $name has its front matter and rules, and names no .claude/ or home path",
    (agent) => {
      const file = `agents/${agent.name}.md`;
      const { meta, body } = split(file);
      expect(meta["name"]).toBe(agent.name);
      expect(Object.keys(meta).sort()).toEqual(
        [...BASE_KEYS, ...agent.keys].sort(),
      );
      expect(meta["description"]).toContain(agent.job);
      expect(meta["model"]).toBe(agent.model);
      expect(meta["effort"]).toBe(agent.effort);
      expect(meta["maxTurns"]).toBe(agent.maxTurns);
      expect(meta["tools"]).toBe(agent.tools);
      expect(meta["disallowedTools"]).toBe(agent.disallowedTools);
      for (const rule of agent.rules) expect(body, rule).toContain(rule);
      const last = body.trimEnd().split("\n").at(-1);
      expect(last).toMatch(/^- Reply with .*report file/);
      if (meta["omitClaudeMd"] !== undefined)
        expect(meta["omitClaudeMd"]).toBe("true");
      if (meta["  cacheTtl"] !== undefined)
        expect(meta["  cacheTtl"]).toBe("1h");
      const text = readFileSync(join(root, file), "utf8");
      expect(text).not.toContain(".claude/");
      expect(text).not.toMatch(/\/Users\/|\/home\/|~\/|\$HOME/);
    },
  );
});
