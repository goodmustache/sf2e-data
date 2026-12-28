// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook: shell syntax before and around a git command, redirections, heredocs and brace expansion.
import { afterAll, describe, expect, it, vi } from "vitest";
import { removeTempDirs } from "./helpers/temp.ts";
import {
  spawnHook,
  blocked,
  allowed,
  FORCE,
  paths,
  NO_VERIFY,
  CONFIG,
  ENVIRONMENT,
  UNPARSABLE,
  SAME_INPUT,
  SHIFTS,
  hooked,
} from "./helpers/hook.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

describe("[GUARD-024] [GUARD-025] guard-git hook: shell syntax before a command, and words it can't read", () => {
  it.each<[string, string]>([
    // Each row kills skipping the reserved word, grouping token or prefix it starts with.
    ["{ git commit -n -m x; }", NO_VERIFY],
    ["if true; then git commit -n -m x; fi", NO_VERIFY],
    ["if git commit -n -m x; then :; fi", NO_VERIFY],
    ["! git commit --no-verify -m x", NO_VERIFY],
    ["then git add -f a.pdf", FORCE],
    ["if false; then :; elif git add -f a.pdf; then :; fi", FORCE],
    ["if false; then :; else git add -f a.pdf; fi", FORCE],
    ["while git add -f a.pdf; do :; done", FORCE],
    ["until git add -f a.pdf; do :; done", FORCE],
    ["for x in a; do git add -f a.pdf; done", FORCE],
    ["select x in a; do git add -f a.pdf; done", FORCE],
    ["time -p git add -f a.pdf", FORCE],
    ["! time git add -f a.pdf", FORCE], // reserved words and wrappers in either order
    ["case x in (x) git add -f a.pdf;; esac", FORCE], // a pattern's `(` is not a substitution
    ["f() { git add -f a.pdf; }; f", FORCE], // a function definition's `()`
    ["function f { git add -f a.pdf; }; f", FORCE], // `function` and its name
    ["function f() { git add -f a.pdf; }; f", FORCE],
    ["coproc git add -f a.pdf", FORCE],
    ["coproc { git add -f a.pdf; }", FORCE],
    ["coproc c { git add -f a.pdf; }", FORCE], // coproc's name
    ["exec -a name git add -f a.pdf", FORCE], // exec's -a value ends the wrapper walk
    ["builtin command git add -f a.pdf", FORCE],
    ["git add <(true) -f x", FORCE], // a process substitution sits inside its command
    ["git add $((1)) -f x", FORCE], // the same, for arithmetic
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(message),
    );
  });

  it.each([
    // Each row kills a tokenizer that reads the quoting or expansion literally.
    "git commit $'--no-verify' -m x",
    'git commit $"--no-verify" -m x',
    "git add $'--force' x",
    "git config core.hooks$'P'ath /tmp && git commit -m x",
    "git commit --no-verif? -m x",
    "git commit -[n] -m x",
    "git commit --no-v* -m x",
    // zsh flag groups are unreadable outside a for list, quoted or not.
    'git -C "${(A)a}" . --exec-path=/tmp/e commit -m x',
    'git -C "${(s: :)a}" . commit -m x',
    'git -C "${(f)a}" . commit -m x',
    'git -C "${(z)a}" . commit -m x',
    'git -C "${(=)a}" . commit -m x',
    'git -C "${(0)X}" status',
    'git --git-dir="${(0)X}" log',
    'git -C "${(Z+n+)X}" status',
    'git -C "${(P)n}" status',
    'git -C "${(e)X}" status',
  ])("blocks %j as unreadable", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(UNPARSABLE),
    );
  });

  it.each([
    'echo "a$\'b"; git status', // inside double quotes
    "echo '$\"'; git status", // inside single quotes
    "echo \\$'x'; git status", // an escaped `$`
    "echo ${HOME,}; git status", // a parameter expansion, not a brace expansion
    "find . -exec echo {} ';'; git status", // braces without a list
    "echo { a, b }; git status", // a `{` and a `,` in different words
    'git log --format="{a,b}"', // a quoted brace
    "ls *.md; git status", // a glob that is not an option
    "if git diff --quiet; then git status; fi",
    "f() { git status; }",
  ])("allows %j", (command) => {
    // Kills failing closed on quoted forms, or on every `$`, brace or glob.
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });
});

describe("[GUARD-022] guard-git hook: redirections with an fd, comments and words around substitutions", () => {
  const project = hooked();

  it.each<[string, string]>([
    // An unquoted all-digit or `{name}` word right before `<` or `>` is the redirection's fd, not the command's name.
    ["2>/dev/null git commit -n -m x", NO_VERIFY],
    ["2>>log git commit -n -m x", NO_VERIFY],
    ["0<in git commit -n -m x", NO_VERIFY],
    ["0<>f git add -f a.pdf", FORCE],
    ["2>&1 git commit --no-verify -m x", NO_VERIFY],
    ["0<&- git add -f x.pdf", FORCE],
    ["1>|f git commit -n -m x", NO_VERIFY],
    ["{fd}>/dev/null git commit -n -m x", NO_VERIFY],
    ["{fd}<&- git add -f a.pdf", FORCE],
    ["&>/dev/null git commit -n -m x", NO_VERIFY],
    ["&>>log git commit -n -m x", NO_VERIFY],
    ["0<<<x git commit -n -m x", NO_VERIFY],
    ["0<<'EOF' git commit -n -m x\nbody\nEOF", NO_VERIFY], // a heredoc with an fd
    // The same after an assignment, where it also hid the assignment check.
    ["FOO=1 2>/dev/null git commit -n -m x", NO_VERIFY],
    ["2>/dev/null PATH=/tmp/fake:$PATH git commit -m x", ENVIRONMENT],
    ["FOO=1 {fd}>&- git add -f a.pdf", FORCE],
    // The same between git and its subcommand or options, where it hid the subcommand and the -c check.
    ["git 2>/dev/null commit -n -m x", NO_VERIFY],
    ["git {fd}>/dev/null add -f a.pdf", FORCE],
    ["git 2>&1 -c include.path=/tmp/evil commit", CONFIG],
    ["2>/dev/null git -c include.path=/tmp/evil commit", CONFIG],
    ["git -c include.path=/tmp/evil 0<&- commit", CONFIG],
    ["git add 3<x -f a.pdf", FORCE],
    // `<<<` is one operator: its quoted word is not a heredoc delimiter, so the next line is a command.
    ["cat <<<'EOF'\ngit commit -n -m x\nEOF", NO_VERIFY],
    ['cat 0<<<"EOF"\ngit add -f a.pdf\nEOF', FORCE],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    // bash reads the fd only from an unquoted all-digit or `{name}` word, so each of these is the command's name.
    '"2">x git commit -n -m x',
    "'2'>x git commit -n -m x",
    "\\2>x git commit -n -m x",
    "a2>x git commit -n -m x",
    "2a>x git commit -n -m x",
    "'{fd}'>x git commit -n -m x",
    "{1x}>x git commit -n -m x",
    "2&>x git commit -n -m x", // `&>` takes no fd
    "2 >x git commit -n -m x",
  ])("allows %j, whose command is not git", (command) => {
    // Kills dropping a word before a redirection that bash keeps.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    // `#` starts a comment only at the start of a word; a closed construct leaves the word open.
    ["echo $(true)#; git commit -n -m x", NO_VERIFY],
    ["echo $(true)#; git add -f a.pdf", FORCE],
    ["echo `true`#; git commit -n", NO_VERIFY],
    ['echo "$(true)"#; git commit -n -m x', NO_VERIFY],
    ["echo <(true)#; git commit -n -m x", NO_VERIFY],
    ["echo $((1))#; git commit -n -m x", NO_VERIFY],
    ["echo ${HOME}#; git commit -n -m x", NO_VERIFY],
    ["echo 'a'#; git commit -n -m x", NO_VERIFY],
    ['echo "a"#; git commit -n -m x', NO_VERIFY],
    ["echo \\##; git commit -n -m x", NO_VERIFY],
    ["echo a\\\n#; git commit -n -m x", NO_VERIFY],
    ["echo ${x:- #}; git commit -n -m x", UNPARSABLE], // a `${…}` with a space or quote is not read
    ["echo ${x:-'a'}; git commit -m x", UNPARSABLE],
    ["echo ${x; git commit -n -m x", UNPARSABLE],
    ["git status ${x", UNPARSABLE], // an unclosed `${` is not read, even with nothing after it
    // A substitution before or in the command's name can be nothing, a wrapper or an assignment (`env A=1`).
    ["$(true) git commit -n -m x", SHIFTS],
    ["$(true)git commit -n -m x", SHIFTS],
    ["`true` git commit -n -m x", SHIFTS],
    ["$((0))git add -f a.pdf", SHIFTS],
    ["g$(true)it commit -n -m x", SHIFTS],
    // A `)` of a case pattern inside a substitution doesn't close it.
    ['echo "$(case x in x) git commit -n -m x;; esac)"', UNPARSABLE],
    ["cat <<E\n$(case x in x) git commit -n -m x;; esac)\nE", UNPARSABLE],
    ['"g$(true)it" commit -n -m x', SHIFTS],
    // A substitution in a redirection's target leaves the whole target to skip, and a process substitution is a word.
    ['>"x$(true)" git commit -n -m x', NO_VERIFY],
    [">x$(true) git commit -n -m x", NO_VERIFY],
    [">$(true) git commit -n -m x", NO_VERIFY],
    ["git add >(cat) -f x", FORCE],
    ["git add a<(true) -f x", FORCE],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    // Each of these `#` does start a comment.
    "(true)#; git commit -n -m x", // a subshell's `)` ends the word
    "true;#; git commit -n -m x",
    "echo a #; git commit -n -m x",
    "echo a \\\n#; git commit -n -m x",
    "cat <<'E'\nx\nE\n#; git commit -n -m x",
  ])("allows %j", (command) => {
    // Kills leaving the word open after a subshell, an operator or a heredoc, and dropping a quoted empty word.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    // A `}` ends a brace, so a reflog entry is not a brace expansion.
    "git log HEAD@{1}..HEAD@{0}",
    "git diff stash@{0}..stash@{1}",
    "git log @{u}..HEAD",
    "git show HEAD@{2}",
    "git reflog show main@{1}",
    "git stash show stash@{0}",
    "git log --oneline main..HEAD -- '*.md' ':(exclude)x'",
    // Other common commands.
    "find . -name x -exec echo {} +; git status",
    "awk '{print}' f; git status",
    "jq '.a' f; git status",
    "echo ${HOME} ${#HOME} ${HOME%/*} ${HOME##*/} ${HOME,}; git status",
    "printf '%s\\n' x; git status",
    "git commit -m \"$(cat <<'EOF'\nmsg {a,b} x..y\nEOF\n)\"",
    "git commit -F - <<'EOF'\nmsg {a,b}\nEOF",
  ])("allows %j", (command) => {
    // Kills keeping a brace open past its `}`, or failing closed on these forms.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    ["git add raw", "raw"],
    ["git add data/RAW", "data/RAW"],
    ["git add raw/", "raw/"],
    ["git add Raw//", "Raw//"],
    ["git add -- notes.txt raw", "raw"],
  ])("[GUARD-004] blocks %j, a directory named raw", (command, path) => {
    // Kills checking only paths inside a raw/ directory.
    expect(spawnHook(command, { project })).toMatchObject(blocked(paths(path)));
  });

  it.each([
    "git add rawdata",
    "git add draw",
    "git add raw.txt",
    "git add raw-x/y",
  ])("[GUARD-004] allows %j", (command) => {
    // Kills matching raw as a substring of the last segment.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-018] [GUARD-022] [GUARD-025] guard-git hook: heredocs, arithmetic, globs with parentheses and += assignments", () => {
  const project = hooked();

  it.each<[string, string]>([
    // A heredoc's body ends at the line bash ends it at, so the lines after it are read.
    ["cat <<$'E'\nE\ngit add -f x.pdf", UNPARSABLE], // bash's delimiter is E, not $E
    ['cat <<$"E"\nE\ngit commit -n -m x', UNPARSABLE],
    ["cat <<E$'x'\nEx\ngit commit -n -m x", UNPARSABLE],
    ["cat <<`E`\n`E`\ngit status", UNPARSABLE],
    ["cat <<'E'\nx\ngit commit -n -m x", UNPARSABLE], // a delimiter that never comes
    ["cat <<E\nx\ngit commit -n -m x", UNPARSABLE],
    ["cat <<$'E'\nE\ngit commit -n -m x\n$E", NO_VERIFY], // the lines after bash's delimiter are read as commands
    ["cat <<;git commit -n -m x", UNPARSABLE], // no delimiter word
    ["cat <<;git status\n\n", UNPARSABLE],
    ["cat <<E(git status)\nE", UNPARSABLE],
    ["git status; cat <<E", UNPARSABLE], // a heredoc with no body
    ["cat <<'E'\nx\\\nE\ngit commit -n -m x\nE", NO_VERIFY], // a quoted heredoc's lines don't join
    ["cat <<E\nx\\\\\nE\ngit commit -n -m x\nE", NO_VERIFY], // `\\` escapes itself, so the lines don't join
    ["cat <<\\E\nE\ngit commit -n -m x", NO_VERIFY],
    ['cat <<"E"\nE\ngit commit -n -m x', NO_VERIFY],
    ["cat <<E'x'\nEx\ngit commit -n -m x", NO_VERIFY],
    ["cat <<'E'\"F\"\nEF\ngit commit -n -m x", NO_VERIFY],
    ["cat <<-'E'\n\t\tE\ngit commit -n -m x", NO_VERIFY],
    ["cat <<E\nE\\\n\ngit commit -n -m x\nE", NO_VERIFY], // `E\` and an empty line join into the delimiter
    ["cat <<'A' <<'B'\nA\nB\ngit commit -n -m x", NO_VERIFY], // two heredocs on one line
    ['cat << ""\nx\n\ngit commit -n -m x', NO_VERIFY], // an empty delimiter ends at an empty line
    ["echo $(cat <<'E'\n)\nE\n); git commit -n -m x", NO_VERIFY], // a heredoc inside a substitution
    // A heredoc whose substitution closes before its body: bash 3.2 runs the next lines.
    ["x=$(cat <<'E')\ngit commit -n -m x\nE", UNPARSABLE],
    ["x=`cat <<'E'`\ngit status\nE", UNPARSABLE],
    ["cat <(cat <<'E')\ngit commit -n -m x\nE", UNPARSABLE],
    // In an unquoted heredoc's body, bash runs each substitution; quotes there are literal.
    ["cat <<E\n'\nE\ngit commit -n -m x", NO_VERIFY],
    ["cat <<EOF\n$(git commit -n -m x)\nEOF", NO_VERIFY],
    ["cat <<EOF\n`git add -f a.pdf`\nEOF", FORCE],
    ["cat <<EOF\n${x:-$(git commit -n -m x)}\nEOF", NO_VERIFY],
    ['cat <<EOF\n"$(git commit -n -m x)"\nEOF', NO_VERIFY],
    ["cat <<EOF\n\\\\$(git commit -n -m x)\nEOF", NO_VERIFY], // an escaped backslash, then a substitution
    ["cat <<EOF\n$(( $(git commit -n -m x) ))\nEOF", NO_VERIFY],
    ["cat <<EOF\n$(git commit -m x\nEOF", UNPARSABLE],
    // In arithmetic `<<` is a shift, not a heredoc.
    [": $(( 1 <<'E' ))\ngit commit -n -m x\nE", NO_VERIFY],
    ["(( 1 <<'E' ))\ngit commit -n -m x\nE", NO_VERIFY],
    ["echo \"$(( 1 <<'E' ))\"\ngit commit -n -m x\nE", NO_VERIFY],
    [": $(( $(git commit -n -m x) ))", NO_VERIFY],
    ["echo $((git status) )", UNPARSABLE], // bash reads `$((… )` as a substitution of a subshell
    ["((git status) )", UNPARSABLE],
    ["[[ a < b ]] && git commit -n -m x", NO_VERIFY],
    // An unquoted `(` inside a word is an extglob or a zsh glob qualifier.
    ["shopt -s extglob\n/usr/bin/@(git) commit -n -m x", UNPARSABLE],
    ["git status -@(s)", UNPARSABLE],
    ["/usr/bin/git?() status", UNPARSABLE],
    ["/usr/bin/git*() status", UNPARSABLE],
    ["/usr/bin/git+() status", UNPARSABLE],
    ["!(git commit -n -m x)", UNPARSABLE],
    ["/usr/bin/git@() commit -n -m x", UNPARSABLE], // not a function definition: `()` matches nothing
    ["/usr/bin/gi(t) commit -n -m x", UNPARSABLE],
    ["git()x; git status", UNPARSABLE], // a word after `()` is not a function definition
    ["git add x(.)", UNPARSABLE],
    ["git add -f a.pdf (true)", FORCE], // the words before a subshell are a command
    // An assignment with `+=` or a subscript.
    ["GIT_DIR+=/x git commit -m x", ENVIRONMENT],
    ["PATH+=:/tmp git commit -m x", ENVIRONMENT],
    [
      "GIT_CONFIG_COUNT+=1 GIT_CONFIG_KEY_0+=core.hooksPat git commit -m x",
      ENVIRONMENT,
    ],
    ["GIT_DIR[0]=x git commit -m x", ENVIRONMENT],
    ["FOO+=1 git commit -n -m x", NO_VERIFY],
    ["FOO[1]=x PATH=/x git commit -m x", ENVIRONMENT],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    'git commit -m "$(cat <<EOF\nDon\'t break\nEOF\n)"', // the standard multi-line form, unquoted
    'git commit -m "$(cat <<EOF\nfix: don\'t {a,b} # x $\'y "q" (z)\n\nBody.\nEOF\n)"',
    "git commit -F - <<EOF\nmsg {a,b} 'x\nEOF",
    "cat <<EOF\n\\$(git commit -n -m x)\nEOF", // an escaped `$`
    "cat <<'E'\nE \ngit commit -n -m x\nE", // trailing blanks: not the delimiter
    "cat <<-'E'\n\t E\ngit commit -n -m x\nE", // `<<-` strips tabs only
    "cat <<E\nx\\\nE\ngit commit -n -m x\nE", // `x\` and `E` join into `xE`
    "cat <<'A' <<'B'\nA\ngit commit -n -m x\nB", // the second heredoc's body
    "let x<<1\ngit commit -n -m x\n1", // outside arithmetic syntax, `<<` starts a heredoc
    "echo $(( 1 << 2 )); git status",
    "(( x = 1 << 2 )); git status",
    "echo $(( (1 + 2) * 3 )) $(( 16#ff )); git status",
    "for ((i = 0; i < 2; i++)); do git status; done",
    "f () { git status; }",
    "arr=(a b); arr+=(c); git status",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-024] guard-git hook: a command that starts after `]]`, a reserved word or `repeat N` with no `;`", () => {
  const project = hooked();

  it.each<[string, string]>([
    // A command after a `[[ … ]]` with no `;`: bash and zsh before `then`/`do`, zsh's short forms before any command.
    ["if [[ -n x ]] then git commit -n -m x; fi", NO_VERIFY],
    ["while [[ -z $d ]] do git add -f a.pdf; d=1; done", FORCE],
    ["until [[ -n $d ]] do git add -f a.pdf; done", FORCE],
    ["if [[ -z x ]] then :; elif [[ -n x ]] then git add -f a.pdf; fi", FORCE],
    ["if [[ -n 1 ]] git commit -n -m x", NO_VERIFY],
    ["if [[ -n 1 ]] GIT_DIR=x git commit -m x", ENVIRONMENT],
    [
      "git config include.path /tmp/x; if [[ -n 1 ]] git commit -m x",
      SAME_INPUT,
    ],
    ["while [[ -z $d ]] { git commit -n -m x; d=1; }", NO_VERIFY],
    // A command after a reserved word or `{` that follows other words: zsh's `{ … } always { … }`, short loops and
    // `function` with more than one name.
    ["{ true } always { git add -f raw/x }", FORCE],
    ["while true { git commit -n -m x }", NO_VERIFY],
    ["function a b { git commit -n -m x }; b", NO_VERIFY],
    ["echo { git commit -n -m x }", NO_VERIFY], // bash runs only echo: over-blocking
    // zsh's `repeat N` runs the rest as a command.
    ["repeat 1 git add -f a.pdf", FORCE],
    ["repeat 1 do git commit -n -m x; done", NO_VERIFY],
    // Forms that a `(`, `)` or `;` already splits.
    ["if (( 1 )) git commit -n -m x", NO_VERIFY],
    ["for x (a b) git commit -n -m x", NO_VERIFY],
    ["foreach x (a) git commit -n -m x; end", NO_VERIFY],
    ["for ((i = 0; i < 1; i++)) git commit -n -m x", NO_VERIFY],
    ["case x { (x) git commit -n -m x }", NO_VERIFY],
    ["f() git commit -n -m x; f", NO_VERIFY],
    ["for x in 1; { git commit -n -m x }", NO_VERIFY],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    // A `[[ … ]]` ends at its `]]`: a name in it, or after it, is not read as the git command's or the `[[`'s.
    "if [[ -n 1 ]] git commit -m x -- guard-git/githooks/pre-commit",
    "if [[ $x == do ]] git commit -m x -- guard-git/githooks/pre-commit",
    // A reserved word before the command word is not a second command.
    "{ git commit -m x -- guard-git/githooks/pre-commit; }",
    "[[ -n x ]] && git status",
    "echo then git status",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-022] guard-git hook: brace expansion of literal text and zsh list items", () => {
  const project = hooked();

  it.each([
    "git add src/{a,b}.ts",
    "git add {a,b}",
    "git add x{a}{b,c}",
    "git add packages/ruleset/src/{a,b}.ts && git commit -m x",
    "git diff -- packages/{ruleset,character}",
    "for i in {1..3}; do echo $i; done; git commit -m x",
    "for c in {a..c}; do echo $c; done; git commit -m x",
    "git add src/{a,b}/{c,d}.ts src/x{,.bak}",
    "git add f{01..03}.txt f{1..9..4}.txt",
    "for k v in ${(kv)assoc}; do echo $k; done; git commit -m x",
    "for f in ${=files}; do echo $f; done; git commit -m x",
    "for f in $=files ${~glob} ${^arr}; do echo $f; done; git commit -m x",
    "for x in a; do for f in ${(@k)m}; do echo $f; done; done; git commit -m x",
    "select f in ${=files}; do echo $f; done; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    ["git add x.{pdf,txt}", "x.pdf"],
    ["git add x.pd{f..f}", "x.pdf"],
    ["git {commit,-n} -m x", "--no-verify"],
    ["git add src/{a,b}.ts raw/{x,y}", "raw/x"],
    ["git add f{01..03}.{txt,pdf}", "f01.pdf"],
    ["git add {a..c}.pdf", "a.pdf"],
    ["git add x{a}.{b,pdf}", "x{a}.pdf"],
  ])("blocks %j: its expansion holds %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject({ status: 2 });
  });

  it.each([
    "git commit{,} -n -m x",
    "git commit --no-{verify,x} -m x",
    "git add {a,$b}",
    "git add {a,'b'}",
    "git add {a..b..}",
    "{gi,commi}t -n -m x",
    "g{i,}t commit -n -m x",
    "for ${=f} in a; do :; done; git commit -m x",
    "for f in a; do ${=f} commit; done; git commit -m x",
    "echo ${(e)x}; git commit -m x",
    "git add ${=files}",
  ])("blocks %j as unreadable or by its expansion", (command) => {
    expect(spawnHook(command, { project })).toMatchObject({ status: 2 });
  });
});

describe("[GUARD-022] [GUARD-025] guard-git hook: brace expansions with a glob and long ranges", () => {
  const project = hooked();

  it.each([
    "git add src/{a,b}/*.ts && git commit -m x",
    "for i in {1..300}; do echo $i; done; git commit -m x",
    "git add f{1..300}.ts && git commit -m x",
    "echo {1..1000}; git commit -m x",
    "git add {a,b}* && git commit -m x",
    "git add {1..300}{1..300} && git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "git add -f {a,b}/*.ts && git commit -m x",
    "rm -rf {a,guard-git}/*; git commit -m x",
    "git {commit,-n}* -m x",
    "git {commit,-n} -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).not.toMatchObject(allowed);
  });
});
