# tsrs type-check and type-aware lint design

Card: [telescope#227](https://github.com/goodmustache/telescope/issues/227). Repos: telescope (T), sf2e-schema (S), sf2e-data (D), guard-git (G). Requirements changed: REPO-005, REPO-006, REPO-013, RELEASE-015 (T); SCHEMA-007, SCHEMA-008, SCHEMA-011 (S); DATA-022, DATA-023, DATA-028 (D); GUARD-030 (G).

## Design

[tsrs](https://github.com/oxc-project/tsrs) is Oxc's Rust port of the TypeScript 7 compiler. One exact devDependency, `tsrs` `7.1.0-rc.5` (Apache-2.0, a launcher plus native optional packages; it ports `typescript@7.1.1-rc`), provides both tools:

- `tsrs --noEmit -p <tsconfig>` type-checks. It is the `typecheck` script of every package type-checked outside the Svelte toolchain, in the default mode: `--fast` adapts the number of checkers to the machine, so diagnostics could differ between local runs and CI.
- `tsrs-lint` is the type-aware backend for `oxlint --type-aware`. Oxlint 1.92 and later finds it once `tsrs` is installed, so no `OXLINT_TSGOLINT_PATH` is set and `oxlint-tsgolint` is not a dependency. With neither backend installed, `oxlint --type-aware` fails ("Failed to find type-aware linter executable") instead of skipping the rules, so a missing backend can't weaken the gate.

The `tsrs` and `tsrs-lint` launchers start with `#!/usr/bin/env node`, so the tests that run Oxlint go through `bun run --bun`, which puts Bun's `node` first on the launcher's `PATH`.

tsrs has no stable release yet, so it is pinned to the exact release candidate. Dependabot groups it with Oxlint (`oxlint` and `tsrs`, majors included), since Oxlint's backend discovery and tsrs-lint's rules move together.

In T, S and D a repository test checks every tracked `package.json` outside `guard-git/`, in every dependency section, override, resolution and catalog: none names `oxlint-tsgolint` or an `npm:typescript@…` alias, S and D name no `typescript`, and T names `typescript` only at an exact `6.x.y` version.

## Telescope

The root keeps `typescript` 6.0.3: SvelteKit 3, svelte-check and typescript-eslint import the `typescript` package's compiler API; tsrs has its own JavaScript API but doesn't provide that package. So `apps/web` is type-checked by `svelte-check`, and Dependabot still ignores `typescript`. The engine packages (`builder`, `character`, `ruleset`, `society`) each depend on `tsrs`. The root `typecheck` runs the packages' scripts, then `tsrs --noEmit -p tsconfig.json` for `tests/` and the scripts.

## guard-git

The hosts never install inside `guard-git/`, so they switch independently of it. guard-git releases `v0.1.9` with the same change, and each host pulls that tag in a separate change.

## Out of scope

The global `typescript-language-server` with `typescript@6` (it imports the `typescript` package's tsserver), the TypeScript 5.4.5 nested under `@bufbuild/protoc-gen-es`, and the tsrs language server.
