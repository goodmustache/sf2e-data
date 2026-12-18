// SPDX-License-Identifier: Apache-2.0
// Release order (DATA-010): topological by `supersedes` and by the relation edges
// (a release applies after the releases, dated on or before it, of each source it
// requires, amends or revises, directly or transitively, the core source included),
// ties broken by releaseDate, then source-kind rank, then source id (sf2e-schema
// docs/model.md "Release order"). Releases are keyed and compared by folder names,
// which per-file validation requires to equal the data.
import type { LoadedRelease, LoadedSource } from "./load.ts";
import { components, relationGraph } from "./relations.ts";
import type { ValidationError } from "./validate.ts";

export interface OrderedRelease {
  source: LoadedSource;
  release: LoadedRelease;
  /** `<sourceFolder>@<releaseFolder>` (see `releaseKey`) */
  key: string;
}

const KIND_RANK: Record<string, number> = {
  SOURCE_KIND_RULEBOOK: 0,
  SOURCE_KIND_ADVENTURE: 1,
  SOURCE_KIND_SCENARIO: 2,
  SOURCE_KIND_GUIDE: 3,
  SOURCE_KIND_ERRATA: 4,
  SOURCE_KIND_FAQ: 5,
};

const str = (v: unknown, fallback: string): string =>
  typeof v === "string" ? v : fallback;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `<sourceFolder>@<releaseFolder>` for a loaded release. Keys come from folder
 * names only, so a `source.yaml` or `release.yaml` whose id or date disagrees with
 * its folder (reported per file) cannot strand the releases that supersede it.
 */
export function releaseKey(
  source: LoadedSource,
  release: LoadedRelease,
): string {
  return `${source.folder}@${release.folder}`;
}

/**
 * Orders releases. Keys in `skip` still take part in the graph (so refs to them
 * resolve and cycles through them are reported) but are left out of `order`.
 */
export function orderReleases(
  sources: LoadedSource[],
  skip: ReadonlySet<string> = new Set(),
): { order: OrderedRelease[]; errors: ValidationError[] } {
  const errors: ValidationError[] = [];
  const nodes = new Map<
    string,
    OrderedRelease & { rank: number; id: string; date: string }
  >();
  for (const source of sources) {
    const id = source.folder;
    const rank =
      KIND_RANK[str(source.data.kind, "")] ?? Object.keys(KIND_RANK).length;
    for (const release of source.releases) {
      const date = release.folder;
      const key = releaseKey(source, release);
      if (!nodes.has(key))
        nodes.set(key, { source, release, key, rank, id, date });
    }
  }

  // before.get(k) = releases that must apply before k.
  const before = new Map<string, Set<string>>();
  const after = new Map<string, string[]>();
  for (const [key, node] of nodes) {
    before.set(key, new Set());
    after.set(key, after.get(key) ?? []);
    const sup = node.release.data.supersedes;
    if (!Array.isArray(sup)) continue;
    for (const ref of sup) {
      // A ReleaseRef names `sourceId@releaseDate`, which equals the folder key for valid data.
      const r = ref as { sourceId?: unknown; releaseDate?: unknown } | null;
      const refKey = `${str(r?.sourceId, "")}@${str(r?.releaseDate, "")}`;
      // An incomplete ref is reported by the schema layers, not as an unknown release.
      if (!str(r?.sourceId, "") || !str(r?.releaseDate, "")) continue;
      if (!nodes.has(refKey)) {
        errors.push({
          path: node.release.path,
          message: `supersedes unknown release \`${refKey}\``,
        });
        continue;
      }
      before.get(key)!.add(refKey);
      after.set(refKey, [...(after.get(refKey) ?? []), key]);
    }
  }

  // Modelling choice: a source applies after what it builds on, so an errata follows its book's earlier printing
  // and a printing that supersedes the errata follows the errata. `supersedes` is explicit and wins: a relation
  // edge is dropped when its target supersedes the release, directly or transitively, through `supersedes` alone.
  // A cycle left after that runs through a relation edge; it is a relation problem, and its relation edges are
  // dropped, so ordering never fails on relations (RULING-026).
  const graph = relationGraph(sources);
  const releasesOf = new Map<string, string[]>();
  for (const [key, node] of nodes)
    releasesOf.set(node.id, [...(releasesOf.get(node.id) ?? []), key]);
  const superseded = new Map<string, Set<string>>();
  const supersededBy = (from: string): Set<string> => {
    let reached = superseded.get(from);
    if (reached) return reached;
    reached = new Set<string>();
    const stack = [...before.get(from)!];
    while (stack.length) {
      const k = stack.pop()!;
      if (reached.has(k)) continue;
      reached.add(k);
      stack.push(...before.get(k)!);
    }
    superseded.set(from, reached);
    return reached;
  };
  const relationBefore = new Map<string, Set<string>>();
  for (const [key, node] of nodes) {
    const targets = [...graph.orderDeps(node.id)].flatMap(
      (id) => releasesOf.get(id) ?? [],
    );
    relationBefore.set(
      key,
      new Set(
        targets.filter(
          (t) => nodes.get(t)!.date <= node.date && !supersededBy(t).has(key),
        ),
      ),
    );
  }
  const combined = new Map(
    [...nodes.keys()].map((k) => [
      k,
      [...before.get(k)!, ...relationBefore.get(k)!],
    ]),
  );
  const byOrder = (x: string, y: string): number => {
    const n = nodes.get(x)!;
    const m = nodes.get(y)!;
    return cmp(n.date, m.date) || n.rank - m.rank || cmp(n.id, m.id);
  };
  for (const group of components([...nodes.keys()], combined)) {
    if (group.length < 2) continue;
    const members = new Set(group);
    let relation = false;
    for (const k of group) {
      for (const t of relationBefore.get(k)!) {
        if (!members.has(t)) continue;
        relationBefore.get(k)!.delete(t);
        relation = true;
      }
    }
    // A group with no relation edge is a `supersedes` cycle, reported below.
    if (!relation) continue;
    const labels = group.sort(byOrder);
    errors.push({
      path: nodes.get(labels[0]!)!.release.path,
      message: `release order cycle among releases: ${labels.join(", ")}`,
    });
  }
  for (const [key, targets] of relationBefore) {
    for (const t of targets) {
      if (before.get(key)!.has(t)) continue;
      before.get(key)!.add(t);
      after.set(t, [...(after.get(t) ?? []), key]);
    }
  }

  const order: OrderedRelease[] = [];
  const ready = new Set(
    [...nodes.keys()].filter((k) => before.get(k)!.size === 0),
  );
  const remaining = new Set(nodes.keys());
  while (ready.size) {
    let best: string | undefined;
    for (const k of ready) {
      const n = nodes.get(k)!;
      const b = best === undefined ? undefined : nodes.get(best)!;
      if (
        !b ||
        cmp(n.date, b.date) < 0 ||
        (n.date === b.date &&
          (n.rank < b.rank || (n.rank === b.rank && cmp(n.id, b.id) < 0)))
      ) {
        best = k;
      }
    }
    const k = best!;
    ready.delete(k);
    remaining.delete(k);
    const { source, release, key } = nodes.get(k)!;
    if (!skip.has(key)) order.push({ source, release, key });
    for (const next of after.get(k) ?? []) {
      const deps = before.get(next)!;
      deps.delete(k);
      if (deps.size === 0 && remaining.has(next)) ready.add(next);
    }
  }

  // Whatever is left is in a cycle or downstream of one. Report cycle members once.
  if (remaining.size) {
    const left = [...remaining].sort();
    const inCycle = left.filter((k) => reaches(k, k, before, remaining));
    const keys = inCycle.length ? inCycle : left;
    const first = nodes.get(keys[0]!)!;
    errors.push({
      path: first.release.path,
      message: `supersedes cycle among releases: ${keys.join(", ")}`,
    });
  }
  return { order, errors };
}

/** True when `target` is reachable from `from` through `before` edges within `within`. */
function reaches(
  from: string,
  target: string,
  before: Map<string, Set<string>>,
  within: Set<string>,
): boolean {
  const seen = new Set<string>();
  const stack = [...before.get(from)!].filter((k) => within.has(k));
  while (stack.length) {
    const k = stack.pop()!;
    if (k === target) return true;
    if (seen.has(k)) continue;
    seen.add(k);
    for (const p of before.get(k)!) if (within.has(p)) stack.push(p);
  }
  return false;
}
