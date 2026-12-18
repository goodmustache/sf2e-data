// SPDX-License-Identifier: Apache-2.0
// Reference closure (DATA-011): every entity id an entity names must exist in
// the resolved state. Ported from sf2e-schema test/model.test.ts (CLOSURE_KEYS
// and friends); docs/model.md "Reference closure" is the authority.
import type { Json } from "./load.ts";
import { enumDesc } from "./schema.ts";
import type { Resolved } from "./state.ts";
import type { ValidationError } from "./validate.ts";

/**
 * Entity-id keys in the reference closure (JSON names; `parent.key` means `key`
 * directly under `parent`).
 */
const CLOSURE_KEYS = [
  "entityId",
  "targetId",
  "ancestryId",
  "classId",
  "conditionId",
  "featureIds",
  "spellIds",
  "traditions",
  "traditionId",
  "movementId",
  "senseId",
  "damageTypeId",
  "groupId",
  "overrides",
  "explicit.ids",
  "grantLanguage.fixed",
  "divineSkillIds",
];
const CLOSURE_KEY_SET = new Set(CLOSURE_KEYS);
// Id-shaped keys that name something local to an entity (or a source), not an entity.
const LOCAL_ID_KEYS = new Set([
  "choiceId",
  "choiceIds",
  "toggleId",
  "sourceId",
]);
// Selector targets whose key is an entity id.
const ENTITY_KEY_TARGETS = new Set([
  "SELECTOR_TARGET_SKILL",
  "SELECTOR_TARGET_SPEED",
  "SELECTOR_TARGET_STRIKE_ATTACK",
  "SELECTOR_TARGET_STRIKE_DAMAGE",
]);
// Term kinds whose value is an entity id.
const ENTITY_VALUE_TERMS = new Set([
  "TERM_KIND_SELF_CONDITION",
  "TERM_KIND_HAS_ENTITY",
  "TERM_KIND_WEAPON_GROUP",
  "TERM_KIND_CHOICE_EQUALS",
]);
// Term kinds whose value is a trait name (`trait.<name>` must exist).
const TRAIT_VALUE_TERMS = new Set([
  "TERM_KIND_SELF_TRAIT",
  "TERM_KIND_EFFECT_TRAIT",
  "TERM_KIND_ACTION_TRAIT",
  "TERM_KIND_ITEM_TRAIT",
  "TERM_KIND_TARGET_TRAIT",
]);

function walk(
  node: unknown,
  parent: string,
  out: Set<string>,
  stray: string[],
): void {
  const add = (v: unknown): void => {
    if (typeof v === "string") out.add(v);
    else if (Array.isArray(v)) v.forEach(add);
  };
  const addTrait = (v: unknown): void => {
    if (typeof v === "string") out.add(`trait.${v}`);
    else if (
      typeof v === "object" &&
      v !== null &&
      typeof (v as { name?: unknown }).name === "string"
    ) {
      out.add(`trait.${(v as { name: string }).name}`);
    }
  };
  if (Array.isArray(node)) {
    for (const n of node) walk(n, parent, out, stray);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const obj = node as Record<string, unknown>;
  if (typeof obj.kind === "string" && ENTITY_VALUE_TERMS.has(obj.kind))
    add(obj.value);
  if (typeof obj.kind === "string" && TRAIT_VALUE_TERMS.has(obj.kind))
    addTrait(obj.value);
  if (typeof obj.target === "string" && ENTITY_KEY_TARGETS.has(obj.target))
    add(obj.key);
  if ("grantSanctification" in obj)
    ["trait.holy", "trait.unholy"].forEach((r) => out.add(r));
  for (const [k, v] of Object.entries(obj)) {
    if (CLOSURE_KEY_SET.has(k) || CLOSURE_KEY_SET.has(`${parent}.${k}`)) add(v);
    else if ((k === "traits" || k === "featTraits") && Array.isArray(v))
      v.forEach(addTrait);
    else if (
      (k === "trait" || k === "lineageTrait" || k === "classTrait") &&
      typeof v === "string"
    )
      addTrait(v);
    else if (/Ids?$/.test(k) && !LOCAL_ID_KEYS.has(k)) stray.push(k);
    walk(v, k, out, stray);
  }
}

/** Every entity id `node` references, plus id-like keys the closure list does not know. */
export function collectRefs(node: unknown): {
  refs: Set<string>;
  stray: string[];
} {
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
  entity: Pick<Resolved, "json" | "path"> &
    Partial<Pick<Resolved, "contributors">>,
  holds: (json: Json) => boolean,
): string {
  return (
    entity.contributors?.findLast((c) => holds(c.json))?.path ?? entity.path
  );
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
  /**
   * Set when `available` is the state of the selection a release's source implies
   * (DATA-011): `defined` is the state of every source as of that release, and a
   * missing id in it is reported as defined only outside the sources `sourceId`
   * builds on.
   */
  outside?: { defined: ReadonlyMap<string, unknown>; sourceId: string };
  /**
   * Set, with `everDefined`, when `available` is the whole implied selection of
   * this source (DATA-011): a removed id is reported as gone from that selection.
   */
  selection?: string;
}

/**
 * Reference errors for `entities` against `available`. A missing id (or an id-like key) is reported on
 * the latest contributor whose own JSON contains it (`Resolved.contributors`),
 * falling back to the entity's `path`; with `everDefined`, an id in it is reported
 * as removed and any other as unknown; with `outside`, an id it defines is reported as outside the
 * release's sources. Identical (path, message) pairs appear once,
 * and (path, id) pairs in `reported` are skipped.
 */
export function closureErrors(
  entities: Iterable<
    Pick<Resolved, "json" | "path"> & Partial<Pick<Resolved, "contributors">>
  >,
  available: ReadonlyMap<string, unknown>,
  {
    tainted = new Set(),
    everDefined,
    reported = new Set(),
    outside,
    selection,
  }: ClosureOptions = {},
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
      const where = latestContributor(entity, (j) =>
        collectRefs(j).stray.includes(key),
      );
      const pair = `${where}\0key:${key}`;
      if (reported.has(pair)) continue;
      reported.add(pair);
      report(where, `unknown id-like key \`${key}\`; closure list out of date`);
    }
    for (const id of refs) {
      if (available.has(id) || tainted.has(id)) continue;
      const where = latestContributor(entity, (j) =>
        collectRefs(j).refs.has(id),
      );
      const pair = `${where}\0${id}`;
      if (reported.has(pair)) continue;
      reported.add(pair);
      report(
        where,
        everDefined?.has(id)
          ? selection !== undefined
            ? `references \`${id}\`, which no longer exists in the releases \`${selection}\` builds on after they all apply`
            : `references \`${id}\`, which no longer exists after all releases apply`
          : outside?.defined.has(id)
            ? `references \`${id}\`, which only releases outside those \`${outside.sourceId}\` builds on as of its release define`
            : `references unknown id \`${id}\``,
      );
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Entity-local rules and reference conventions (DATA-013, DATA-015), and
// spellcasting ids (DATA-014). docs/model.md "Reference conventions", "Toggles",
// "Choices and spellcasting" are the authority.
// ---------------------------------------------------------------------------

const enumNames = (name: string): Set<string> =>
  new Set(
    enumDesc(name)
      .values.filter((v) => v.number !== 0)
      .map((v) => v.name),
  );
const WEAPON_CATEGORIES = enumNames("WeaponCategory");
const ARMOR_CATEGORIES = enumNames("ArmorCategory");
const ATTRIBUTES = enumNames("Attribute");

const ENTITY_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
const isObj = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const hasPrefix = (v: string, prefix: string): boolean =>
  ENTITY_ID.test(v) && v.startsWith(`${prefix}.`);

/** Calls `fn` on every object in `node`, depth first. */
function visit(node: unknown, fn: (o: Json) => void): void {
  if (Array.isArray(node)) node.forEach((n) => visit(n, fn));
  else if (isObj(node)) {
    fn(node);
    Object.values(node).forEach((n) => visit(n, fn));
  }
}

/** Non-empty `Selector.key` must follow the table; the message names what is expected, or null when fine. */
function selectorKeyProblem(target: string, key: string): string | null {
  if (key === "") {
    return [
      "SELECTOR_TARGET_SAVE",
      "SELECTOR_TARGET_SKILL",
      "SELECTOR_TARGET_WEAPON_PROFICIENCY",
      "SELECTOR_TARGET_ARMOR_PROFICIENCY",
    ].includes(target)
      ? "a key (this target requires one)"
      : null;
  }
  const entity = (prefix: string): string | null =>
    hasPrefix(key, prefix) ? null : `a \`${prefix}.<x>\` entity id`;
  switch (target) {
    // Rules: Starfinder Player Core › Playing the Game › Checks › Defenses › Saving Throws
    case "SELECTOR_TARGET_SAVE":
      return ["fortitude", "reflex", "will"].includes(key)
        ? null
        : "`fortitude`, `reflex` or `will`";
    case "SELECTOR_TARGET_SKILL":
      return entity("skill");
    case "SELECTOR_TARGET_SPEED":
      return entity("movement");
    case "SELECTOR_TARGET_STRIKE_ATTACK":
    case "SELECTOR_TARGET_STRIKE_DAMAGE":
      return entity("item");
    case "SELECTOR_TARGET_WEAPON_PROFICIENCY":
      return WEAPON_CATEGORIES.has(key) ? null : "a `WeaponCategory` enum name";
    case "SELECTOR_TARGET_ARMOR_PROFICIENCY":
      return ARMOR_CATEGORIES.has(key) ? null : "an `ArmorCategory` enum name";
    case "SELECTOR_TARGET_ATTRIBUTE_CHECK":
      return ATTRIBUTES.has(key) ? null : "an `Attribute` enum name";
    case "SELECTOR_TARGET_SPELL_ATTACK":
    case "SELECTOR_TARGET_SPELL_DC":
      return null; // checked against granted ids by `spellcastingErrors`
    default:
      return "no key (this target takes no key)";
  }
}

export interface EntityLocalOptions {
  /**
   * The entity is a PATCH partial: skip the rules that need the whole entity
   * (a `choiceId` or `TOGGLE_ACTIVE` value resolving inside the entity).
   */
  partial?: boolean;
}

/** DATA-013 and DATA-015 problems in one entity (or PATCH partial). Messages name no file. */
export function entityLocalErrors(
  entity: Json,
  { partial = false }: EntityLocalOptions = {},
): string[] {
  const errors: string[] = [];
  const choiceIds = new Set<string>();
  const choiceSets = new Map<string, Json>();
  const toggleIds = new Set<string>();
  const effectIds = new Set<string>();
  const spellIds = new Set<string>();
  // Pass 1: effects and ChoiceSets. `Effect` occurs only at `Entity.effects` (a PATCH partial may omit it).
  const effects = Array.isArray(entity.effects)
    ? entity.effects.filter(isObj)
    : [];
  for (const o of effects) {
    const activation = str(o.activation);
    const id = str(o.id);
    if (id !== "") {
      if (effectIds.has(id)) errors.push(`duplicate effect id \`${id}\``);
      effectIds.add(id);
    }
    const toggled = activation === "ACTIVATION_TOGGLED";
    const shown = activation || "unset";
    if (toggled && str(o.toggleId) === "")
      errors.push(
        `effect with activation ACTIVATION_TOGGLED requires \`toggleId\``,
      );
    if (!toggled && str(o.toggleId) !== "")
      errors.push(
        `\`toggleId\` is set but activation is ${shown}, not ACTIVATION_TOGGLED`,
      );
    if (!toggled && str(o.label) !== "")
      errors.push(
        `\`label\` is set but activation is ${shown}, not ACTIVATION_TOGGLED`,
      );
    if (isObj(o.grantSpellcasting) && str(o.grantSpellcasting.id) !== "") {
      const sid = str(o.grantSpellcasting.id);
      if (spellIds.has(sid))
        errors.push(
          `GrantSpellcasting id \`${sid}\` is granted more than once in this entity`,
        );
      spellIds.add(sid);
    }
    if (str(o.toggleId) !== "") toggleIds.add(str(o.toggleId));
    // effect.proto: matchesChoice names a ChoiceSet in an *earlier* effect (choiceIds holds only those so far).
    if (
      isObj(o.choiceSet) &&
      isObj(o.choiceSet.filter) &&
      str(o.choiceSet.filter.matchesChoice) !== ""
    ) {
      const m = str(o.choiceSet.filter.matchesChoice);
      if (!partial && !choiceIds.has(m))
        errors.push(
          `ChoiceFilter matchesChoice \`${m}\` names no earlier ChoiceSet in this entity`,
        );
    }
    if (isObj(o.choiceSet) && str(o.choiceSet.id) !== "") {
      const cid = str(o.choiceSet.id);
      if (choiceIds.has(cid)) errors.push(`duplicate ChoiceSet id \`${cid}\``);
      choiceIds.add(cid);
      choiceSets.set(cid, o.choiceSet);
    }
  }
  const needChoice = (cid: string, what: string): void => {
    if (!partial && !choiceIds.has(cid))
      errors.push(`${what} \`${cid}\` names no ChoiceSet in this entity`);
  };
  // Pass 2: conventions, and ids that must resolve inside the entity.
  visit(entity, (o) => {
    const kind = str(o.kind);
    if (
      isObj(o.grantSpellcasting) &&
      Array.isArray(o.grantSpellcasting.choiceIds)
    ) {
      for (const c of o.grantSpellcasting.choiceIds)
        if (typeof c === "string")
          needChoice(c, "GrantSpellcasting choiceIds entry");
    }
    if (isObj(o.grantEntity) && str(o.grantEntity.choiceId) !== "")
      needChoice(str(o.grantEntity.choiceId), "GrantEntity choiceId");
    if (isObj(o.grantProficiency) && str(o.grantProficiency.choiceId) !== "") {
      needChoice(str(o.grantProficiency.choiceId), "GrantProficiency choiceId");
    }
    if (isObj(o.grantFeatPool) && str(o.grantFeatPool.fromChoice) !== "") {
      const from = str(o.grantFeatPool.fromChoice);
      needChoice(from, "GrantFeatPool fromChoice");
      const set = choiceSets.get(from);
      if (!partial && set && !picksAncestry(set))
        errors.push(
          `GrantFeatPool fromChoice \`${from}\` names a ChoiceSet that does not pick an ancestry`,
        );
    }
    if (isObj(o.grantEntity) && Array.isArray(o.grantEntity.presets)) {
      for (const p of o.grantEntity.presets)
        if (isObj(p) && str(p.fromChoice) !== "")
          needChoice(str(p.fromChoice), "ChoicePreset fromChoice");
    }
    if (str(o.target).startsWith("SELECTOR_TARGET_")) {
      const problem = selectorKeyProblem(o.target as string, str(o.key));
      if (problem)
        errors.push(
          `selector ${str(o.target)} has key \`${str(o.key)}\`; expected ${problem}`,
        );
    }
    if (kind.startsWith("TERM_KIND_"))
      termErrors(
        o,
        kind,
        errors,
        needChoice,
        partial ? undefined : toggleIds,
        partial ? undefined : choiceSets,
      );
    if (kind.startsWith("REF_KIND_")) {
      if (kind === "REF_KIND_CONDITION_VALUE") {
        if (str(o.entityId) === "")
          errors.push("REF_KIND_CONDITION_VALUE requires `entityId`");
        else if (!hasPrefix(str(o.entityId), "condition")) {
          errors.push(
            `REF_KIND_CONDITION_VALUE entityId \`${str(o.entityId)}\` is not a \`condition.<x>\` entity id`,
          );
        }
      }
      if (kind === "REF_KIND_CHOICE") {
        if (str(o.choiceId) === "")
          errors.push("REF_KIND_CHOICE requires `choiceId`");
        else needChoice(str(o.choiceId), "REF_KIND_CHOICE choiceId");
      }
    }
  });
  return errors;
}

/** A ChoiceSet picks an ancestry when its explicit ids are all `ancestry.<x>` or its filter's kind is ENTITY_KIND_ANCESTRY. */
function picksAncestry(set: Json): boolean {
  if (isObj(set.filter) && set.filter.kind === "ENTITY_KIND_ANCESTRY")
    return true;
  const ids =
    isObj(set.explicit) && Array.isArray(set.explicit.ids)
      ? set.explicit.ids
      : [];
  return (
    ids.length > 0 &&
    ids.every((id) => typeof id === "string" && hasPrefix(id, "ancestry"))
  );
}

function termErrors(
  t: Json,
  kind: string,
  errors: string[],
  needChoice: (cid: string, what: string) => void,
  toggleIds: Set<string> | undefined,
  choiceSets: ReadonlyMap<string, Json> | undefined,
): void {
  const value = str(t.value);
  const expect = (ok: boolean, what: string): void => {
    if (!ok) errors.push(`${kind} value \`${value}\` is not ${what}`);
  };
  switch (kind) {
    case "TERM_KIND_SELF_CONDITION":
      expect(hasPrefix(value, "condition"), "a `condition.<x>` entity id");
      break;
    case "TERM_KIND_HAS_ENTITY":
      expect(ENTITY_ID.test(value), "an entity id");
      break;
    case "TERM_KIND_WEAPON_GROUP":
      expect(
        hasPrefix(value, "weapon-group"),
        "a `weapon-group.<x>` entity id",
      );
      break;
    case "TERM_KIND_WEAPON_CATEGORY":
      expect(WEAPON_CATEGORIES.has(value), "a `WeaponCategory` enum name");
      break;
    case "TERM_KIND_ARMOR_CATEGORY":
      expect(ARMOR_CATEGORIES.has(value), "an `ArmorCategory` enum name");
      break;
    case "TERM_KIND_CHOICE_EQUALS":
      expect(ENTITY_ID.test(value), "an entity id");
      if (str(t.choiceId) === "")
        errors.push("TERM_KIND_CHOICE_EQUALS requires `choiceId`");
      else needChoice(str(t.choiceId), "Term choiceId");
      break;
    case "TERM_KIND_CHOICE_OPTION": {
      const cid = str(t.choiceId);
      if (cid === "") {
        errors.push("TERM_KIND_CHOICE_OPTION requires `choiceId`");
        break;
      }
      needChoice(cid, "Term choiceId");
      const set = choiceSets?.get(cid);
      if (!set) break;
      const options =
        isObj(set.optionList) && Array.isArray(set.optionList.options)
          ? set.optionList.options
          : undefined;
      if (!options)
        errors.push(
          `Term choiceId \`${cid}\` names a ChoiceSet with no optionList`,
        );
      else if (!options.some((op) => isObj(op) && str(op.id) === value)) {
        errors.push(
          `TERM_KIND_CHOICE_OPTION value \`${value}\` is not an option of ChoiceSet \`${cid}\``,
        );
      }
      break;
    }
    case "TERM_KIND_TOGGLE_ACTIVE":
      if (value === "")
        errors.push("TERM_KIND_TOGGLE_ACTIVE requires `value` (a toggleId)");
      else if (toggleIds && !toggleIds.has(value))
        errors.push(
          `TERM_KIND_TOGGLE_ACTIVE names toggle \`${value}\`, which no effect in this entity declares`,
        );
      break;
    case "TERM_KIND_PROFICIENCY_AT_LEAST":
      if (!isObj(t.selector))
        errors.push("TERM_KIND_PROFICIENCY_AT_LEAST requires `selector`");
      if (str(t.rank) === "")
        errors.push("TERM_KIND_PROFICIENCY_AT_LEAST requires `rank`");
      break;
    default:
      break;
  }
}

/** Every `grantSpellcasting.id` string anywhere in `node` (defensive: `node` may not be schema-valid). */
export function grantedSpellcastingIds(node: unknown): Set<string> {
  const ids = new Set<string>();
  visit(node, (o) => {
    if (
      isObj(o.grantSpellcasting) &&
      typeof o.grantSpellcasting.id === "string" &&
      o.grantSpellcasting.id !== ""
    )
      ids.add(o.grantSpellcasting.id);
  });
  return ids;
}

const isSpellSelector = (o: Json): boolean =>
  o.target === "SELECTOR_TARGET_SPELL_ATTACK" ||
  o.target === "SELECTOR_TARGET_SPELL_DC";

/** Every non-empty SPELL_ATTACK / SPELL_DC selector key anywhere in `node`. */
function spellSelectorKeys(node: unknown): Set<string> {
  const keys = new Set<string>();
  visit(node, (o) => {
    if (isSpellSelector(o) && str(o.key) !== "") keys.add(str(o.key));
  });
  return keys;
}

/**
 * DATA-014: `GrantSpellcasting.id` is unique across the final state, and every
 * SPELL_ATTACK / SPELL_DC key (when set) names a granted id. Grants are collected
 * from every entity, but errors are never reported on entities in `tainted`.
 * `toleratedIds` are grant ids known to exist in skipped releases. Errors name
 * the latest contributor whose own JSON holds the grant id or selector key
 * (`latestContributor`), not just the last writer. (Same-entity duplicates are `entityLocalErrors`'.)
 */
export function spellcastingErrors(
  final: ReadonlyMap<string, Resolved>,
  tainted: ReadonlySet<string> = new Set(),
  toleratedIds: ReadonlySet<string> = new Set(),
): ValidationError[] {
  const errors: ValidationError[] = [];
  const grants = new Map<string, Map<string, string>>(); // spellcasting id -> entity id -> path
  const keyed: { path: string; key: string }[] = [];
  for (const [entityId, resolved] of final) {
    visit(resolved.json, (o) => {
      if (isObj(o.grantSpellcasting) && str(o.grantSpellcasting.id) !== "") {
        const id = str(o.grantSpellcasting.id);
        const byEntity = grants.get(id) ?? new Map<string, string>();
        byEntity.set(
          entityId,
          latestContributor(resolved, (j) => grantedSpellcastingIds(j).has(id)),
        );
        grants.set(id, byEntity);
      }
      if (!tainted.has(entityId) && isSpellSelector(o) && str(o.key) !== "") {
        const key = str(o.key);
        keyed.push({
          path: latestContributor(resolved, (j) =>
            spellSelectorKeys(j).has(key),
          ),
          key,
        });
      }
    });
  }
  for (const [id, byEntity] of grants) {
    if (byEntity.size < 2) continue;
    for (const [entityId, path] of byEntity) {
      if (tainted.has(entityId)) continue;
      const others = [...byEntity.keys()]
        .filter((e) => e !== entityId)
        .join("`, `");
      errors.push({
        path,
        message: `GrantSpellcasting id \`${id}\` is also granted by \`${others}\`; ids are unique across the character`,
      });
    }
  }
  for (const { path, key } of keyed) {
    if (!grants.has(key) && !toleratedIds.has(key))
      errors.push({
        path,
        message: `spell selector key \`${key}\` names no GrantSpellcasting id`,
      });
  }
  return errors;
}

/** Every `[entityId, choiceId]` of a `GrantEntity` preset anywhere in `node`. */
function presetPairs(node: unknown): [string, string][] {
  const out: [string, string][] = [];
  visit(node, (o) => {
    if (
      !isObj(o.grantEntity) ||
      !Array.isArray(o.grantEntity.presets) ||
      str(o.grantEntity.entityId) === ""
    )
      return;
    for (const p of o.grantEntity.presets)
      if (isObj(p) && str(p.choiceId) !== "")
        out.push([str(o.grantEntity.entityId), str(p.choiceId)]);
  });
  return out;
}

/**
 * DATA-013: `ChoicePreset.choiceId` names a `ChoiceSet` of the granted entity, in
 * the final state. A granted entity that is missing (the closure reports it) or in
 * `tainted` is skipped; errors name the latest contributor whose own JSON holds the preset.
 */
export function presetChoiceErrors(
  final: ReadonlyMap<string, Resolved>,
  tainted: ReadonlySet<string> = new Set(),
): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const [entityId, resolved] of final) {
    if (tainted.has(entityId)) continue;
    for (const [target, choiceId] of presetPairs(resolved.json)) {
      const granted = final.get(target);
      if (!granted || tainted.has(target)) continue;
      const sets = new Set<string>();
      visit(granted.json, (o) => {
        if (isObj(o.choiceSet) && str(o.choiceSet.id) !== "")
          sets.add(str(o.choiceSet.id));
      });
      if (sets.has(choiceId)) continue;
      const path = latestContributor(resolved, (j) =>
        presetPairs(j).some(([t, c]) => t === target && c === choiceId),
      );
      errors.push({
        path,
        message: `ChoicePreset choiceId \`${choiceId}\` names no ChoiceSet of the granted entity \`${target}\``,
      });
    }
  }
  return errors;
}
