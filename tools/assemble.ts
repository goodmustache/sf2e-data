// SPDX-License-Identifier: Apache-2.0
// Assembles the schema `ReleaseBundle` for one source release. The validator
// checks this exact object, and the bundler serializes it (DATA-005, DATA-009).
import type {
  Json,
  LoadedEntity,
  LoadedOverride,
  LoadedRelease,
  LoadedSource,
} from "./load.ts";
import { schemaVersion } from "./schema.ts";

const byString = (a: unknown, b: unknown): number => {
  const x = typeof a === "string" ? a : "";
  const y = typeof b === "string" ? b : "";
  return x < y ? -1 : x > y ? 1 : 0;
};

/** The release's entities in bundle order (by id). */
export const sortedEntities = (release: LoadedRelease): LoadedEntity[] =>
  [...release.entities].sort((a, b) => byString(a.data.id, b.data.id));

/** The release's overrides in bundle order (by targetId). */
export const sortedOverrides = (release: LoadedRelease): LoadedOverride[] =>
  [...release.overrides].sort((a, b) =>
    byString(a.data.targetId, b.data.targetId),
  );

/** `{ schemaVersion, source, release, entities, overrides }`, sorted for determinism. */
export function assembleBundle(
  source: LoadedSource,
  release: LoadedRelease,
): Json {
  return {
    schemaVersion: schemaVersion(),
    source: source.data,
    release: release.data,
    entities: sortedEntities(release).map((e) => e.data),
    overrides: sortedOverrides(release).map((o) => o.data),
  };
}
