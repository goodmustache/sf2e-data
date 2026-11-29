// SPDX-License-Identifier: Apache-2.0
// Reference closure (DATA-011): every entity id an entity names must exist in
// the resolved state. Ported from sf2e-schema test/model.test.ts (CLOSURE_KEYS
// and friends); docs/model.md "Reference closure" is the authority.
import type { Json } from "./load.ts";
import type { Resolved } from "./state.ts";
import type { ValidationError } from "./validate.ts";

/**
 * Entity-id keys in the reference closure (JSON names; `parent.key` means `key`
 * directly under `parent`).
 */
const CLOSURE_KEYS = [
  "entityId", "targetId", "ancestryId", "classId", "conditionId", "featureIds", "spellIds", "traditions",
  "traditionId", "movementId", "senseId", "damageTypeId", "groupId", "overrides", "explicit.ids",
  "grantLanguage.fixed",
];
const CLOSURE_KEY_SET = new Set(CLOSURE_KEYS);
// Id-shaped keys that name something local to an entity (or a source), not an entity.
const LOCAL_ID_KEYS = new Set(["choiceId", "choiceIds", "toggleId", "sourceId"]);
// Selector targets whose key is an entity id.
const ENTITY_KEY_TARGETS = new Set([
  "SELECTOR_TARGET_SKILL", "SELECTOR_TARGET_SPEED", "SELECTOR_TARGET_STRIKE_ATTACK", "SELECTOR_TARGET_STRIKE_DAMAGE",
]);
// Term kinds whose value is an entity id.
const ENTITY_VALUE_TERMS = new Set([
  "TERM_KIND_SELF_CONDITION", "TERM_KIND_HAS_ENTITY", "TERM_KIND_WEAPON_GROUP", "TERM_KIND_CHOICE_EQUALS",
]);
// Term kinds whose value is a trait name (`trait.<name>` must exist).
const TRAIT_VALUE_TERMS = new Set([
  "TERM_KIND_SELF_TRAIT", "TERM_KIND_EFFECT_TRAIT", "TERM_KIND_ACTION_TRAIT", "TERM_KIND_ITEM_TRAIT",
  "TERM_KIND_TARGET_TRAIT",
]);

function walk(node: unknown, parent: string, out: Set<string>, stray: string[]): void {
  const add = (v: unknown): void => {
    if (typeof v === "string") out.add(v);
    else if (Array.isArray(v)) v.forEach(add);
  };
  const addTrait = (v: unknown): void => {
    if (typeof v === "string") out.add(`trait.${v}`);
    else if (typeof v === "object" && v !== null && typeof (v as { name?: unknown }).name === "string") {
      out.add(`trait.${(v as { name: string }).name}`);
    }
  };
  if (Array.isArray(node)) {
    for (const n of node) walk(n, parent, out, stray);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const obj = node as Record<string, unknown>;
  if (typeof obj.kind === "string" && ENTITY_VALUE_TERMS.has(obj.kind)) add(obj.value);
  if (typeof obj.kind === "string" && TRAIT_VALUE_TERMS.has(obj.kind)) addTrait(obj.value);
  if (typeof obj.target === "string" && ENTITY_KEY_TARGETS.has(obj.target)) add(obj.key);
  for (const [k, v] of Object.entries(obj)) {
    if (CLOSURE_KEY_SET.has(k) || CLOSURE_KEY_SET.has(`${parent}.${k}`)) add(v);
    else if (k === "traits" && Array.isArray(v)) v.forEach(addTrait);
    else if (k === "trait" && typeof v === "string") addTrait(v);
    else if (/Ids?$/.test(k) && !LOCAL_ID_KEYS.has(k)) stray.push(k);
    walk(v, k, out, stray);
  }
}

/** Every entity id `node` references, plus id-like keys the closure list does not know. */
export function collectRefs(node: unknown): { refs: Set<string>; stray: string[] } {
  const refs = new Set<string>();
  const stray: string[] = [];
  walk(node, "", refs, stray);
  return { refs, stray };
}

/**
 * The file to blame for something in a resolved entity: the latest contributor
 * (`Resolved.contributors`) whose own JSON `holds` it, falling back to the
 * entity's `path` (its last writer). Shared by the closure and spellcasting checks.
 */
export function latestContributor(
  entity: Pick<Resolved, "json" | "path"> & Partial<Pick<Resolved, "contributors">>,
  holds: (json: Json) => boolean,
): string {
  return entity.contributors?.findLast((c) => holds(c.json))?.path ?? entity.path;
}

export interface ClosureOptions {
  /** Ids to tolerate: they belong to releases skipped because a file failed. */
  tainted?: ReadonlySet<string>;
  /**
   * Set when checking the final state. A missing id in this set is reported as
   * having been removed; any other missing id is reported as unknown.
   */
  everDefined?: ReadonlySet<string>;
  /**
   * `${path}\0${id}` (and `${path}\0key:${key}` for id-like keys) pairs already
   * reported. Every call adds the pairs it reports, and skips a pair already present,
   * so an id or key reported at its release is not reported again on the same file
   * by the final-state check.
   */
  reported?: Set<string>;
}

/**
 * Reference errors for `entities` against `available`. A missing id (or an id-like key) is reported on
 * the latest contributor whose own JSON contains it (`Resolved.contributors`),
 * falling back to the entity's `path`; with `everDefined`, an id in it is reported
 * as removed and any other as unknown. Identical (path, message) pairs appear once,
 * and (path, id) pairs in `reported` are skipped.
 */
export function closureErrors(
  entities: Iterable<Pick<Resolved, "json" | "path"> & Partial<Pick<Resolved, "contributors">>>,
  available: ReadonlyMap<string, unknown>,
  { tainted = new Set(), everDefined, reported = new Set() }: ClosureOptions = {},
): ValidationError[] {
  const seen = new Set<string>();
  const errors: ValidationError[] = [];
  const report = (path: string, message: string): void => {
    const k = `${path}\0${message}`;
    if (seen.has(k)) return;
    seen.add(k);
    errors.push({ path, message });
  };
  for (const entity of entities) {
    const { refs, stray } = collectRefs(entity.json);
    for (const key of stray) {
      const where = latestContributor(entity, (j) => collectRefs(j).stray.includes(key));
      const pair = `${where}\0key:${key}`;
      if (reported.has(pair)) continue;
      reported.add(pair);
      report(where, `unknown id-like key \`${key}\`; closure list out of date`);
    }
    for (const id of refs) {
      if (available.has(id) || tainted.has(id)) continue;
      const where = latestContributor(entity, (j) => collectRefs(j).refs.has(id));
      const pair = `${where}\0${id}`;
      if (reported.has(pair)) continue;
      reported.add(pair);
      report(
        where,
        everDefined?.has(id)
          ? `references \`${id}\`, which no longer exists after all releases apply`
          : `references unknown id \`${id}\``,
      );
    }
  }
  return errors;
}
