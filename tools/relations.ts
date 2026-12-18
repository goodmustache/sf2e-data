// SPDX-License-Identifier: Apache-2.0
// Source relations (DATA-025): `core`, `requires`, `amends` and `revises` on each
// `source.yaml` (sf2e-schema MODEL-049, docs/model.md "Release order"). The checks
// here need the whole catalog, so the schema layers can't run them. Sources are
// keyed by folder name, which per-file validation requires to equal `source.id`.
import type { Json, LoadedSource } from "./load.ts";
import type { ValidationError } from "./validate.ts";

export interface SourceRelations {
  core: boolean;
  requires: string[];
  amends?: string;
  revises: string[];
}

const strings = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string" && x !== "")
    : [];
const isErrataOrFaq = (data: Json): boolean =>
  data.kind === "SOURCE_KIND_ERRATA" || data.kind === "SOURCE_KIND_FAQ";

/** The relation fields of a source, read defensively: a field that is absent or of the wrong type counts as unset. */
export function sourceRelations(source: LoadedSource): SourceRelations {
  const d = source.data;
  const out: SourceRelations = {
    core: d.core === true,
    requires: strings(d.requires),
    revises: strings(d.revises),
  };
  if (typeof d.amends === "string" && d.amends !== "") out.amends = d.amends;
  return out;
}

/**
 * The relations as the pipeline uses them. Modelling choice: a relation that the
 * checks reject still has to leave order, fold and closure well defined, so it is
 * ignored rather than followed: an unknown or self id adds nothing, the core
 * source's own relations and every source's relations when there is more than one
 * core source are ignored, and an edge inside a relation cycle doesn't count
 * (RULING-026). Release order is the exception (`orderDeps`): it follows every
 * declared edge and handles cycles among releases itself.
 */
export interface RelationGraph {
  /** The core source, when exactly one source is core. */
  core?: string;
  /** Sources whose releases a release of `id` applies after: required (the core source included, when there is one), amended or revised, directly or transitively. */
  orderDeps(id: string): ReadonlySet<string>;
  /** `id` and the sources its relations imply for a selection: the core source, and `requires` and `amends`, followed to a fixed point. */
  implied(id: string): ReadonlySet<string>;
  /** The source `id` amends, if any. */
  amends(id: string): string | undefined;
  /** Sources `id` revises, directly or transitively. */
  revisesAll(id: string): ReadonlySet<string>;
}

type Field = "requires" | "amends" | "revises";

/** The declared relation edges of each source, with unknown and self ids dropped. */
function declaredEdges(
  sources: readonly LoadedSource[],
): Map<string, { field: Field; to: string }[]> {
  const known = new Set(sources.map((s) => s.folder));
  const edges = new Map<string, { field: Field; to: string }[]>();
  for (const s of sources) {
    const r = sourceRelations(s);
    const list: { field: Field; to: string }[] = [];
    const add = (field: Field, to: string): void => {
      if (known.has(to) && to !== s.folder) list.push({ field, to });
    };
    r.requires.forEach((to) => add("requires", to));
    if (r.amends !== undefined) add("amends", r.amends);
    r.revises.forEach((to) => add("revises", to));
    if (!edges.has(s.folder)) edges.set(s.folder, list);
  }
  return edges;
}

/** Strongly connected components of `edges` (Tarjan), each sorted, in discovery order. */
export function components(
  nodes: readonly string[],
  edges: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const out: string[][] = [];
  let next = 0;
  const visit = (v: string): void => {
    index.set(v, next);
    low.set(v, next);
    next++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w))
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      out.push(scc.sort());
    }
  };
  for (const v of [...nodes].sort()) if (!index.has(v)) visit(v);
  return out;
}

const coresOf = (sources: readonly LoadedSource[]): string[] =>
  [
    ...new Set(
      sources.filter((s) => sourceRelations(s).core).map((s) => s.folder),
    ),
  ].sort();

/** The relation cycles: components of more than one source over the declared edges of the non-core sources. */
function relationCycles(sources: readonly LoadedSource[]): string[][] {
  const cores = new Set(coresOf(sources));
  const declared = declaredEdges(sources);
  const adj = new Map(
    [...declared].map(([id, list]) => [
      id,
      cores.has(id) ? [] : list.map((e) => e.to),
    ]),
  );
  return components([...adj.keys()], adj).filter((c) => c.length > 1);
}

export function relationGraph(sources: readonly LoadedSource[]): RelationGraph {
  const cores = coresOf(sources);
  const core = cores.length === 1 ? cores[0] : undefined;
  const declared = declaredEdges(sources);
  const inCycle = new Map<string, number>();
  relationCycles(sources).forEach((c, i) =>
    c.forEach((id) => inCycle.set(id, i)),
  );
  const sameCycle = (a: string, b: string): boolean =>
    inCycle.has(a) && inCycle.get(a) === inCycle.get(b);
  // With no single core source, `cores` holds every core source, and their relations are ignored as well.
  const edges = (id: string, fields: readonly Field[]): string[] =>
    cores.includes(id)
      ? []
      : (declared.get(id) ?? [])
          .filter((e) => fields.includes(e.field) && !sameCycle(id, e.to))
          .map((e) => e.to);
  const closure = (id: string, step: (x: string) => string[]): Set<string> => {
    const seen = new Set<string>();
    const todo = step(id);
    while (todo.length) {
      const x = todo.pop()!;
      if (seen.has(x)) continue;
      seen.add(x);
      todo.push(...step(x));
    }
    seen.delete(id);
    return seen;
  };
  const withCore = (id: string, list: string[]): string[] =>
    core !== undefined && id !== core ? [...list, core] : list;
  const cache = <T>(fn: (id: string) => T): ((id: string) => T) => {
    const memo = new Map<string, T>();
    return (id) => {
      if (!memo.has(id)) memo.set(id, fn(id));
      return memo.get(id)!;
    };
  };
  return {
    core,
    // Every declared edge orders releases, as in telescope's engine: release order drops only the relation edges of a
    // release-level cycle (DATA-010).
    orderDeps: cache((id) =>
      closure(id, (x) =>
        withCore(
          x,
          (declared.get(x) ?? []).map((e) => e.to),
        ),
      ),
    ),
    implied: cache(
      (id) =>
        new Set([
          id,
          ...closure(id, (x) => withCore(x, edges(x, ["requires", "amends"]))),
        ]),
    ),
    amends: (id) => edges(id, ["amends"])[0],
    revisesAll: cache((id) => closure(id, (x) => edges(x, ["revises"]))),
  };
}

/**
 * DATA-025: the relation problems across sources. `skip` holds the paths of
 * `source.yaml` files that already failed: those sources are not checked, but
 * their ids still count as known. Every release of a source shares its one
 * `source.yaml`, so the releases can't disagree on relations.
 */
export function relationErrors(
  sources: readonly LoadedSource[],
  skip: ReadonlySet<string> = new Set(),
): ValidationError[] {
  const errors: ValidationError[] = [];
  const known = new Set(sources.map((s) => s.folder));
  const checked = sources.filter((s) => !s.placeholder && !skip.has(s.path));
  const byId = new Map(checked.map((s) => [s.folder, s]));

  // Modelling choice: one source is always selected, so at most one source can be it (RULING-026).
  const cores = coresOf(checked);
  if (cores.length > 1) {
    const list = cores.map((c) => `\`${c}\``).join(", ");
    for (const c of cores)
      errors.push({
        path: byId.get(c)!.path,
        message: `more than one core source: ${list}`,
      });
  }

  for (const s of checked) {
    const r = sourceRelations(s);
    const named: [Field, string][] = [
      ...r.requires.map((to): [Field, string] => ["requires", to]),
    ];
    if (r.amends !== undefined) named.push(["amends", r.amends]);
    named.push(...r.revises.map((to): [Field, string] => ["revises", to]));
    // Modelling choice: the core source is the root every other source depends on, so it depends on none (RULING-026).
    if (r.core) {
      for (const field of ["requires", "amends", "revises"] as const) {
        if (named.some(([f]) => f === field))
          errors.push({
            path: s.path,
            message: `the core source declares \`${field}\`; it must declare no relation`,
          });
      }
      continue;
    }
    for (const [field, to] of named) {
      if (to === s.folder)
        errors.push({
          path: s.path,
          message: `\`${field}\` names the source itself`,
        });
      else if (!known.has(to))
        errors.push({
          path: s.path,
          message: `\`${field}\` names unknown source \`${to}\``,
        });
    }
  }

  // Modelling choice: a source can't depend on, correct or replace itself through others (RULING-026).
  for (const cycle of relationCycles(checked)) {
    errors.push({
      path: byId.get(cycle[0]!)!.path,
      message: `relation cycle among sources: ${cycle.map((c) => `\`${c}\``).join(", ")}`,
    });
  }

  // Modelling choice: a release supersedes only its own source's releases or those of the errata and FAQs that
  // amend it, so a later printing applies after the errata it incorporates and never replaces another book (RULING-026).
  const amenders = (id: string): Set<string> =>
    new Set(
      sources
        .filter(
          (t) => isErrataOrFaq(t.data) && sourceRelations(t).amends === id,
        )
        .map((t) => t.folder),
    );
  for (const s of checked) {
    const allowed = amenders(s.folder);
    for (const release of s.releases) {
      const sup = release.data.supersedes;
      if (release.placeholder || !Array.isArray(sup)) continue;
      for (const ref of sup) {
        const r = ref as { sourceId?: unknown; releaseDate?: unknown } | null;
        const id = typeof r?.sourceId === "string" ? r.sourceId : "";
        const date = typeof r?.releaseDate === "string" ? r.releaseDate : "";
        // An incomplete ref is the schema layers' to report, and an unknown source is release order's (DATA-010).
        if (
          !id ||
          !date ||
          !known.has(id) ||
          id === s.folder ||
          allowed.has(id)
        )
          continue;
        errors.push({
          path: release.path,
          message: `supersedes \`${id}@${date}\`, which is neither a release of \`${s.folder}\` nor of an errata or FAQ amending it`,
        });
      }
    }
  }
  return errors;
}
