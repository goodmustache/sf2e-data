// SPDX-License-Identifier: Apache-2.0
// Resolved state (DATA-012): folds ordered releases into entity id -> latest
// version. Within a release, entities apply first, then overrides in targetId
// order (sf2e-schema docs/model.md "Overrides", "Release order"). Sources are
// additive: a same-id define from another source collides unless it revises the
// owner (DATA-026), and an override applies only within its scope (DATA-027).
import { basename, dirname, relative, sep } from "node:path";
import type { DescField, DescMessage } from "@bufbuild/protobuf";
import { sortedOverrides } from "./assemble.ts";
import type { Json, LoadedRelease } from "./load.ts";
import type { OrderedRelease } from "./order.ts";
import { type RelationGraph, relationGraph } from "./relations.ts";
import { BODY_MEMBERS, bodyMemberOf, messageDesc } from "./schema.ts";
import type { ValidationError } from "./validate.ts";

export interface Resolved {
  json: Json;
  /** The file that last set the entity (an entity file or an override file). */
  path: string;
  /**
   * The files that built the entity, oldest first: the defining file (reset by
   * each REPLACE), then each PATCH with its masked subset, and the entity
   * `after` each. Used to report a final-state problem on the file that wrote it.
   */
  contributors: Contributor[];
}

export interface Contributor {
  path: string;
  json: Json;
  after: Json;
}

const isObj = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const LOWER_CAMEL = /^[a-z][a-zA-Z0-9]*$/;

/**
 * Problems with a PATCH `fieldMask` against `Entity`: each path is lowerCamelCase,
 * exists (every segment but the last a message field), is not `id`, and names
 * `targetBody` when it names a body member. `targetBody` undefined skips that last check.
 */
export function fieldMaskErrors(
  mask: string,
  targetBody: string | undefined,
): string[] {
  const errors: string[] = [];
  const entity = messageDesc("Entity");
  const bodies = new Set(BODY_MEMBERS.map((m) => m.json));
  for (const path of mask.split(",")) {
    const segs = path.split(".");
    let desc: DescMessage | undefined = entity;
    let problem: string | undefined;
    for (const [i, seg] of segs.entries()) {
      if (!LOWER_CAMEL.test(seg)) {
        problem = `segment \`${seg}\` is not lowerCamelCase`;
        break;
      }
      const field: DescField | undefined = desc?.fields.find(
        (f) => f.jsonName === seg,
      );
      if (!field) {
        problem = `\`${seg}\` does not exist on ${desc?.name ?? "Entity"}`;
        break;
      }
      if (i < segs.length - 1) {
        if (field.fieldKind !== "message") {
          problem = `\`${seg}\` is not a message field`;
          break;
        }
        desc = field.message;
      }
    }
    const head = segs[0]!;
    if (!problem && segs.length === 1 && head === "id")
      problem = "names `id`, which an override cannot change";
    if (
      !problem &&
      targetBody !== undefined &&
      bodies.has(head) &&
      head !== targetBody
    ) {
      problem = `names body member \`${head}\` but the target's body member is \`${targetBody}\``;
    }
    if (problem) errors.push(`fieldMask path \`${path}\` ${problem}`);
  }
  return errors;
}

/**
 * Copies the `mask` paths from `patch` onto a copy of `target`. A masked path
 * absent from `patch` is deleted from the result.
 */
export function applyPatch(target: Json, patch: Json, mask: string): Json {
  const out = structuredClone(target);
  // Own properties only: a path such as `constructor` must not reach Object.prototype.
  const own = (o: unknown, k: string): unknown =>
    isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined;
  for (const path of mask.split(",")) {
    const segs = path.split(".");
    const last = segs.pop()!;
    let src: unknown = patch;
    for (const s of segs) src = own(src, s);
    const value = own(src, last);
    let dst: Json | undefined = out;
    for (const s of segs) {
      if (!dst) break;
      if (!isObj(own(dst, s))) {
        if (value === undefined) {
          dst = undefined;
          break;
        }
        dst[s] = {};
      }
      dst = dst[s] as Json;
    }
    if (!dst) continue;
    if (value === undefined) delete dst[last];
    else dst[last] = structuredClone(value);
  }
  return out;
}

/**
 * Every entity id defined or targeted by `releases` (releases skipped from the
 * fold because a file failed). Read defensively: string `id` / `targetId` only.
 * A file that failed to parse never reaches `entities` / `overrides`, but its
 * name is its id (`<release>/entities/<prefix>/<id>.yaml`, `<release>/overrides/<targetId>.yaml`),
 * so failed paths under those directories taint their base name too.
 */
export function taintedIds(
  releases: readonly LoadedRelease[],
  failedPaths: ReadonlySet<string> = new Set(),
): Set<string> {
  const ids = new Set<string>();
  for (const r of releases) {
    for (const e of r.entities)
      if (typeof e.data.id === "string") ids.add(e.data.id);
    for (const o of r.overrides)
      if (typeof o.data.targetId === "string") ids.add(o.data.targetId);
    const dir = dirname(r.path);
    for (const p of failedPaths) {
      if (!p.endsWith(".yaml")) continue;
      const rel = relative(dir, p).split(sep);
      const inEntities = rel[0] === "entities" && rel.length === 3;
      const inOverrides = rel[0] === "overrides" && rel.length === 2;
      if (inEntities || inOverrides) ids.add(basename(p, ".yaml"));
    }
  }
  return ids;
}

/** One applied PATCH: the entity just before and just after it. */
export interface AppliedPatch {
  id: string;
  /** The PATCH override file. */
  path: string;
  before: Json;
  after: Json;
}

/**
 * Folds releases in order. `snapshots` maps each release key to the state after
 * it; `final` is the state after the last one. An override whose target is not in
 * the state, or whose fieldMask is bad, is reported and not applied.
 * Override shape is checked per file (tools/validate.ts); a release with a
 * per-file error never reaches the fold. Ids in `tainted` (see `taintedIds`)
 * belong to such releases: an override of an unknown tainted target is not
 * reported (the failed file already was) and not applied. `tainted` is returned
 * so later checks can tolerate references to those ids too. `patches` lists
 * every applied PATCH in fold order, with the entity before and after it.
 * `relations` defaults to the relations of the sources in `order`.
 *
 * An entity's owner is the source of its latest define, and a removed entity keeps
 * it. A define by another source that doesn't revise the owner (DATA-026), and an
 * override outside its scope (DATA-027), are reported and not applied.
 */
export function foldReleases(
  order: OrderedRelease[],
  tainted: ReadonlySet<string> = new Set(),
  relations: RelationGraph = relationGraph([
    ...new Set(order.map((o) => o.source)),
  ]),
): {
  snapshots: Map<string, ReadonlyMap<string, Resolved>>;
  final: ReadonlyMap<string, Resolved>;
  errors: ValidationError[];
  tainted: ReadonlySet<string>;
  patches: AppliedPatch[];
} {
  const errors: ValidationError[] = [];
  const patches: AppliedPatch[] = [];
  const snapshots = new Map<string, ReadonlyMap<string, Resolved>>();
  let state = new Map<string, Resolved>();
  const owners = new Map<string, { source: string; key: string }>();
  for (const { source, release, key } of order) {
    state = new Map(state);
    const sourceId = source.folder;
    for (const e of release.entities) {
      if (typeof e.data.id !== "string") continue;
      const owner = owners.get(e.data.id);
      // Modelling choice: sources are additive, so only the owner's own later release or a source that revises the
      // owner replaces an entity; release order alone never decides between unrelated sources (RULING-026).
      if (
        owner &&
        owner.source !== sourceId &&
        !relations.revisesAll(sourceId).has(owner.source)
      ) {
        errors.push({
          path: e.path,
          message: `\`${e.data.id}\` is already defined by \`${owner.source}\` (release \`${owner.key}\`), which \`${sourceId}\` doesn't revise; this definition is ignored`,
        });
        continue;
      }
      owners.set(e.data.id, { source: sourceId, key });
      state.set(e.data.id, {
        json: e.data,
        path: e.path,
        contributors: [{ path: e.path, json: e.data, after: e.data }],
      });
    }
    for (const o of sortedOverrides(release)) {
      const { targetId, op, entity, fieldMask } = o.data;
      if (typeof targetId !== "string") continue;
      const target = state.get(targetId);
      const isPatch =
        op === "OVERRIDE_OP_PATCH" &&
        isObj(entity) &&
        typeof fieldMask === "string";
      if (!target) {
        if (!tainted.has(targetId)) {
          errors.push({
            path: o.path,
            message: `override target \`${targetId}\` is not defined as of release \`${key}\``,
          });
        }
        // The target-independent fieldMask checks still apply.
        if (isPatch)
          for (const message of fieldMaskErrors(fieldMask, undefined))
            errors.push({ path: o.path, message });
        continue;
      }
      // Modelling choice: an override corrects only its own source, the source it amends, or a source it revises, so
      // an errata and a FAQ of one book both apply, and an errata of a revised book can't overwrite the remaster
      // (RULING-026). Overrides don't change the owner.
      const owner = owners.get(targetId)?.source;
      if (
        owner !== undefined &&
        owner !== sourceId &&
        relations.amends(sourceId) !== owner &&
        !relations.revisesAll(sourceId).has(owner)
      ) {
        errors.push({
          path: o.path,
          message: `override of \`${targetId}\` is out of scope: \`${targetId}\` belongs to \`${owner}\`, which \`${sourceId}\` neither is, amends nor revises; it is not applied`,
        });
        continue;
      }
      if (op === "OVERRIDE_OP_REMOVE") {
        state.delete(targetId);
      } else if (op === "OVERRIDE_OP_REPLACE" && isObj(entity)) {
        state.set(targetId, {
          json: entity,
          path: o.path,
          contributors: [{ path: o.path, json: entity, after: entity }],
        });
      } else if (isPatch) {
        const problems = fieldMaskErrors(fieldMask, bodyMemberOf(target.json));
        for (const message of problems) errors.push({ path: o.path, message });
        if (problems.length === 0) {
          const json = applyPatch(target.json, entity, fieldMask);
          const contributors = [
            ...target.contributors,
            {
              path: o.path,
              json: applyPatch({}, entity, fieldMask),
              after: json,
            },
          ];
          state.set(targetId, { json, path: o.path, contributors });
          patches.push({
            id: targetId,
            path: o.path,
            before: target.json,
            after: json,
          });
        }
      }
    }
    snapshots.set(key, state);
  }
  return { snapshots, final: state, errors, tainted, patches };
}
