// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-014): the variables a shell script under scripts/ reads.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { root } from "./helpers/workflow.js";
import { shellScriptEnvReads } from "./helpers/shell-env.ts";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

describe("environment reads of shell scripts [RELEASE-014]", () => {
  const shellScripts = readdirSync(join(root, "scripts")).filter((f) =>
    f.endsWith(".sh"),
  );

  it("[RELEASE-014] every shell script is checked", () => {
    expect(shellScripts).toContain("setup-claude.sh");
  });

  it.each([
    ["x=$FOO", ["FOO"]],
    ['x="${FOO:-$BAR}"', ["BAR", "FOO"]],
    ["x='$FOO'", []],
    ["# $FOO\nx=1", []],
    ["x=1;# $FOO", []],
    ['local a=1 b\necho "$a $b"', ["b"]],
    ["x=1\necho $x", []],
    ['f() { echo "$1 $@ $$"; }', []],
    ["echo ${#FOO} ${!BAR}", ["BAR", "FOO"]],
    ['echo "${#SECRET}"', ["SECRET"]],
    ['echo "${!REF}"', ["REF"]],
    ["echo $(( FOO + ${BAR} * 16#ff + 0x1F ))", ["BAR", "FOO"]],
    ["echo $(( LIMIT + 1 ))", ["LIMIT"]],
    ["(( COUNT > 1 ))", ["COUNT"]],
    ['echo "(( COUNT ))"', []],
    ["FOO=${FOO:-1}", ["FOO"]],
    ["X=$X:more", ["X"]],
    ["PATH+=:x; echo $PATH", ["PATH"]],
    ["echo $FOO\nFOO=1", ["FOO"]],
    ['echo "${X:-d}"; X=1', ["X"]],
    ['echo "set FOO=1"; echo $FOO', ["FOO"]],
    ['echo "run with TOKEN=x"; curl -H "$TOKEN"', ["TOKEN"]],
    ["echo FOO=1; echo $FOO", ["FOO"]],
    ["FOO=1 cmd\necho $FOO", ["FOO"]],
    ["SECRET=1 cmd; echo $SECRET", ["SECRET"]],
    ["FOO=1 BAR=2 cmd; echo $FOO $BAR", ["BAR", "FOO"]],
    ["FOO=1 BAR=2; echo $FOO $BAR", []],
    ["a[0]=1; echo ${a[0]}", []],
    ['x="$(echo "it\'s")" $FOO', ["FOO"]],
    ['"$(echo "it\'s")" $SECRET', ["SECRET"]],
    ["x=$'it\\'s'; echo $SECRET", ["SECRET"]],
    ["echo \\$NOT", []],
    ['x="$(echo "a")"; echo "$(( $x + 1 ))" $FOO', ["FOO"]],
    ["x=1; echo $x", []],
    ['x=$(a "b c"); echo $x', []],
    ["if true; then x=1; fi; echo $x", []],
    ["if x=$(a); then echo $x; fi", []],
    ["for f in a; do echo $f; done", []],
    ['for v in a; do echo "$v"; done', []],
    ["read -r a b; echo $a $b", []],
    ["export A=1; readonly B=2; echo $A $B", []],
    ["export X=1; echo $X", []],
    ["declare -a arr=(1); echo $arr", []],
    ["X=1 # note\necho $X", []],
    ["X=1 Y=2 # note\necho $X $Y", []],
    ["case a in a) X=1;; esac; echo $X", []],
    ["case $1 in\n  (a|b) X=1 ;;\n  *) X=2 ;;\nesac\necho $X", []],
    ["echo $(a) X=1; echo $X", ["X"]],
    ["echo $_ ${_} $(( _ + 1 ))", []],
    ["echo $_FOO", ["_FOO"]],
    ["export SECRET; echo $SECRET", ["SECRET"]],
    ["readonly X\necho $X", ["X"]],
    ["declare X; typeset Y; echo $X $Y", ["X", "Y"]],
    ["f() { local X; echo $X; }", ["X"]],
    ["declare -a X; echo $X", ["X"]],
    ["read -r X; echo $X", []],
    ["( X=1 ); echo $X", ["X"]],
    ["( X=1; echo $X )", []],
    ["Y=$(X=1; echo hi); echo $X", ["X"]],
    ["(for X in a; do :; done); read Y < <(read Z); echo $X $Y $Z", ["X", "Z"]],
    ["echo $(( (1 + 2) * 3 )); X=1; echo $X", []],
    ["((X = 1)); X=2; echo $X", ["X"]],
    ["f() { local X=1; }\necho $X", ["X"]],
    ["f() { local X=1; echo $X; }", []],
    ["f() { X=1; }\nf\necho $X", []],
    [
      "function f { declare X=1; }\nfunction g() { typeset -i Y=1; }\necho $X $Y",
      ["X", "Y"],
    ],
    ["f() {\n  declare -g X=1\n  export Y=1\n  read Z\n}\necho $X $Y $Z", []],
    ["f() ( X=1 )\necho $X", ["X"]],
    ["Y=$(case $1 in a) X=1;; esac; echo $X); echo $X", ["X"]],
    ["Y=$(case $1 in (a) X=1;; b) X=2;; esac); echo $X", ["X"]],
    ['x="$(case $1 in a) echo "it\'s";; esac)" $A', ["A"]],
    ["cat <<EOF\n$SECRET\nEOF", ["SECRET"]],
    ["cat <<EOF\ndon't $A\nEOF\necho $B", ["A", "B"]],
    ['cat <<EOF\n"$A # ${B}\nEOF\necho $C', ["A", "B", "C"]],
    ['cat <<EOF\n$(( N + 1 )) $(echo "it\'s") \\$NOT\nEOF', ["N"]],
    ["cat <<'EOF'\n$SECRET\nEOF", []],
    ['cat <<"EOF"\n$A\nEOF\necho $B', ["B"]],
    ["cat <<\\EOF\n$A\nEOF\necho $B", ["B"]],
    ['cat <<E"O"F\n$A\nEOF\necho $B', ["B"]],
    ["cat <<-EOF\n\t$A\n\tEOF\necho $B", ["A", "B"]],
    ["cat <<EOF\nX=1\nEOF\necho $X", ["X"]],
    ["cat <<EOF\nX+=1\nEOF", []],
    ["cat <<'EOF'\nX=1\nEOF\necho $X", ["X"]],
    ["cat <<A <<'B'; X=1\n$P\nA\n$Q\nB\necho $X $R", ["P", "R"]],
    ["cat <<EOF\n\nEOF\nX=1; echo $X", []],
    ['cat <<<"$A"', ["A"]],
    ["echo $(( 1 << 2 )) $A\nB=1; echo $B", ["A"]],
    ['echo "$(( 1 << 2 ))" $A\nB=1; echo $B', ["A"]],
    ["f() { declare -x X=1; }\necho $X", ["X"]],
    ["Y=$(cat <<EOF\n$A ')'\nEOF\n); X=1; echo $X", ["A"]],
    ["cat <<EOF\n(( N )) X+=1\nEOF", []],
    ["x=\"$(cat input)\"; echo '$NOPE'", []],
    ['x="$(npm install)"; echo ok # $NOPE', []],
    ["Y=$(X=1; cat input); echo $X", ["X"]],
    ["echo $(cat input) X=1; echo $X", ["X"]],
    ["case $1 in a) x=\"$(cat input)\";; esac; echo '$NOPE'", []],
    ["Y=$(case $1 in a) x=\"$(cat input)\";; esac); echo '$NOPE'", []],
    [
      "case $1 in\n  a) case $2 in b) x=\"$(cat input)\" ;; esac ;;\nesac\necho '$NOPE'",
      [],
    ],
    ["echo hi | read Y; echo $Y", ["Y"]],
    ["X=1 | cat; echo $X", ["X"]],
    ["X=1 |& cat; echo $X", ["X"]],
    ["X=1 & wait; echo $X", ["X"]],
    ["X=1 && Y=2 & wait; echo $X $Y", ["X", "Y"]],
    ["X=1 || Y=2 | cat; echo $X $Y", ["Y"]],
    ["cmd | while read X; do :; done; echo $X", ["X"]],
    ["echo hi | { read Y; echo $Y; }; echo $Y", ["Y"]],
    ["{ X=1; } | cat; echo $X", ["X"]],
    ["if true; then X=1; fi | cat; echo $X", ["X"]],
    ["echo a |\n  read X\necho $X", ["X"]],
    ["read X 2>&1 >/dev/null; Y=1 & echo $X $Y", ["Y"]],
    ["case a in a) X=1;& b) Y=1 & ;; esac; echo $X $Y", ["Y"]],
    ["echo export FOO=1; echo $FOO", ["FOO"]],
    ["echo waiting for HOST; echo $HOST", ["HOST"]],
    ["echo please read TOKEN; echo $TOKEN", ["TOKEN"]],
    [
      "echo declare W=1 local X=1 readonly Y=1 typeset Z=1; echo $W $X $Y $Z",
      ["W", "X", "Y", "Z"],
    ],
    ["echo a 2>&1 read X; echo $X", ["X"]],
    ["FOO=1 read Z; echo $Z please read Q; echo $Q", ["Q"]],
    [
      "if read A; then ! read B; fi; x && export C=1; echo $A $B $C; echo for D; echo $D",
      ["D"],
    ],
  ])("[RELEASE-014] the shell scan reads %j", (source, expected) => {
    expect(shellScriptEnvReads(source)).toEqual(expected);
  });

  it.each(shellScripts)(
    "[RELEASE-014] scripts/%s reads only the variables it may",
    (file) => {
      const allowed =
        file === "setup-claude.sh"
          ? ["BUN_INSTALL", "BUN_INSTALL_GLOBAL_DIR", "HOME", "PATH"]
          : [];
      expect(
        shellScriptEnvReads(readFileSync(join(root, "scripts", file), "utf8")),
      ).toEqual(allowed);
    },
  );
});
