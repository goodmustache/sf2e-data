// SPDX-License-Identifier: Apache-2.0
// Release order (DATA-010): topological by `supersedes`, ties broken by
// releaseDate, then source-kind rank, then source id (sf2e-schema docs/model.md). Releases are
// keyed and compared by folder names, which per-file validation requires to equal the data.
import type { LoadedRelease, LoadedSource } from "./load.ts";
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

const str = (v: unknown, fallback: string): string => (typeof v === "string" ? v : fallback);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `<sourceFolder>@<releaseFolder>` for a loaded release. Keys come from folder
 * names only, so a `source.yaml` or `release.yaml` whose id or date disagrees with
 * its folder (reported per file) cannot strand the releases that supersede it.
 */
export function releaseKey(source: LoadedSource, release: LoadedRelease): string {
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
  const nodes = new Map<string, OrderedRelease & { rank: number; id: string; date: string }>();
  for (const source of sources) {
    const id = source.folder;
    const rank = KIND_RANK[str(source.data.kind, "")] ?? Object.keys(KIND_RANK).length;
    for (const release of source.releases) {
      const date = release.folder;
      const key = releaseKey(source, release);
      if (!nodes.has(key)) nodes.set(key, { source, release, key, rank, id, date });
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
      // An incomplete ref is the presence table's error (tools/presence.ts), not an unknown release.
      if (!str(r?.sourceId, "") || !str(r?.releaseDate, "")) continue;
      if (!nodes.has(refKey)) {
        errors.push({ path: node.release.path, message: `supersedes unknown release \`${refKey}\`` });
        continue;
      }
      before.get(key)!.add(refKey);
      after.set(refKey, [...(after.get(refKey) ?? []), key]);
    }
  }

  const order: OrderedRelease[] = [];
  const ready = new Set([...nodes.keys()].filter((k) => before.get(k)!.size === 0));
  const remaining = new Set(nodes.keys());
  while (ready.size) {
    let best: string | undefined;
    for (const k of ready) {
      const n = nodes.get(k)!;
      const b = best === undefined ? undefined : nodes.get(best)!;
      if (!b || cmp(n.date, b.date) < 0 || (n.date === b.date && (n.rank < b.rank || (n.rank === b.rank && cmp(n.id, b.id) < 0)))) {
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
    errors.push({ path: first.release.path, message: `supersedes cycle among releases: ${keys.join(", ")}` });
  }
  return { order, errors };
}

/** True when `target` is reachable from `from` through `before` edges within `within`. */
function reaches(from: string, target: string, before: Map<string, Set<string>>, within: Set<string>): boolean {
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
