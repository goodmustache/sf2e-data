// SPDX-License-Identifier: Apache-2.0
// Reference closure (DATA-011): every entity id an entity names must exist in
// the resolved state. Ported from sf2e-schema test/model.test.ts (CLOSURE_KEYS
// and friends); docs/model.md "Reference closure" is the authority.
import type { Json } from "./load.ts";
import { enumDesc } from "./schema.ts";
import type { Contributor, Resolved } from "./state.ts";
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
  "spellId",
  "traditions",
  "traditionId",
  "prerequisiteSkillId",
  "movementId",
  "senseId",
  "damageTypeId",
  "groupId",
  "overrides",
  "explicit.ids",
  "grantLanguage.fixed",
  "divineSkillIds",
  "skillIds",
  "groupIds",
  "damageTypeIds",
  "itemIds",
  "hasInstalledIds",
  "itemId",
  "baseItemId",
  "unarmedAttackIds",
];
// Keys that hold a list of traits, and keys that hold one, by name or as a `Trait`.
const TRAIT_LIST_KEYS = new Set([
  "traits",
  "featTraits",
  "occupantTraits",
  "removeTraits",
  "addTraits",
]);
const TRAIT_KEYS = new Set(["trait", "lineageTrait", "classTrait"]);
const CLOSURE_KEY_SET = new Set(CLOSURE_KEYS);
// Id-shaped keys that name something local to an entity (or a source), not an entity.
const LOCAL_ID_KEYS = new Set([
  "choiceId",
  "choiceIds",
  "toggleId",
  "sourceId",
  "entryId",
  "entryIds",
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
    else if (TRAIT_LIST_KEYS.has(k) && Array.isArray(v)) v.forEach(addTrait);
    else if (TRAIT_KEYS.has(k)) addTrait(v);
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

/** An entity and, when it was folded, the files that built it (`Resolved.contributors`). */
type Written = Pick<Resolved, "json" | "path"> & {
  contributors?: readonly Contributor[];
};

/**
 * The file to blame for something in a resolved entity: the latest contributor
 * (`Resolved.contributors`) whose own JSON `holds` it, falling back to the
 * entity's `path` (its last writer).
 */
export function latestContributor(
  entity: Pick<Resolved, "json" | "path"> & {
    contributors?: readonly Pick<Contributor, "path" | "json">[];
  },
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
 * Reference errors for `entities` against `available`. A missing id is reported on
 * the latest contributor that holds it or brings the fault about (`latestCause`),
 * an id-like key on the latest one that holds it (`latestContributor`), each
 * falling back to the entity's `path`; with `everDefined`, an id in it is reported
 * as removed and any other as unknown; with `outside`, an id it defines is reported as outside the
 * release's sources. Identical (path, message) pairs appear once,
 * and (path, id) pairs in `reported` are skipped.
 */
export function closureErrors(
  entities: Iterable<Written>,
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
      const where = latestCause(entity, (j) => collectRefs(j).refs.has(id));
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
// spellcasting ids and references (DATA-014, DATA-041). docs/model.md "Reference conventions", "Toggles",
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

/** Calls `fn` on every object in `node`, depth first, with the key it is under (a list's entries have the list's key). */
function visit(
  node: unknown,
  fn: (o: Json, key: string) => void,
  key = "",
): void {
  if (Array.isArray(node)) node.forEach((n) => visit(n, fn, key));
  else if (isObj(node)) {
    fn(node, key);
    Object.entries(node).forEach(([k, n]) => visit(n, fn, k));
  }
}

/** `Selector.key` must follow the table; the message names what is expected, or null when fine. */
function selectorKeyProblem(selector: Json): string | null {
  const target = str(selector.target);
  const key = str(selector.key);
  if (key === "") {
    // On the proficiency targets, the matching `weapon` or `armor` stands in for the key.
    if (
      (target === "SELECTOR_TARGET_WEAPON_PROFICIENCY" &&
        isObj(selector.weapon)) ||
      (target === "SELECTOR_TARGET_ARMOR_PROFICIENCY" && isObj(selector.armor))
    )
      return null;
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
    case "SELECTOR_TARGET_BULK_LIMIT":
      return null; // checked by the schema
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

/** Where choice and toggle references resolve: one `effects` list, or several together. */
interface Scope {
  /** The ChoiceSets by id; more than one when lists that share an id are joined. */
  choiceSets: ReadonlyMap<string, readonly Json[]>;
  toggleIds: ReadonlySet<string>;
  /** How messages name the scope. */
  where: string;
}

const objects = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter(isObj) : [];
const variantsOf = (entity: Json): Json[] =>
  isObj(entity.item) ? objects(entity.item.variants) : [];
/** Every `effects` list of an entity: its own and each item variant's. */
const effectLists = (entity: Json): Json[][] =>
  [entity, ...variantsOf(entity)].map((o) => objects(o.effects));

/** The scope one `effects` list makes; problems within the list go to `errors`. */
function scopeOf(
  effects: readonly Json[],
  where: string,
  suffix: string,
  partial: boolean,
  errors: string[],
): Scope {
  const choiceSets = new Map<string, Json[]>();
  const toggleIds = new Set<string>();
  const effectIds = new Set<string>();
  const spellIds = new Set<string>();
  for (const o of effects) {
    const activation = str(o.activation);
    const id = str(o.id);
    if (id !== "") {
      if (effectIds.has(id))
        errors.push(`duplicate effect id \`${id}\`${suffix}`);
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
    // `modifyItem.area` adds an attack, which the label names.
    const namesArea = isObj(o.modifyItem) && isObj(o.modifyItem.area);
    if (!toggled && !namesArea && str(o.label) !== "")
      errors.push(
        `\`label\` is set but activation is ${shown}, not ACTIVATION_TOGGLED`,
      );
    if (isObj(o.grantSpellcasting) && str(o.grantSpellcasting.id) !== "") {
      const sid = str(o.grantSpellcasting.id);
      if (spellIds.has(sid))
        errors.push(
          `GrantSpellcasting id \`${sid}\` is granted more than once in ${where}`,
        );
      spellIds.add(sid);
    }
    const toggleId = str(o.toggleId);
    if (toggleId !== "") {
      if (toggleIds.has(toggleId))
        errors.push(`duplicate toggle id \`${toggleId}\`${suffix}`);
      toggleIds.add(toggleId);
    }
    if (!isObj(o.choiceSet)) continue;
    // effect.proto: matchesChoice names a ChoiceSet in an *earlier* effect (choiceSets holds only those so far).
    const matches = isObj(o.choiceSet.filter)
      ? str(o.choiceSet.filter.matchesChoice)
      : "";
    if (matches !== "" && !partial && !choiceSets.has(matches))
      errors.push(
        `ChoiceFilter matchesChoice \`${matches}\` names no earlier ChoiceSet in ${where}`,
      );
    const cid = str(o.choiceSet.id);
    if (cid === "") continue;
    if (choiceSets.has(cid))
      errors.push(`duplicate ChoiceSet id \`${cid}\`${suffix}`);
    choiceSets.set(cid, [o.choiceSet]);
  }
  return { choiceSets, toggleIds, where };
}

const REDUNDANT_CHOICES: ReadonlySet<string> = new Set([
  "ON_REDUNDANT_CHOOSE_SKILL",
  "ON_REDUNDANT_CHOOSE_ANY_SKILL",
]);

/** Whether the player picks something in `effect` other than from a ChoiceSet, in a slot with the effect's id. */
function opensSlot(effect: Json): boolean {
  const { grantLanguage, grantProficiency, attributeBoosts } = effect;
  return (
    isObj(effect.grantFeatSlot) ||
    isObj(effect.grantSanctification) ||
    (isObj(grantLanguage) && isObj(grantLanguage.choiceCount)) ||
    (isObj(attributeBoosts) &&
      (objects(attributeBoosts.chooseOneOf).length > 0 ||
        Number(attributeBoosts.freeCount ?? 0) > 0)) ||
    (isObj(grantProficiency) &&
      isObj(grantProficiency.selector) &&
      grantProficiency.selector.target === "SELECTOR_TARGET_SKILL" &&
      REDUNDANT_CHOICES.has(str(grantProficiency.onRedundant)))
  );
}

/** DATA-053: ids that two slots share. An id that is twice among the choices or the effects is a duplicate already. */
function slotErrors(
  effects: readonly Json[],
  subclassSlots: readonly Json[],
  suffix: string,
): string[] {
  const ids = [
    ...subclassSlots.map(({ id }) => str(id)),
    ...new Set(
      effects.map(({ choiceSet }) =>
        isObj(choiceSet) ? str(choiceSet.id) : "",
      ),
    ),
    ...new Set(effects.filter(opensSlot).map(({ id }) => str(id))),
  ].filter((id) => id !== "");
  const shared = new Set(ids.filter((id, i) => ids.indexOf(id) !== i));
  return [...shared].map(
    (id) =>
      `slots share the id \`${id}\`, so the builder opens none of them${suffix}`,
  );
}

/** A scope in which a reference resolves in any of `scopes`. */
function joinScopes(scopes: readonly Scope[], where: string): Scope {
  const choiceSets = new Map<string, Json[]>();
  const toggleIds = new Set<string>();
  for (const scope of scopes) {
    for (const [id, sets] of scope.choiceSets)
      choiceSets.set(id, [...(choiceSets.get(id) ?? []), ...sets]);
    for (const id of scope.toggleIds) toggleIds.add(id);
  }
  return { choiceSets, toggleIds, where };
}

/** One error for each effect of an item, or of its variant `where`, that sets `temporary`. */
const temporaryErrors = (effects: unknown, where: string): string[] =>
  objects(effects)
    .filter((e) => e.temporary !== undefined)
    .map(
      () =>
        `an item's own effect${where} sets \`temporary\`; leave it unset. Where the text calls the gain temporary, a \`grantProficiency\` takes ACTIVATION_WHILE_EQUIPPED, and any other gain stays text only`,
    );

/** DATA-013, DATA-015 and DATA-053 problems in one entity (or PATCH partial). Messages name no file. */
export function entityLocalErrors(
  entity: Json,
  { partial = false }: EntityLocalOptions = {},
): string[] {
  const errors: string[] = [];
  const { effects, ...fields } = entity;
  const variants = variantsOf(entity);
  // Pass 1: each `effects` list is a scope of its own.
  const own = scopeOf(
    objects(effects),
    variants.some((v) => objects(v.effects).length > 0)
      ? "the item's own effects"
      : "this entity",
    "",
    partial,
    errors,
  );
  const subclassSlots = isObj(entity.class)
    ? objects(entity.class.subclassSlots)
    : [];
  errors.push(...slotErrors(objects(effects), subclassSlots, ""));
  if (isObj(entity.item)) errors.push(...temporaryErrors(effects, ""));
  const variantScopes = variants.map((v) => {
    if (objects(v.effects).length === 0) return own;
    const where = `variant ${str(v.grade) || "with no grade"}`;
    errors.push(...slotErrors(objects(v.effects), [], ` in ${where}`));
    errors.push(...temporaryErrors(v.effects, ` in ${where}`));
    return scopeOf(objects(v.effects), where, ` in ${where}`, partial, errors);
  });
  // Pass 2: conventions, and ids that must resolve in their scope.
  conventionErrors(effects, own, partial, errors);
  for (const [i, v] of variants.entries())
    conventionErrors(v, variantScopes[i]!, partial, errors);
  if (isObj(fields.item)) fields.item = { ...fields.item, variants: undefined };
  conventionErrors(
    fields,
    joinScopes([own, ...variantScopes], "this entity"),
    partial,
    errors,
  );
  return errors;
}

/** The message under each key that may set `traditionChoice`. */
const TRADITION_CHOICE_HOLDERS: Readonly<Record<string, string>> = {
  grantSpellcasting: "GrantSpellcasting",
  modifySpellcasting: "ModifySpellcasting",
  spell: "SpellFilter",
};
/** The keys that hold a `GrantEntity`. */
const GRANT_KEYS = new Set(["grantEntity", "redundantGrant"]);
/** The `GrantEntity` fields that apply only to an item. */
const ITEM_GRANT_FIELDS = [
  "state",
  "grade",
  "invested",
  "place",
  "separate",
  "implantExempt",
  "charge",
  "weaponConfig",
];

function conventionErrors(
  node: unknown,
  scope: Scope,
  partial: boolean,
  errors: string[],
): void {
  /** Reports an id that names no ChoiceSet; `ok` and `problem` check the sets it names. */
  const needChoice = (
    cid: string,
    what: string,
    ok?: (set: Json) => boolean,
    problem?: string,
  ): void => {
    if (partial) return;
    const sets = scope.choiceSets.get(cid);
    if (!sets)
      errors.push(`${what} \`${cid}\` names no ChoiceSet in ${scope.where}`);
    else if (ok && !sets.some(ok))
      errors.push(`${what} \`${cid}\` names a ChoiceSet ${problem}`);
  };
  const needSpells = (cid: string, what: string): void =>
    needChoice(
      cid,
      what,
      (set) => mayPick(set, "ENTITY_KIND_SPELL", "spell"),
      "that does not pick a spell",
    );
  const needPrefix = (id: string, what: string, prefix: string): void => {
    if (id !== "" && !hasPrefix(id, prefix))
      errors.push(`${what} \`${id}\` is not a \`${prefix}.<x>\` entity id`);
  };
  const traitsChoice = (o: Json, what: string): void => {
    if (str(o.traitsChoice) !== "")
      needChoice(
        str(o.traitsChoice),
        `${what} traitsChoice`,
        offersTrait,
        "with no option that has a `trait`",
      );
  };
  /** Selectors that a `choiceId` or `deityDivineSkill` beside them completes (DATA-015). */
  const keyless = new Set<Json>();
  visit(node, (o, key) => {
    const kind = str(o.kind);
    if (key === "grantSpellcasting")
      for (const c of strings(o.choiceIds))
        needSpells(c, "GrantSpellcasting choiceIds entry");
    if (key === "grantSpells") {
      for (const c of strings(o.choiceIds))
        needSpells(c, "GrantSpells choiceIds entry");
      if (str(o.replacesChoice) !== "")
        needSpells(str(o.replacesChoice), "GrantSpells replacesChoice");
    }
    needPrefix(str(o.spellId), "spellId", "spell");
    for (const id of strings(o.spellIds))
      needPrefix(id, "spellIds entry", "spell");
    needPrefix(str(o.traditionId), "traditionId", "tradition");
    needPrefix(str(o.prerequisiteSkillId), "prerequisiteSkillId", "skill");
    for (const id of strings(o.skillIds))
      needPrefix(id, "skillIds entry", "skill");
    if (key === "ritual" && isObj(o.cast)) {
      const cast = str(o.cast.kind);
      if (cast !== "" && cast !== "ACTION_KIND_ACTIVITY")
        errors.push(
          `ritual cast has the kind ${cast}; expected ACTION_KIND_ACTIVITY`,
        );
    }
    if (key === "armor")
      needPrefix(str(o.groupId), "armor groupId", "armor-group");
    for (const id of strings(o.traditions))
      needPrefix(id, "traditions entry", "tradition");
    if (str(o.traditionChoice) !== "")
      needChoice(
        str(o.traditionChoice),
        `${TRADITION_CHOICE_HOLDERS[key]} traditionChoice`,
        (set) => mayPick(set, "ENTITY_KIND_TRADITION", "tradition"),
        "that does not pick a tradition",
      );
    if (GRANT_KEYS.has(key)) {
      const cid = str(o.choiceId);
      if (cid !== "") needChoice(cid, "GrantEntity choiceId");
      const set = ITEM_GRANT_FIELDS.filter((f) => o[f] !== undefined);
      const sets = partial ? undefined : scope.choiceSets.get(cid);
      const other =
        cid === ""
          ? str(o.entityId) !== "" && !hasPrefix(str(o.entityId), "item")
          : sets !== undefined && !sets.some(picksItem);
      if (set.length > 0 && other) {
        const what = cid === "" ? str(o.entityId) : cid;
        errors.push(
          `GrantEntity of ${cid === "" ? "" : "choice "}\`${what}\` sets \`${set.join("`, `")}\`, which apply only to an item`,
        );
      }
    }
    if (isObj(o.grantProficiency)) {
      const { choiceId, deityDivineSkill, selector } = o.grantProficiency;
      if (str(choiceId) !== "")
        needChoice(str(choiceId), "GrantProficiency choiceId");
      if (
        isObj(selector) &&
        (str(choiceId) !== "" || deityDivineSkill === true)
      )
        keyless.add(selector);
    }
    if (str(o.fromChoice) !== "") {
      const from = str(o.fromChoice);
      if (key === "grantFeatPool")
        needChoice(
          from,
          "GrantFeatPool fromChoice",
          picksAncestry,
          "that does not pick an ancestry",
        );
      else if (key === "presets") needChoice(from, "ChoicePreset fromChoice");
      else needChoice(from, "WeaponMatch fromChoice");
    }
    if (key === "weaponConfig") {
      for (const f of ["damageTypeChoice", "groupChoice"])
        if (str(o[f]) !== "") needChoice(str(o[f]), `WeaponConfig ${f}`);
      traitsChoice(o, "WeaponConfig");
    }
    if (key === "modifyItem") traitsChoice(o, "ModifyItem");
    const completed =
      keyless.has(o) &&
      o.target === "SELECTOR_TARGET_SKILL" &&
      str(o.key) === "";
    if (str(o.target).startsWith("SELECTOR_TARGET_") && !completed) {
      const problem = selectorKeyProblem(o);
      if (problem)
        errors.push(
          `selector ${str(o.target)} has key \`${str(o.key)}\`; expected ${problem}`,
        );
    }
    if (kind.startsWith("TERM_KIND_"))
      termErrors(o, kind, errors, needChoice, partial ? undefined : scope);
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
      if (kind === "REF_KIND_TRACKING" && str(o.choiceId) !== "")
        needChoice(
          str(o.choiceId),
          "REF_KIND_TRACKING choiceId",
          picksWeapon,
          "that cannot pick a weapon",
        );
    }
  });
}

/** The explicit entity ids a ChoiceSet offers. */
const explicitIds = (set: Json): string[] =>
  isObj(set.explicit) && Array.isArray(set.explicit.ids)
    ? set.explicit.ids.filter((id) => typeof id === "string")
    : [];

/**
 * Whether a ChoiceSet can pick entities of `kind`: false when an explicit id
 * lacks the kind's id prefix, or the filter's `kind` is another. Not checked,
 * and so true: an option list, a filter with no `kind` of its own (its `anyOf`
 * may hold the kinds), and a ChoiceSet with no options.
 */
function mayPick(set: Json, kind: string, prefix: string): boolean {
  if (isObj(set.filter) && str(set.filter.kind) !== "")
    return set.filter.kind === kind;
  return explicitIds(set).every((id) => hasPrefix(id, prefix));
}

/** A ChoiceSet picks an ancestry when its explicit ids are all `ancestry.<x>` or its filter's kind is ENTITY_KIND_ANCESTRY. */
function picksAncestry(set: Json): boolean {
  if (isObj(set.filter) && set.filter.kind === "ENTITY_KIND_ANCESTRY")
    return true;
  const ids = explicitIds(set);
  return ids.length > 0 && ids.every((id) => hasPrefix(id, "ancestry"));
}

/** Whether a ChoiceSet can pick an item: an explicit `item.<x>` id, or a filter of items or of no kind. */
function picksItem(set: Json): boolean {
  if (isObj(set.filter))
    return ["", "ENTITY_KIND_ITEM"].includes(str(set.filter.kind));
  return explicitIds(set).some((id) => hasPrefix(id, "item"));
}

/** Whether a ChoiceSet can pick a weapon: an item can be of several kinds, so only a filter of ITEM_KIND_OTHER alone rules one out. */
function picksWeapon(set: Json): boolean {
  if (!picksItem(set)) return false;
  const match = isObj(set.filter) ? set.filter.item : undefined;
  const kinds = isObj(match) && Array.isArray(match.kinds) ? match.kinds : [];
  return kinds.length === 0 || kinds.some((k) => k !== "ITEM_KIND_OTHER");
}

/** Whether a ChoiceSet's optionList has an option with a `trait`. */
const offersTrait = (set: Json): boolean =>
  isObj(set.optionList) &&
  objects(set.optionList.options).some((op) => isObj(op.trait));

function termErrors(
  t: Json,
  kind: string,
  errors: string[],
  needChoice: (cid: string, what: string) => void,
  scope: Scope | undefined,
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
      const sets = scope?.choiceSets.get(cid);
      if (!sets) break;
      const lists = sets
        .map((s) => s.optionList)
        .filter(isObj)
        .filter((l) => Array.isArray(l.options));
      if (lists.length === 0)
        errors.push(
          `Term choiceId \`${cid}\` names a ChoiceSet with no optionList`,
        );
      else if (
        !lists.some((l) =>
          objects(l.options).some((op) => str(op.id) === value),
        )
      ) {
        errors.push(
          `TERM_KIND_CHOICE_OPTION value \`${value}\` is not an option of ChoiceSet \`${cid}\``,
        );
      }
      break;
    }
    case "TERM_KIND_GEAR":
      if (str(t.choiceId) !== "") needChoice(str(t.choiceId), "Term choiceId");
      break;
    case "TERM_KIND_TOGGLE_ACTIVE":
      if (value === "")
        errors.push("TERM_KIND_TOGGLE_ACTIVE requires `value` (a toggleId)");
      else if (scope && !scope.toggleIds.has(value))
        errors.push(
          `TERM_KIND_TOGGLE_ACTIVE names toggle \`${value}\`, which no effect in ${scope.where} declares`,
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
 * DATA-014: `GrantSpellcasting.id` is unique across the entities of the final state, and every
 * SPELL_ATTACK / SPELL_DC key (when set) names a granted id. Grants are collected
 * from every entity, but errors are never reported on entities in `tainted`.
 * `toleratedIds` are grant ids known to exist in skipped releases. A grant id error
 * names the latest contributor whose own JSON holds the id (`latestContributor`), and
 * a selector key error the latest one that holds the key or brings the fault about
 * (`latestCause`). (Within one entity, DATA-013 applies: `entityLocalErrors`.)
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
          path: latestCause(resolved, (j) => spellSelectorKeys(j).has(key)),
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

/** Every `entryId` and `entryIds` string anywhere in `node`. */
function entryRefs(node: unknown): Set<string> {
  const ids = new Set<string>();
  visit(node, (o) => {
    for (const id of [str(o.entryId), ...strings(o.entryIds)])
      if (id !== "") ids.add(id);
  });
  return ids;
}

/**
 * DATA-041: `SpellcastingRef.entryId` and `SpellcastingMatch.entryIds` name a
 * `GrantSpellcasting.id` of the final state. `tainted` and `toleratedIds` are as in
 * `spellcastingErrors`; errors name the latest contributor whose own JSON holds the id.
 */
export function spellEntryErrors(
  final: ReadonlyMap<string, Resolved>,
  tainted: ReadonlySet<string> = new Set(),
  toleratedIds: ReadonlySet<string> = new Set(),
): ValidationError[] {
  const granted = new Set(toleratedIds);
  for (const { json } of final.values())
    for (const id of grantedSpellcastingIds(json)) granted.add(id);
  const errors: ValidationError[] = [];
  for (const [entityId, resolved] of final) {
    if (tainted.has(entityId)) continue;
    for (const id of entryRefs(resolved.json)) {
      if (granted.has(id)) continue;
      errors.push({
        path: latestContributor(resolved, (j) => entryRefs(j).has(id)),
        message: `spellcasting entry id \`${id}\` names no GrantSpellcasting id`,
      });
    }
  }
  return errors;
}

/** The selector keys and the topics of the `Term`s with a `loreTopic` anywhere in `node`. */
function loreTopicTerms(node: unknown): {
  keys: Set<string>;
  topics: Set<string>;
} {
  const keys = new Set<string>();
  const topics = new Set<string>();
  visit(node, (o) => {
    const topic = str(o.loreTopic);
    if (topic === "") return;
    keys.add(isObj(o.selector) ? str(o.selector.key) : "");
    topics.add(topic);
  });
  return { keys, topics };
}

/**
 * DATA-015: a `Term` with a `loreTopic` has the Lore template (`SkillBody.isLoreTemplate`) as its selector's key,
 * and the topic doesn't end in " Lore", in the final state. A skill that is missing (the closure reports it) or in
 * `tainted` is skipped; errors name the latest contributor whose own JSON holds the term.
 */
export function loreTopicErrors(
  final: ReadonlyMap<string, Resolved>,
  tainted: ReadonlySet<string> = new Set(),
): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const [entityId, resolved] of final) {
    if (tainted.has(entityId)) continue;
    const { keys, topics } = loreTopicTerms(resolved.json);
    for (const key of keys) {
      const skill = final.get(key)?.json.skill;
      if (isObj(skill) && skill.isLoreTemplate === true) continue;
      if (key !== "" && (!final.has(key) || tainted.has(key))) continue;
      errors.push({
        path: latestContributor(resolved, (j) =>
          loreTopicTerms(j).keys.has(key),
        ),
        message: `a term with loreTopic has the selector key \`${key}\`; expected the Lore template skill (\`isLoreTemplate\`)`,
      });
    }
    for (const topic of topics) {
      // Modelling choice: Lore topics compare without case, so "lore" is refused in any case.
      if (!topic.toLowerCase().endsWith(" lore")) continue;
      errors.push({
        path: latestContributor(resolved, (j) =>
          loreTopicTerms(j).topics.has(topic),
        ),
        message: `loreTopic \`${topic}\` ends in " Lore"; leave that word out`,
      });
    }
  }
  return errors;
}

/** Every `[kind, target id, choiceId]` of a preset anywhere in `node`, on a `GrantEntity` or a `BuiltIn`. */
function presetPairs(node: unknown): [string, string, string][] {
  const out: [string, string, string][] = [];
  visit(node, (o, key) => {
    const builtIn = key === "builtIn";
    if (!builtIn && !GRANT_KEYS.has(key)) return;
    const target = str(builtIn ? o.itemId : o.entityId);
    if (target === "") return;
    for (const p of objects(o.presets))
      if (str(p.choiceId) !== "")
        out.push([
          builtIn ? "built-in item" : "granted entity",
          target,
          str(p.choiceId),
        ]);
  });
  return out;
}

/**
 * DATA-013: `ChoicePreset.choiceId` names a `ChoiceSet` of the granted entity or
 * the built-in item, in the final state. A target that is missing (the closure reports it) or in
 * `tainted` is skipped; errors name the latest contributor whose own JSON holds the preset.
 */
export function presetChoiceErrors(
  final: ReadonlyMap<string, Resolved>,
  tainted: ReadonlySet<string> = new Set(),
): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const [entityId, resolved] of final) {
    if (tainted.has(entityId)) continue;
    for (const pair of presetPairs(resolved.json)) {
      const [kind, target, choiceId] = pair;
      const granted = final.get(target);
      if (!granted || tainted.has(target)) continue;
      const sets = new Set<string>();
      visit(granted.json, (o) => {
        if (isObj(o.choiceSet) && str(o.choiceSet.id) !== "")
          sets.add(str(o.choiceSet.id));
      });
      if (sets.has(choiceId)) continue;
      const path = latestContributor(resolved, (j) =>
        presetPairs(j).some((p) => p.every((v, i) => v === pair[i])),
      );
      errors.push({
        path,
        message: `ChoicePreset choiceId \`${choiceId}\` names no ChoiceSet of the ${kind} \`${target}\``,
      });
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Items in slots, on the final state (DATA-015). sf2e-schema docs/model.md
// "Items" and "Grants" are the authority.
// ---------------------------------------------------------------------------

/** Slot kinds that take an item whatever its `installsInto`: there only the slot's `accepts` decides. */
const OPEN_SLOT_KINDS = new Set([
  "SLOT_KIND_STORAGE",
  "SLOT_KIND_WEAPON_MOUNT",
  "SLOT_KIND_SHIELD_MOUNT",
]);

interface ItemGrant {
  grant: Json;
  /** The entity ids the grant can give: the one it names, or its choice's explicit ids. */
  ids: string[];
  /** The grant gives what a filter picks, so its ids are unknown. */
  open: boolean;
}

/** Every `GrantEntity` in an entity's `effects` lists. */
function grantsOf(entity: Json): ItemGrant[] {
  return effectLists(entity).flatMap((effects) => {
    const sets = effects.map((e) => e.choiceSet).filter(isObj);
    const out: ItemGrant[] = [];
    visit(effects, (o, key) => {
      if (!GRANT_KEYS.has(key)) return;
      const set =
        str(o.choiceId) === ""
          ? undefined
          : sets.find((s) => str(s.id) === str(o.choiceId));
      out.push({
        grant: o,
        ids:
          str(o.entityId) !== ""
            ? [str(o.entityId)]
            : set
              ? explicitIds(set)
              : [],
        open: set !== undefined && isObj(set.filter) && picksItem(set),
      });
    });
    return out;
  });
}

/** Every `GrantSlot` in an entity's `effects` lists. */
const grantSlotsOf = (entity: Json): Json[] =>
  effectLists(entity).flatMap((effects) =>
    effects.map((e) => e.grantSlot).filter(isObj),
  );

/** An item's body and each of its variants. */
const itemBodies = (entity: Json): Json[] =>
  isObj(entity.item) ? [entity.item, ...variantsOf(entity)] : [];
const slotsOf = (entity: Json): Json[] =>
  itemBodies(entity).flatMap((b) => objects(b.slots));
const hasUpgradeSlots = (entity: Json): boolean =>
  itemBodies(entity).some((b) =>
    [b.weapon, b.armor].some((s) => isObj(s) && Number(s.upgradeSlots) > 0),
  );
const isShield = (entity: Json): boolean =>
  itemBodies(entity).some((b) => isObj(b.shield));
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s) => typeof s === "string") : [];

/** The kinds an item has, as `ItemMatch.kinds` reads them, at any of its grades. */
function itemKinds(entity: Json): Set<string> {
  const kinds = new Set<string>();
  for (const b of itemBodies(entity)) {
    if (isObj(b.weapon)) kinds.add("ITEM_KIND_WEAPON");
    if (isObj(b.armor)) kinds.add("ITEM_KIND_ARMOR");
    if (isObj(b.shield)) kinds.add("ITEM_KIND_SHIELD");
    if (b.augmentation === true) kinds.add("ITEM_KIND_AUGMENTATION");
    if (strings(b.installsInto).some((k) => !OPEN_SLOT_KINDS.has(k)))
      kinds.add("ITEM_KIND_UPGRADE");
    if (objects(b.slots).some((s) => s.kind === "SLOT_KIND_STORAGE"))
      kinds.add("ITEM_KIND_CONTAINER");
  }
  return kinds.size > 0 ? kinds : new Set(["ITEM_KIND_OTHER"]);
}

/**
 * Whether an `ItemMatch` can match `item`. Only its `itemIds` and `kinds` are read,
 * so an item that the rest leaves out may count.
 */
function matchesItem(match: Json, item: Json): boolean {
  const ids = strings(match.itemIds);
  const kinds = strings(match.kinds);
  const has = itemKinds(item);
  if (kinds.length > 0 && !kinds.some((k) => has.has(k))) return false;
  // A match on a listed item takes in the items based on it.
  return (
    ids.length === 0 ||
    ids.includes(str(item.id)) ||
    (isObj(item.item) && ids.includes(str(item.item.baseItemId)))
  );
}

/** Whether a `GrantSlot` can add its slot to `host` (an item, or undefined for the body). */
function mayAddTo(grantSlot: Json, host: Json | undefined): boolean {
  if (!host) return grantSlot.body === true;
  if (grantSlot.wornArmor === true)
    return itemBodies(host).some((b) => isObj(b.armor));
  return isObj(grantSlot.items) && matchesItem(grantSlot.items, host);
}

interface ItemStats {
  weapon: unknown;
  shield: unknown;
  traits: Json[];
}

/** An item's statistics as printed and at each variant, whose own replace the item's. */
function itemStats(entity: Json): ItemStats[] {
  const { item } = entity;
  if (!isObj(item)) return [];
  return [{}, ...variantsOf(entity)].map((v) => {
    const own = objects(v.traits);
    return {
      weapon: v.weapon ?? item.weapon,
      shield: v.shield ?? item.shield,
      traits: own.length > 0 ? own : objects(entity.traits),
    };
  });
}

const GRENADE_GROUP = "weapon-group.grenade";
const isGrenade = (traits: readonly Json[]): boolean =>
  traits.some((t) => t.name === "grenade");

/** The DATA-002 rule on an item's `hands`: what is wrong with them, if anything. */
function handsFault(entity: Json): "unset" | "zero" | undefined {
  const hands = isObj(entity.item) ? entity.item.hands : undefined;
  const stats = itemStats(entity);
  // Rules: Starfinder Player Core › Equipment › Weapons › Weapon Statistics › Hands
  // Rules: Starfinder Player Core › Equipment › Shields
  if (hands === undefined || hands === null)
    return stats.some(
      ({ weapon, shield }) =>
        isObj(shield) ||
        // A PATCH partial that leaves the category alone isn't judged.
        (isObj(weapon) &&
          str(weapon.category) !== "" &&
          weapon.category !== "WEAPON_CATEGORY_UNARMED"),
    )
      ? "unset"
      : undefined;
  // Modelling choice: an unarmed attack that needs no hand leaves `hands` unset.
  return hands === 0 &&
    stats.some(
      ({ weapon, shield }) =>
        !isObj(shield) &&
        isObj(weapon) &&
        weapon.category === "WEAPON_CATEGORY_UNARMED",
    )
    ? "zero"
    : undefined;
}

/** The DATA-015 rule on grenades: whether the item is in their group without their trait. */
// Rules: Starfinder Player Core › Equipment › Grenades
const lacksGrenadeTrait = (entity: Json): boolean =>
  itemStats(entity).some(
    ({ weapon, traits }) =>
      isObj(weapon) && weapon.groupId === GRENADE_GROUP && !isGrenade(traits),
  );

/**
 * The file to blame for a problem in a resolved entity: the latest contributor whose
 * own JSON `sets` a value behind it, or after which the entity is `faulty` and wasn't
 * before. A cleared field, or values that are wrong only together, show just in the second.
 */
function latestCause(
  { path, contributors = [] }: Written,
  faulty: (json: Json) => boolean,
  sets: (json: Json) => boolean = faulty,
): string {
  const starts = contributors.map(
    (c, i) => faulty(c.after) && !(i > 0 && faulty(contributors[i - 1]!.after)),
  );
  return (
    contributors.findLast((c, i) => sets(c.json) || starts[i])?.path ?? path
  );
}

/** Problems with an item's own statistics, each on the latest file that causes it. */
function itemStatErrors(resolved: Resolved): ValidationError[] {
  const { json } = resolved;
  const errors: ValidationError[] = [];
  const fault = handsFault(json);
  if (fault === "unset")
    errors.push({
      path: latestCause(resolved, (j) => handsFault(j) === "unset"),
      message: `\`${str(json.id)}\` is a weapon or a shield but doesn't set \`hands\` (0 when it needs no hand)`,
    });
  if (fault === "zero")
    errors.push({
      path: latestCause(
        resolved,
        (j) => handsFault(j) === "zero",
        (j) => isObj(j.item) && j.item.hands === 0,
      ),
      message: `\`${str(json.id)}\` is an unarmed attack with \`hands: 0\`; leave \`hands\` unset, or set the hands it needs`,
    });
  if (lacksGrenadeTrait(json))
    errors.push({
      path: latestCause(
        resolved,
        lacksGrenadeTrait,
        (j) =>
          lacksGrenadeTrait(j) ||
          [j, ...variantsOf(j)].some((o) => {
            const traits = objects(o.traits);
            return traits.length > 0 && !isGrenade(traits);
          }),
      ),
      message: `\`${str(json.id)}\` is in \`${GRENADE_GROUP}\` but lacks the \`grenade\` trait, by which launchers find what they fire`,
    });
  return errors;
}

/**
 * The rules on items on the final state. DATA-002: a weapon or a shield sets `hands`.
 * DATA-015: a grenade has its trait, an item lists the kind of
 * slot that an `accepts` or a `GrantPlace` puts it in, no `GrantSlot` adds an upgrade
 * slot to a shield, and a `GrantPlace` names a granted item and one of its host's slots.
 * An error is on the entity that makes the claim, in the latest file that holds it. Entities in
 * `tainted` are never reported, and the grants and slots in `skipped` (the entities of
 * skipped releases) count as there. Missing entities are the closure's to report.
 */
export function itemSlotErrors(
  final: ReadonlyMap<string, Resolved>,
  tainted: ReadonlySet<string> = new Set(),
  skipped: readonly Json[] = [],
): ValidationError[] {
  const errors: ValidationError[] = [];
  const known = (id: string): Json | undefined =>
    tainted.has(id) ? undefined : final.get(id)?.json;
  const all = [...[...final.values()].map((r) => r.json), ...skipped];
  const granted = new Set(
    all.flatMap((e) => grantsOf(e).flatMap((g) => g.ids)),
  );
  const grantSlots = all.flatMap(grantSlotsOf);

  /** Reports each of `ids` that goes into none of `kinds`, the kinds of slot `claim` can put it in. */
  const checkInstall = (
    ids: readonly string[],
    kinds: readonly string[],
    claim: string,
    where: string,
    path: () => string,
  ): void => {
    for (const id of new Set(ids)) {
      const item = known(id)?.item;
      if (!isObj(item)) continue;
      const into = strings(item.installsInto);
      if (kinds.some((k) => OPEN_SLOT_KINDS.has(k) || into.includes(k)))
        continue;
      errors.push({
        path: path(),
        message: `${claim} \`${id}\` in a ${[...new Set(kinds)].join(" or ")} slot ${where}, but the item's \`installsInto\` does not list that kind`,
      });
    }
  };
  const checkAccepts = (
    slot: Json,
    where: string,
    path: () => string,
  ): void => {
    const ids = objects(slot.accepts).flatMap((m) => strings(m.itemIds));
    checkInstall(ids, [str(slot.kind)], "`accepts` takes", where, path);
  };

  for (const [entityId, resolved] of final) {
    if (tainted.has(entityId)) continue;
    const { json } = resolved;
    errors.push(...itemStatErrors(resolved));
    /** The file that holds `node`, one of the objects `list` finds in the entity. */
    const holder = (list: (j: Json) => Json[], node: Json): string => {
      const text = JSON.stringify(node);
      return latestContributor(resolved, (j) =>
        list(j).some((n) => JSON.stringify(n) === text),
      );
    };
    for (const slot of slotsOf(json))
      checkAccepts(slot, `of \`${entityId}\``, () => holder(slotsOf, slot));
    for (const grantSlot of grantSlotsOf(json)) {
      const { slot, items } = grantSlot;
      if (!isObj(slot)) continue;
      const path = (): string => holder(grantSlotsOf, grantSlot);
      checkAccepts(slot, `that \`${entityId}\` grants`, path);
      if (slot.kind !== "SLOT_KIND_UPGRADE" || !isObj(items)) continue;
      // Modelling choice: a shield takes no upgrades at any grade (RULING-059).
      const ids = strings(items.itemIds);
      const toShield =
        ids.length > 0
          ? ids.some((id) => {
              const named = known(id);
              return named && isShield(named) && matchesItem(items, named);
            })
          : strings(items.kinds).includes("ITEM_KIND_SHIELD");
      if (toShield)
        errors.push({
          path: path(),
          message:
            "GrantSlot adds a SLOT_KIND_UPGRADE slot to a shield, which takes no upgrades",
        });
    }

    const grants = grantsOf(json);
    for (const { grant, ids } of grants) {
      const { place } = grant;
      if (!isObj(place)) continue;
      const path = (): string =>
        holder((j) => grantsOf(j).map((g) => g.grant), grant);
      const hostId = str(place.itemId);
      const host = hostId === "" ? undefined : known(hostId);
      if (hostId !== "") {
        if (!host) continue;
        // What a filter picks is known only in play, so a host it may grant passes.
        const mayGrant = granted.has(hostId) || grants.some((g) => g.open);
        if (!isObj(host.item) || !mayGrant) {
          errors.push({
            path: path(),
            message: `GrantPlace itemId \`${hostId}\` names no item that an entity grants the character`,
          });
          continue;
        }
      }
      const where = host ? `of \`${hostId}\`` : "of the body";
      const own = host ? slotsOf(host) : [];
      const added = grantSlots
        .filter((g) => mayAddTo(g, host))
        .map((g) => g.slot)
        .filter(isObj);
      const name = str(place.slot);
      // The body holds an item without a slot.
      if (name === "" && !host) continue;
      const fits = [...own, ...added].filter(
        (s) => name === "" || str(s.id) === name,
      );
      if (name !== "" && fits.length === 0) {
        errors.push({
          path: path(),
          message: `GrantPlace slot \`${name}\` names no slot ${where}`,
        });
        continue;
      }
      const kinds = fits.map((s) => str(s.kind));
      if (name === "" && host) {
        // No data lists these: the upgrade slots are a count, and any item takes a charm.
        if (hasUpgradeSlots(host)) kinds.push("SLOT_KIND_UPGRADE");
        kinds.push("SLOT_KIND_CHARM");
      }
      checkInstall(ids, kinds, "GrantPlace puts", where, path);
    }
  }
  return errors;
}
