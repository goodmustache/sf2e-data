// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook: globs, readers, ignore rules, interpreters and read-only git subcommands.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { removeTempDirs } from "./helpers/temp.ts";
import {
  spawnHook,
  blocked,
  allowed,
  SAME_INPUT,
  hooked,
} from "./helpers/hook.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

describe("[GUARD-020] guard-git hook: globs that can't name a protected file", () => {
  const project = hooked();

  it.each([
    "git add packages/ruleset/*; git commit -m x",
    "git add packages/*/src; git commit -m x",
    "git add -- *; git commit -m x",
    "rm -rf dist/*; git commit -m x",
    "mv tmp/* docs/; git add docs; git commit -m x",
    "prettier --write src/*; git add -A; git commit -m x",
    "for d in packages/*; do echo $d; done; git commit -m x",
    "bun test packages/*; git commit -m x",
    "echo *; git commit -m x",
    "rm -rf dist/*/x[0-9]; git commit -m x",
    "rm -rf Packages/*; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "rm -rf *; git commit -m x",
    "rm -rf ./*; git commit -m x",
    "rm -rf ../*; git commit -m x",
    "rm -rf dist/../*; git commit -m x",
    "rm -rf ~/.git*; git commit -m x",
    "rm -rf /x/.git*; git commit -m x",
    "rm -rf scripts/*; git commit -m x",
    "rm -rf guard-git/*; git commit -m x",
    "rm -rf GUARD-GIT/*; git commit -m x",
    "rm -rf .git/*; git commit -m x",
    "rm -rf */log.mjs; git commit -m x",
    "rm -rf *//cli.mjs; git commit -m x",
    "chmod -x */*hooks/pre-*; git commit -m x",
    "chmod -x ./*/*hooks/pre-*; git commit -m x",
    "git checkout -- *; git commit -m x",
  ])("blocks %j: a glob that can match a protected name", (command) => {
    expect(spawnHook(command, { project })).toMatchObject({ status: 2 });
  });
});

describe("[GUARD-021] guard-git hook: readers, harmless git commands, hook scripts that run, and sourced files", () => {
  const project = hooked();

  it.each([
    "git log --oneline -- guard-git/; git commit -m x",
    "git diff --stat -- guard-git; git commit -m x",
    "git status guard-git; git commit -m x",
    "git show --stat HEAD -- guard-git; git commit -m x",
    "git add guard-git/guard-git.mjs && git commit -m x",
    "sed -n 1,20p guard-git/guard-git.mjs; git commit -m x",
    "sed -n '/foo/p' guard-git/guard-git.mjs; git commit -m x",
    "sed -n '$p' guard-git/guard-git.mjs; git commit -m x",
    "sed -n 2,4!p guard-git/guard-git.mjs; git commit -m x",
    "sed -s -n 1p guard-git/guard-git.mjs; git commit -m x",
    "jq . guard-git/package.json; git commit -m x",
    "bat guard-git/guard-git.mjs; git commit -m x",
    "bun scripts/repo-guard.mjs --staged && git commit -m x",
    "node guard-git/guard-git.mjs && git commit -m x",
    "bash githooks/pre-commit && git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "git diff --output=guard-git/x; git commit -m x",
    "git log --output guard-git/x; git commit -m x",
    "sed -i '' s/a/b/ guard-git/guard-git.mjs; git commit -m x",
    "sed -i.bak s/a/b/ guard-git/guard-git.mjs; git commit -m x",
    "sed --in-place s/a/b/ guard-git/guard-git.mjs; git commit -m x",
    "sed -n w guard-git/x guard-git/guard-git.mjs; git commit -m x",
    "sed -n '1w guard-git/x' guard-git/guard-git.mjs; git commit -m x",
    "sed s/a/b/w guard-git/guard-git.mjs; git commit -m x",
    "sed '1e rm x' guard-git/guard-git.mjs; git commit -m x",
    "sed -e p guard-git/guard-git.mjs; git commit -m x",
    "sed -f s.sed guard-git/guard-git.mjs; git commit -m x",
    "sed -n $S guard-git/guard-git.mjs; git commit -m x",
    "bat --pager 'rm x' guard-git/guard-git.mjs; git commit -m x",
    "jq . x > guard-git/package.json; git commit -m x",
    "bun scripts/repo-guard.mjs > guard-git/guard-git.mjs; git commit -m x",
    "FOO=1 bun guard-git/guard-git.mjs; git commit -m x",
    "bun $X guard-git/guard-git.mjs; git commit -m x",
    "source .env; git commit -m x",
    ". ./x; git commit -m x",
    "source ./env.sh && git commit -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });
});

describe("[GUARD-020] guard-git hook: a glob in a loop's list", () => {
  const project = hooked();

  it.each([
    "count=0; for f in *; do count=$((count+1)); done; git commit -m x",
    "for f in *; do echo $f; done; git commit -m x",
    "for d in */; do ls $d; done; git commit -m x",
    "for f in *; do :; done; git commit -m x",
    "select f in *; do echo $f; break; done; git commit -m x",
    "for f in *; do echo $f >&2; done; git commit -m x",
    "for f in *; do echo $f > /dev/null; done; git commit -m x",
    "for f in *; do grep x < $f; done; git commit -m x",
    "npm test >> log.txt 2>&1; git commit -m x",
    "for f (*) { echo $f }; git commit -m x",
    "foreach f (*) echo $f; end; git commit -m x",
    "for f in *; do case $f in *.md) echo $f;; esac; done; git commit -m x",
    "for f in *; do printf '%s\\n' \"$f\"; done; git commit -m x",
    "for f in */; do du -sh $f; done; git commit -m x",
    "for f in *; do echo $f; done; for g in *; do echo $g; done; git commit -m x",
    "! for f in *; do echo $f; done; git status",
    "! for f in *; do echo $f; done; git commit -m x",
    "for f in *; do echo $f; done; end; git status",
    "for f in *; do echo $f; done; bun test && git commit -m x",
    "for f (*) { echo $f }; bun test && git commit -m x",
    "foreach f (*) echo $f; end; bun test && git commit -m x",
    "for f in *; do echo $f; done; rm -rf $foo; git commit -m x",
  ])("allows %j", (command) => {
    // Kills counting a glob among a loop's values as a word that names the hooks.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "for f in *; do rm -rf $f; done; git commit -m x",
    'for f in *; do rm -rf "$f"; done; git commit -m x',
    "for f in *; do mv $f x; done; git commit -m x",
    "for f in *; do chmod -x $f; done; git commit -m x",
    "for f in scripts/*.mjs; do grep -v foo $f > $f; done; git commit -am x",
    "for f in scripts/*.mjs; do jq . $f > $f; done; git commit -am x",
    "for f in scripts/*.mjs; do cat $f > $f; done; git commit -am x",
    "for f in scripts/*.mjs; do > $f; done; git commit -am x",
    "for f in */*; do echo hi > $f; done; git commit -m x",
    'for f in */*/*; do : > "$f"; done; git commit -m x',
    "for f in */*; do echo x >> $f; done; git commit -m x",
    "for f in */*; do x=$f; done; echo > $x; git commit -m x",
    "for f (*) { rm -rf $f }; git commit -m x",
    "foreach f (*) rm -rf $f; end; git commit -m x",
    "for f in *; do for g in a; do echo $g; done; rm -rf $f; done; git commit -m x",
    "for f in *; do printf -v x %s $f; rm -rf $f; done; git commit -m x",
    "for f in *; do echo $f; done; for g in *; do rm -rf $g; done; git commit -m x",
    "for f (*) { for g in a; do echo $g; done; rm -rf $f }; git commit -m x",
    "for f in */*; do echo $f; done; rm -rf $f; git commit -m x",
    "for f in *; do true; done; chmod -x $f; git commit -m x",
    "for f in *; do true; done; echo x > ${f}; git commit -m x",
    'for f (*) { echo "}"; rm $f }; git commit -m x',
    "for f (*) { echo '}'; rm $f }; git commit -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });
});

describe("[GUARD-027] guard-git hook: appending an ignore rule", () => {
  const project = hooked();

  it.each([
    "echo 'dist/' >> .gitignore && git add .gitignore && git commit -m 'chore: ignore dist'",
    "printf '\\n.env.local\\n' >> .gitignore; git add .gitignore; git commit -m x",
    "cat >> .gitignore <<'E'\ndist/\nE\ngit commit -m x",
    "cat >> .gitignore <<< 'dist/'; git commit -m x",
    "echo dist/ >>.gitignore; git commit -m x",
    "echo dist/ >> sub/.gitignore; git commit -m x",
    "git add .gitignore && git commit -m x",
    "git diff .gitignore; git commit -m x",
    "git log -- .gitignore; git commit -m x",
    "git reset .gitignore && git commit -m x",
    "git reset HEAD .gitignore; git commit -m x",
    "git reset --soft HEAD~1 -- .gitignore; git commit -m x",
    "git restore --staged .gitignore && git commit -m x",
    "git restore -S .gitignore && git commit -m x",
    "git annotate .gitignore; git commit -m x",
    'git notes add -m ".gitignore" && git commit -m x',
    "git notes add --message .gitignore && git commit -m x",
    "git notes add -F .gitignore && git commit -m x",
  ])("allows %j", (command) => {
    // Kills counting any write to a .gitignore, though an append of plain rules can only ignore more.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "echo -e '\\ndist/' >> .gitignore; git commit -m x",
    "echo dist/ >> missing-dir/.gitignore; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "printf '\\x21x.pdf\\n' >> .gitignore; git commit -m x",
    "printf '\\041x.pdf\\n' >> .gitignore; git commit -m x",
    "echo -e '\\x21raw/' >> .gitignore; git commit -m x",
    "echo '\\!raw/' >> .gitignore; git commit -m x",
    "printf 'dist\\t\\n' >> .gitignore; git commit -m x",
  ])("blocks %j, which can write a !", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });

  it("reads >>! as an append and >! as a write", () => {
    expect(
      spawnHook("echo dist/ >>! .gitignore; git commit -m x", { project }),
    ).toMatchObject(allowed);
    expect(
      spawnHook("echo dist/ &>>! .gitignore; git commit -m x", { project }),
    ).toMatchObject(allowed);
    expect(
      spawnHook("echo dist/ &>> .gitignore; git commit -m x", { project }),
    ).toMatchObject(allowed);
  });

  describe("a file with no final newline", () => {
    const withIgnore = (text: string) => hooked({ ".gitignore": text });

    it.each([
      [
        "ends with a newline",
        "a\n",
        "echo dist >> .gitignore; git commit -m x",
        allowed,
      ],
      ["is empty", "", "echo dist >> .gitignore; git commit -m x", allowed],
      [
        "ends without one, text starts with a newline",
        "a",
        "printf '\\ndist\\n' >> .gitignore; git commit -m x",
        allowed,
      ],
      [
        "ends without one",
        "a",
        "echo dist >> .gitignore; git commit -m x",
        blocked(SAME_INPUT),
      ],
      [
        "ends without one, named by a path",
        "a",
        "echo dist >> ./.gitignore; git commit -m x",
        blocked(SAME_INPUT),
      ],
    ])("a file that %s", (_name, text, command, expected) => {
      expect(spawnHook(command, { project: withIgnore(text) })).toMatchObject(
        expected,
      );
    });

    it.each([
      ['echo "" >> .gitignore; git commit -m x', allowed],
      ["echo >> .gitignore; git commit -m x", allowed],
      ['echo -n "" >> .gitignore; git commit -m x', allowed],
      ['echo "" "" >> .gitignore; git commit -m x', allowed],
      ['echo " " >> .gitignore; git commit -m x', blocked(SAME_INPUT)],
      ["echo dist >> .gitignore; git commit -m x", blocked(SAME_INPUT)],
    ])("a file that ends without one, an append of %j", (command, expected) => {
      expect(spawnHook(command, { project: withIgnore("a") })).toMatchObject(
        expected,
      );
    });

    it("blocks after a cd, as the file it reaches isn't known", () => {
      const project = withIgnore("a\n");
      mkdirSync(join(project, "sub"));
      writeFileSync(join(project, "sub", ".gitignore"), "a");
      expect(
        spawnHook("cd sub && echo dist >> .gitignore; git commit -m x", {
          project,
        }),
      ).toMatchObject(blocked(SAME_INPUT));
    });
  });

  it.each([
    "echo '!raw/' >> .gitignore; git commit -m x",
    "printf '\\n!*.pdf\\n' >> .gitignore; git commit -m x",
    "echo dist/ > .gitignore; git commit -m x",
    "echo dist/ | tee .gitignore; git commit -m x",
    "echo dist/ | tee -a .gitignore; git commit -m x",
    'echo "$RULE" >> .gitignore; git commit -m x',
    "echo $(cat rules) >> .gitignore; git commit -m x",
    "cat rules >> .gitignore; git commit -m x",
    "cat >> .gitignore <<'E'\n!raw/\nE\ngit commit -m x",
    "cat >> .gitignore <<E\n$RULE\nE\ngit commit -m x",
    "cat >> .gitignore <<< '!raw/'; git commit -m x",
    "sed -i 's/x//' .gitignore; git commit -m x",
    "cp x .gitignore; git commit -m x",
    "echo dist/ >> .gitignore >| .gitignore; git commit -m x",
    "echo '' >! .gitignore; git commit -m x",
    "echo x &>! .gitignore; git commit -m x",
    "echo x &> .gitignore; git commit -m x",
    "echo x &>>! .gitignore; echo y &>! .gitignore; git commit -m x",
    "git rm .gitignore; git commit -m x",
    "git mv .gitignore x; git commit -m x",
    "git checkout HEAD~1 -- .gitignore; git commit -m x",
    "git restore --source=HEAD~1 .gitignore; git commit -m x",
    "git restore .gitignore; git commit -m x",
    "git restore --staged --worktree .gitignore; git commit -m x",
    "git restore -SW .gitignore; git commit -m x",
    "git reset --hard HEAD~1 -- .gitignore; git commit -m x",
    "git reset --merge .gitignore; git commit -m x",
    "git notes add -m x .gitignore; git commit -m x",
    "git checkout -m .gitignore; git commit -m x",
    "git restore -m .gitignore; git commit -m x",
    "git switch -m .gitignore; git commit -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });
});

describe("[GUARD-021] guard-git hook: a script named by an interpreter's string", () => {
  it.each([
    "sh -c 'chmod -x guard-git/githooks/pre-commit'; git commit -m x",
    'bash -c "rm guard-git/githooks/pre-commit"; git commit -m x',
    "bash -lc 'rm guard-git/githooks/pre-commit'; git commit -m x",
    "node -e 'x guard-git/githooks/pre-commit'; git commit -m x",
    "node --eval 'x guard-git/githooks/pre-commit'; git commit -m x",
    "node -p 'x guard-git/githooks/pre-commit'; git commit -m x",
    "bun -e 'x guard-git/githooks/pre-commit'; git commit -m x",
    "sh 'rm guard-git/githooks/pre-commit'; git commit -m x",
  ])("blocks %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(SAME_INPUT),
    );
  });

  it.each([
    "bun scripts/repo-guard.mjs --staged && git commit -m x",
    "bash guard-git/githooks/pre-commit && git commit -m x",
    "node --check guard-git/guard-git.mjs && git commit -m x",
    "node -c guard-git/guard-git.mjs && git commit -m x",
    "bun -c guard-git/guard-git.mjs && git commit -m x",
  ])("allows %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });
});

describe("[GUARD-021] guard-git hook: read-only git subcommands", () => {
  it.each([
    "git ls-files guard-git && git commit -m x",
    "git ls-tree HEAD guard-git && git commit -m x",
    "git blame guard-git/guard-git.mjs && git commit -m x",
    "git rev-parse --show-toplevel guard-git && git commit -m x",
    "git shortlog -sn -- guard-git && git commit -m x",
    "git cat-file -p HEAD:guard-git/githooks/pre-commit && git commit -m x",
    "git grep hooks guard-git && git commit -m x",
  ])("allows %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it.each([
    "git grep -O'rm' hooks guard-git/githooks/pre-commit; git commit -m x",
    "git grep --open-files-in-pager=rm hooks guard-git; git commit -m x",
    "git grep --open-files hooks guard-git; git commit -m x",
  ])("blocks %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(SAME_INPUT),
    );
  });
});
