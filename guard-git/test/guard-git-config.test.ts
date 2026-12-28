// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook: git config, aliases, safe `-c` keys and option-like commit messages.
import { afterAll, describe, expect, it, vi } from "vitest";
import { removeTempDirs } from "./helpers/temp.ts";
import {
  spawnHook,
  blocked,
  allowed,
  NO_VERIFY,
  HOOKS_PATH,
  CONFIG,
  ENVIRONMENT,
  UNSET,
  SAME_INPUT,
  git,
  repo,
  hooked,
} from "./helpers/hook.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

describe("[GUARD-018] [GUARD-019] guard-git hook: git config reads, safe keys, editors and pagers", () => {
  const project = hooked();

  it.each([
    // Options that only pick a type, a default or a format make a read.
    "git config --type bool core.bare; git commit -m x",
    "git config --type=bool core.bare; git commit -m x",
    "git config --default x core.y; git commit -m x",
    "git config --fixed-value core.y; git commit -m x",
    "git config --bool-or-int core.y; git commit -m x",
    "git config --expiry-date core.y; git commit -m x",
    "git config -zl; git commit -m x",
    "git config -z -l; git commit -m x",
    "git config --null --name-only core.y; git commit -m x",
    "git config --file x.cfg --type=int core.y; git commit -m x",
    // A read of a config file doesn't name it as a change.
    "git config -f ~/.gitconfig -l; git commit -m x",
    "git config --file ~/.gitconfig --get user.name; git commit -m x",
    "git config --global -l --show-origin; git commit -m x",
    // A write of a safe key changes nothing the hooks check.
    'git config user.email "a@b.c" && git commit -m x',
    "git config user.name x && git commit -m x",
    "git config --global core.editor vim && git commit -m x",
    "git config --unset user.signingkey; git commit -m x",
    "git config --local --add user.name x; git commit -m x",
    "git config set user.name x; git commit -m x",
    "git config unset user.name; git commit -m x",
    "git config --global pull.rebase true; git commit -m x",
    "git config -f ~/.gitconfig user.email a@b.c; git commit -m x",
    "git config USER.Email a@b.c; git commit -m x",
    // -c with an editor or an identity only chooses one.
    "git -c sequence.editor=: rebase -i --autosquash main",
    "git -c core.editor=vim commit -m x",
    "git -c user.name=a -c user.email=b@c.d commit -m x",
    "git -ccore.editor=vim commit -m x",
    "git -c sequence.editor=: log; git commit -m x",
    // A pager of cat or less, or none, on a command that makes no commit.
    "GIT_PAGER=cat git log -3; git commit -m x",
    "PAGER=cat git log; git commit -m x",
    "GIT_PAGER=less git diff; git commit -m x",
    "GIT_PAGER= git log; git commit -m x",
    "env GIT_PAGER=cat git show HEAD; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    ["git config core.hooksPath x; git commit -m x", HOOKS_PATH],
    ["git config core.fsmonitor x; git commit -m x", SAME_INPUT],
    ["git config core.sshCommand x; git commit -m x", SAME_INPUT],
    ["git config --global core.pager x; git commit -m x", SAME_INPUT],
    ["git config pager.log x; git commit -m x", SAME_INPUT],
    ["git config sequence.editor x; git commit -m x", SAME_INPUT],
    ["git config diff.external x; git commit -m x", SAME_INPUT],
    ["git config filter.a.clean x; git commit -m x", SAME_INPUT],
    ["git config gpg.program x; git commit -m x", SAME_INPUT],
    ["git config credential.helper x; git commit -m x", SAME_INPUT],
    ["git config core.askpass x; git commit -m x", SAME_INPUT],
    ["git config core.worktree x; git commit -m x", SAME_INPUT],
    ["git config core.bare true; git commit -m x", SAME_INPUT],
    ["git config alias.ci commit; git commit -m x", SAME_INPUT],
    ["git config include.path x; git commit -m x", SAME_INPUT],
    ["git config includeIf.gitdir:/x.path y; git commit -m x", SAME_INPUT],
    ["git config web.cmd x; git commit -m x", SAME_INPUT],
    ["git config web.command x; git commit -m x", SAME_INPUT],
    ["git config core.unknownkey x; git commit -m x", SAME_INPUT],
    ["git config user.email $(echo x); git commit -m x", SAME_INPUT],
    ["git config $K x; git commit -m x", SAME_INPUT],
    ["git config --edit; git commit -m x", SAME_INPUT],
    ["git config --type bool core.bare true; git commit -m x", SAME_INPUT],
    ["git config --type bool -- core.bare true; git commit -m x", SAME_INPUT],
    ["git config --global --remove-section user; git commit -m x", SAME_INPUT],
    ["git -c core.pager=x commit -m x", CONFIG],
    ["git -c user.name=a -c core.fsmonitor=x commit -m x", CONFIG],
    ["git -c sequence.editor=x -c alias.y=z rebase -i main", CONFIG],
    ["git -c user.name=$(echo a) commit -m x", CONFIG],
    ["git --config-env=user.name=X commit -m x", CONFIG],
    ["git -c core.pager=x log; git commit -m x", SAME_INPUT],
    ["GIT_PAGER=cat git commit -m x", ENVIRONMENT],
    ["GIT_PAGER=cat git rebase -i main", ENVIRONMENT],
    ["PAGER=cat; git commit -m x", SAME_INPUT],
    ["GIT_PAGER='cat -n' git log; git commit -m x", SAME_INPUT],
    ["PAGER=less$X git log; git commit -m x", SAME_INPUT],
    ["GIT_PAGER=cat GIT_DIR=x git log; git commit -m x", SAME_INPUT],
    ["GIT_PAGER=cat HOME=/tmp git log; git commit -m x", SAME_INPUT],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });
});

describe("[GUARD-017] [GUARD-006] guard-git hook: aliases of git commands", () => {
  const alias = (name: string, value: string) => {
    const project = repo();
    git(project, "config", `alias.${name}`, value);
    return project;
  };

  it.each([
    ["ci", "commit", "git ci -m x"],
    ["ci", "commit -v", "git ci -m x"],
    ["ci", "commit", "git CI -m x"],
    ["save", "ci", "git save -m x"],
    ["sw", "!git switch", "git sw main"],
    ["go", "!sh -c 'git commit -m x'", "git go"],
    ["rb", "-c x=y rebase", "git rb main"],
    ["a", "b", "git a"],
  ])("blocks alias %s = %j: %s", (name, value, command) => {
    const project = alias(name, value);
    if (name === "save") git(project, "config", "alias.ci", "commit");
    if (name === "a") git(project, "config", "alias.b", "a");
    expect(spawnHook(command, { project })).toMatchObject(blocked(UNSET));
  });

  it("blocks an alias given by -c", () => {
    expect(
      spawnHook("git -c alias.ci=commit ci -m x", { project: repo() }),
    ).toMatchObject(blocked(CONFIG));
  });

  it.each([
    ["st", "status -s", "git st"],
    ["lg", "log --oneline", "git lg"],
    ["co", "log", "git co"],
  ])("allows alias %s = %j: %s", (name, value, command) => {
    expect(spawnHook(command, { project: alias(name, value) })).toMatchObject(
      allowed,
    );
  });

  it("ignores an alias for a git command, which git doesn't use", () => {
    expect(
      spawnHook("git log", { project: alias("log", "commit") }),
    ).toMatchObject(allowed);
  });

  it("allows an alias of a command that makes commits once the hooks are set", () => {
    const project = hooked();
    git(project, "config", "alias.ci", "commit");
    expect(spawnHook("git ci -m x", { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-019] guard-git hook: git config options after the first name", () => {
  const project = hooked();

  it.each([
    "--global",
    "--show-origin",
    "--local",
    "--bool",
    "-z",
    "--name-only",
    "--path",
    "--type=path",
    "--system",
    "--null",
  ])("blocks core.hooksPath followed by %s", (option) => {
    // Kills honouring a read option anywhere in the words: git takes it as the value.
    expect(
      spawnHook(`git config core.hooksPath ${option}`, { project }),
    ).toMatchObject(blocked(HOOKS_PATH));
    expect(
      spawnHook(`git config --global core.hooksPath ${option}`, { project }),
    ).toMatchObject(blocked(HOOKS_PATH));
  });

  it.each([
    ["git config core.q --global; git commit -m x", SAME_INPUT],
    ["git config core.q --type bool; git commit -m x", SAME_INPUT],
    ["git config --global core.q --type bool; git commit -m x", SAME_INPUT],
    ["git config core.q --show-origin; git commit -m x", SAME_INPUT],
    ["git config --global core.hooksPath --type bool", HOOKS_PATH],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    "git config --get user.name; git commit -m x",
    "git config --global --get-regexp alias; git commit -m x",
    "git config --type bool core.bare; git commit -m x",
    "git config -f ~/.gitconfig -l; git commit -m x",
    "git config user.email a@b.c; git commit -m x",
    "git config user.email --global; git commit -m x", // a safe key with a literal value
    "git config --global core.editor vim; git commit -m x",
    "git config --unset user.signingkey; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-017] guard-git hook: the words of an alias", () => {
  const aliased = (name: string, value: string) => {
    const project = hooked();
    git(project, "config", `alias.${name}`, value);
    return project;
  };

  it.each([
    ["cnv", "commit --no-verify", "git cnv -m x", NO_VERIFY],
    ["nv", "commit -n", "git nv -m x", NO_VERIFY],
    ["nv", "commit -nm y", "git nv", NO_VERIFY],
    ["quiet", "commit --no-v", "git quiet -m x", NO_VERIFY],
    ["a", "b --no-verify", "git a -m x", NO_VERIFY],
    ["unhook", "config --unset core.hooksPath", "git unhook", HOOKS_PATH],
    ["unhook", "config core.hooksPath /dev/null", "git unhook", HOOKS_PATH],
    [
      "fadd",
      "add -f",
      "git fadd -A",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    [
      "fadd",
      "add --force",
      "git fadd x",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["sk", "!git commit --no-verify", "git sk -m x", NO_VERIFY],
    ["sk", "!git commit -n -m x", "git sk", NO_VERIFY],
    ["sk", "!git config core.hooksPath /dev/null", "git sk", HOOKS_PATH],
    [
      "sk",
      "!git add -f x",
      "git sk",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["q", 'commit "--no-verify"', "git q", NO_VERIFY],
    ["sh12", "!git ci -n", "git sh12", NO_VERIFY],
    ["sh12", "!git add x && git ci -n", "git sh12", NO_VERIFY],
    [
      "sh14",
      "!git add -f x && git push",
      "git sh14",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    [
      "sh14",
      "!git add x; git stage --force y",
      "git sh14",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["q1", '!git commit -m "wip; save" --no-verify', "git q1", NO_VERIFY],
    ["q2", '!git commit -m "a|b" -n', "git q2", NO_VERIFY],
    [
      "q3",
      '!git add -A "x;y" -f',
      "git q3",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["q9", '!git commit -m "x" \\\n -n', "git q9", NO_VERIFY],
    ["q10", "!git commit -m 'a && b' -n", "git q10", NO_VERIFY],
    ["sub1", '!git commit -m "wip $(date)" --no-verify', "git sub1", NO_VERIFY],
    ["sub2", '!git commit -m "`date`" -n', "git sub2", NO_VERIFY],
    [
      "sub4",
      '!git commit -m "$(git log -1 --format=%s)" --amend -n',
      "git sub4",
      NO_VERIFY,
    ],
    [
      "sub3",
      "!git add $(git ls-files -m) -f",
      "git sub3",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
  ])("blocks alias %s = %j: %s", (name, value, command, message) => {
    const project_ = aliased(name, value);
    if (name === "a") git(project_, "config", "alias.b", "commit");
    expect(spawnHook(command, { project: project_ })).toMatchObject(
      blocked(message),
    );
  });

  it.each([
    ["ci", "commit -v", "git ci -m x"],
    ["ci", 'commit -m "a b"', "git ci"],
    ["lg", "log --oneline -n 5", "git lg"],
    ["sk", "!git log --oneline", "git sk"],
    ["st", "status -s", "git st"],
    ["sh13", "!git add -A && git commit -m wip && git push -f", "git sh13"],
    ["sh13", "!git add -A | git commit -m wip || git push --force", "git sh13"],
    ["sh15", "!git commit -m wip && git log -n 3", "git sh15"],
    ["q4", '!git commit -m "a; -n"', "git q4"],
    ["q5", '!git add -A "x;y -f" && git push', "git q5"],
    ["cm", "commit -m", "git cm -n"],
  ])("allows alias %s = %j: %s", (name, value, command) => {
    expect(spawnHook(command, { project: aliased(name, value) })).toMatchObject(
      allowed,
    );
  });

  it("reads the alias a shell alias runs", () => {
    const project = aliased("sh18", "!git cm -n");
    git(project, "config", "alias.cm", "commit -m");
    expect(spawnHook("git sh18", { project })).toMatchObject(allowed);
    expect(spawnHook("git cm -n", { project })).toMatchObject(allowed);
    git(project, "config", "alias.sh19", "!git fa x");
    git(project, "config", "alias.fa", "add -f");
    expect(spawnHook("git sh19", { project })).toMatchObject(
      blocked(
        "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
      ),
    );
    git(project, "config", "alias.sh20", "!git cn -m x");
    git(project, "config", "alias.cn", "commit -n");
    expect(spawnHook("git sh20", { project })).toMatchObject(
      blocked(NO_VERIFY),
    );
  });

  it("puts the words of a chain of aliases before the command's own", () => {
    const project = aliased("outer", "inner -m y");
    git(project, "config", "alias.inner", "commit --no-verify");
    expect(spawnHook("git outer", { project })).toMatchObject(
      blocked(NO_VERIFY),
    );
  });
});

describe("[GUARD-018] guard-git hook: a commit message that looks like an option", () => {
  it.each([
    "git commit -m -n",
    "git commit -am -n",
    "git commit --message -n",
    "git commit -m -n --amend",
  ])("allows %s", (command) => {
    // Kills reading the value of -m or --message as an option of its own.
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it.each([
    "git commit -m x -n",
    "git commit -m -n -n",
    "git commit -nm x",
    "git commit --message x --no-verify",
  ])("blocks %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(NO_VERIFY),
    );
  });
});

describe("[GUARD-018] guard-git hook: -c with a safe config key", () => {
  it.each([
    "git -c commit.gpgsign=false commit -m x",
    "git -c tag.gpgsign=false tag -a v1 -m x",
    "git -c core.autocrlf=false commit -m x",
    "git -c push.default=current commit -m x",
  ])("allows %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it.each([
    ["user.name", "a"],
    ["user.signingkey", "k"],
    ["core.editor", "vim"],
    ["core.autocrlf", "false"],
    ["core.filemode", "false"],
    ["core.ignorecase", "true"],
    ["core.quotepath", "false"],
    ["init.defaultBranch", "main"],
    ["pull.rebase", "true"],
    ["pull.ff", "only"],
    ["push.default", "current"],
    ["push.autoSetupRemote", "true"],
    ["color.ui", "never"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ])("allows every safe key: -c %s and a write of it", (key, value) => {
    expect(
      spawnHook(`git -c ${key}=${value} commit -m x`, { project: hooked() }),
      `-c ${key}`,
    ).toMatchObject(allowed);
    expect(
      spawnHook(`git config ${key} ${value}; git commit -m x`, {
        project: hooked(),
      }),
      `config ${key}`,
    ).toMatchObject(allowed);
  });

  it.each([
    "core.fsmonitor",
    "init.templateDir",
    "pull.rebasex",
    "color.uix",
    "core.autocrlfx",
    "users.name",
  ])("blocks -c %s, which is not a safe key", (key) => {
    expect(
      spawnHook(`git -c ${key}=x commit -m x`, { project: hooked() }),
    ).toMatchObject(blocked(CONFIG));
  });

  it.each([
    ["git -c core.hooksPath=/dev/null commit -m x", HOOKS_PATH],
    ["git -c commit.gpgsign=$X commit -m x", CONFIG],
    ["git -c core.pager=x log; git commit -m x", SAME_INPUT],
  ])("blocks %s", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(message),
    );
  });
});
