// SPDX-License-Identifier: Apache-2.0
// Reserved-term check (DATA-016): author-written prose must not contain Paizo Reserved Material terms.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fromJson, type JsonValue, ScalarType } from "@bufbuild/protobuf";
import { reflect, type ReflectMessage } from "@bufbuild/protobuf/reflect";
import { parse } from "yaml";
import { escapeRegExp, replaceUntilStable } from "../scripts/cli.mjs";
import type { LoadIssue } from "./load.ts";
import { type MessageName, messageDesc } from "./schema.ts";

export interface ReservedTerm {
  term: string;
  allowAsName: boolean;
  /** Why a maintainer fixed this entry's value; the sweep (DATA-032) never changes or drops it. */
  pinned?: string;
}

/** String fields scanned for Reserved terms (`<Message>.<proto_field>`). */
export const SCANNED_FIELDS: readonly string[] = [
  "TextBlock.markdown",
  "Effect.label",
  "Modifier.label",
  "SubclassSlot.label",
  "ChoiceSet.prompt",
  "ChoiceOption.label",
  "WeaponMode.label",
  "ActionCost.activity_text",
  "ItemBody.usage",
  "Trait.value",
  "Override.reason",
  "Override.errata_ref",
  "SourceRelease.label",
];

/** Every other string field: ids, names, references, enums-as-strings, source metadata, and the annotation messages, which are options on schema declarations and never appear in data. */
export const SKIPPED_STRING_FIELDS: readonly string[] = [
  "HeritageBody.ancestry_id",
  "ClassAdvancement.feature_ids",
  "SubclassSlot.id",
  "SubclassSlot.subclass_kind",
  "SubclassBody.class_id",
  "SubclassBody.subclass_kind",
  "ClassFeatureBody.class_id",
  "ConditionBody.overrides",
  "SpellBody.traditions",
  "ReleaseBundle.schema_version",
  "Manifest.schema_version",
  "ManifestSource.id",
  "ManifestSource.title",
  "ManifestRelease.release_date",
  "ManifestRelease.label",
  "ManifestRelease.path",
  "ManifestRelease.sha256",
  "Trait.name",
  "Provenance.source_id",
  "Provenance.release_date",
  "Effect.id",
  "Effect.toggle_id",
  "GrantEntity.entity_id",
  "GrantEntity.choice_id",
  "EntityIdList.ids",
  "ChoiceSet.id",
  "ChoiceSet.lore_topics",
  "ChoiceOption.id",
  "ChoicePreset.choice_id",
  "ChoicePreset.from_choice",
  "PresetPick.entity_id",
  "PresetPick.lore",
  "PresetPick.option",
  "GrantProficiency.choice_id",
  "GrantFeatPool.traits",
  "GrantFeatPool.from_choice",
  "AncestryBody.feat_traits",
  "HeritageBody.feat_traits",
  "ClassBody.class_trait",
  "ProgressionBody.lineage_trait",
  "DeityBody.divine_skill_ids",
  "ChoiceFilter.traits",
  "ChoiceFilter.matches_choice",
  "ChoiceFilter.tradition_id",
  "SetSpeed.movement_id",
  "GrantSense.sense_id",
  "GrantLanguage.fixed",
  "Resource.id",
  "DamageAdjustment.damage_type_id",
  "Immunity.damage_type_id",
  "Immunity.condition_id",
  "Immunity.trait",
  "GrantSpellcasting.id",
  "GrantSpellcasting.tradition_id",
  "GrantSpellcasting.spell_ids",
  "GrantSpellcasting.choice_ids",
  "GrantSpellcasting.tradition_choice",
  "SpellcastingRef.entry_id",
  "SpellGrant.spell_id",
  "SpellGrant.remove_traits",
  "GrantSpells.choice_ids",
  "GrantSpells.replaces_choice",
  "SpellcastingMatch.entry_ids",
  "SpellcastingMatch.feat_traits",
  "ModifySpellcasting.tradition_id",
  "ModifySpellcasting.tradition_choice",
  "SpellFilter.tradition_choice",
  "Entity.id",
  "Entity.name",
  "Ref.choice_id",
  "Ref.entity_id",
  "WeaponDamage.damage_type_id",
  "WeaponStats.group_id",
  "ArmorMatch.item_ids",
  "BuiltIn.id",
  "BuiltIn.item_id",
  "ExtraDamage.damage_type_id",
  "GrantPlace.item_id",
  "GrantPlace.slot",
  "ItemBody.base_item_id",
  "ItemBody.exclusive_groups",
  "ItemMatch.has_installed_ids",
  "ItemMatch.item_ids",
  "ModifyItem.damage_type_id",
  "ModifyItem.group_id",
  "ModifyItem.traits_choice",
  "ProgressionBody.unarmed_attack_ids",
  "Slot.id",
  "WeaponConfig.damage_type_choice",
  "WeaponConfig.group_choice",
  "WeaponConfig.traits_choice",
  "WeaponMatch.damage_type_ids",
  "WeaponMatch.from_choice",
  "WeaponMatch.group_ids",
  "WeaponMatch.item_ids",
  "WeaponMode.group_id",
  "WeaponMode.id",
  "Override.target_id",
  "Term.value",
  "Term.choice_id",
  "Selector.key",
  "Source.id",
  "Source.title",
  "Source.product_code",
  "Source.publisher",
  "Source.attribution",
  "Source.trademark_notice",
  "Source.authors",
  "Source.homepage_url",
  "Source.requires",
  "Source.amends",
  "Source.revises",
  "SourceRelease.source_id",
  "SourceRelease.release_date",
  "SourceRelease.retrieved_on",
  "ReleaseRef.source_id",
  "ReleaseRef.release_date",
  "Annotation.modelling_choice",
  "RulesCitation.book",
  "RulesCitation.headings",
];

const SCANNED = new Set(SCANNED_FIELDS);

/** Reads the list that sits next to the data root: `<dirname(root)>/reserved-terms.yaml`. */
export function loadReservedTerms(root: string): {
  terms: ReservedTerm[];
  issues: LoadIssue[];
} {
  const path = join(dirname(root), "reserved-terms.yaml");
  if (!existsSync(path))
    return {
      terms: [],
      issues: [
        { path, message: `missing reserved-terms.yaml next to ${root}` },
      ],
    };
  return parseReservedTerms(readFileSync(path, "utf8"), path);
}

const ENTRY_KEYS: ReadonlySet<string> = new Set([
  "term",
  "allowAsName",
  "pinned",
]);

/** Parses the text of a reserved-terms list; `path` names the file in issues. */
export function parseReservedTerms(
  text: string,
  path: string,
): { terms: ReservedTerm[]; issues: LoadIssue[] } {
  const fail = (
    message: string,
  ): { terms: ReservedTerm[]; issues: LoadIssue[] } => ({
    terms: [],
    issues: [{ path, message }],
  });
  let data: unknown;
  try {
    data = parse(text);
  } catch (e) {
    return fail(
      `invalid YAML: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
    );
  }
  if (!Array.isArray(data))
    return fail(
      "reserved-terms.yaml must be a list of `{ term, allowAsName }`",
    );
  const terms: ReservedTerm[] = [];
  const issues: LoadIssue[] = [];
  const seen = new Map<string, boolean>();
  data.forEach((item: unknown, i) => {
    const o =
      item !== null && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : undefined;
    if (
      o &&
      typeof o.term === "string" &&
      o.term.trim() !== "" &&
      typeof o.allowAsName === "boolean"
    ) {
      if (o.term.trim() !== o.term) {
        issues.push({
          path,
          message: `item ${i}: term ${JSON.stringify(o.term)} has leading or trailing whitespace`,
        });
        return;
      }
      if (/[*_~`]/.test(o.term)) {
        issues.push({
          path,
          message: `item ${i}: term ${JSON.stringify(o.term)} contains an emphasis or code marker (\`*\`, \`_\`, \`~\`, backtick), which is not allowed in terms because scanned text is also matched with those markers stripped`,
        });
        return;
      }
      const unknownKey = Object.keys(o).find((k) => !ENTRY_KEYS.has(k));
      if (unknownKey !== undefined) {
        issues.push({
          path,
          message: `item ${i}: unknown key ${JSON.stringify(unknownKey)}`,
        });
        return;
      }
      if (
        "pinned" in o &&
        (typeof o.pinned !== "string" || o.pinned.trim() === "")
      ) {
        issues.push({
          path,
          message: `item ${i}: pinned must be a non-empty string`,
        });
        return;
      }
      const key = o.term.replace(/\u2019/g, "'");
      const prior = seen.get(key);
      if (prior !== undefined && prior !== o.allowAsName) {
        issues.push({
          path,
          message: `item ${i}: term ${JSON.stringify(o.term)} is listed again with a different allowAsName`,
        });
        return;
      }
      seen.set(key, o.allowAsName);
      terms.push(
        typeof o.pinned === "string"
          ? { term: o.term, allowAsName: o.allowAsName, pinned: o.pinned }
          : { term: o.term, allowAsName: o.allowAsName },
      );
    } else {
      issues.push({
        path,
        message: `item ${i} must be \`{ term: <non-empty string>, allowAsName: <boolean> }\``,
      });
    }
  });
  return issues.length ? { terms: [], issues } : { terms, issues };
}

/** Literal pattern for `term`, where each run of whitespace matches any run of whitespace (YAML scalars fold lines) and a straight or curly apostrophe matches either. */
const termPattern = (term: string): string =>
  term
    .split(/\s+/)
    .map((w) => escapeRegExp(w).replace(/['\u2019]/g, "['\u2019]"))
    .join("\\s+");

const ENTITIES: Record<string, string> = {
  nbsp: "\u00a0",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
};

/** A code point from a numeric character reference, or the reference itself when it is out of range. */
const fromCodePoint = (ref: string, n: number): string =>
  Number.isInteger(n) && n >= 0 && n <= 0x10ffff
    ? String.fromCodePoint(n)
    : ref;

/** Emphasis and code markers (`*`, `_`, `~`, backtick, with a preceding backslash). */
const stripMarkers = (text: string): string => text.replace(/\\?[*_~`]+/g, "");

/** Soft hyphen and zero-width characters (U+00AD, U+200B to U+200D, U+2060, U+FEFF). */
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;
/** NFC, with the invisible characters removed. */
const clean = (text: string): string =>
  text.normalize("NFC").replace(INVISIBLE, "");

/**
 * The variants of a prose string that are matched, so markup cannot hide a term:
 * the raw text; the text with emphasis and code markers removed; the fully
 * normalized text, where a backslash before ASCII punctuation or a newline is
 * removed (Markdown escapes and hard line breaks), `&nbsp;`, `&amp;`, `&lt;`,
 * `&gt;`, `&quot;`, `&#39;` and numeric character references are decoded, HTML
 * tags (`<` or `</` then a letter, up to the next `>` on the line) are removed
 * until none is left, and then the markers are removed; that text again with
 * Markdown inline links (`[text](url)`, optionally with a quoted title) replaced
 * by their text until none is left, in NFC, with the soft hyphen and zero-width
 * characters removed; and the same with each tag replaced by a space instead of
 * removed, until none is left. Each pass can expose a tag or link that the
 * previous one joined from its neighbours (`Pai<<b>/b>zo`). Without allowed names, a hit in
 * any variant counts, so each added normalization can only add hits; see
 * `reservedHits` for how allowed names excuse a hit.
 */
export function proseVariants(raw: string): string[] {
  const decoded = raw
    .replace(/\\([!-/:-@[-`{-~\n])/g, "$1")
    .replace(
      /&(nbsp|amp|lt|gt|quot|#39);/g,
      (_, name: string) => ENTITIES[name]!,
    )
    .replace(/&#(\d+);/g, (ref, d: string) => fromCodePoint(ref, Number(d)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (ref, h: string) =>
      fromCodePoint(ref, parseInt(h, 16)),
    );
  const TAG = /<\/?[A-Za-z][^<>\n]*>/g;
  const full = replaceUntilStable(decoded, TAG, "");
  // Markdown inline links `[text](url "title")` become their text.
  const unlinked = replaceUntilStable(
    decoded,
    /\[([^[\]\n]*)\]\([^()\s]*(?:\s+"[^"\n]*")?\)/g,
    "$1",
  );
  return [
    raw,
    stripMarkers(raw),
    stripMarkers(full),
    stripMarkers(clean(replaceUntilStable(unlinked, TAG, ""))),
    stripMarkers(clean(replaceUntilStable(unlinked, TAG, " "))),
  ];
}

export interface DocumentVisitor {
  /** A set `TextBlock`, named by the field that holds it (`Entity.text`, `Note.text`, `FeatBody.trigger`), not `TextBlock.markdown`; `path` is its JSON path in the document (`feat.trigger`, `text[0]`). */
  text(
    field: string,
    markdown: string,
    block: ReflectMessage,
    path: string,
  ): void;
  /** A set string field outside a `TextBlock` (`<Message>.<proto_field>`). */
  string(field: string, value: string): void;
}

/** Walks the parsed `name` document by descriptor (singular, repeated and map fields, nested messages included). `json` must be schema-valid. */
export function walkDocument(
  name: MessageName,
  json: unknown,
  visit: DocumentVisitor,
): void {
  const walkMessage = (
    r: ReflectMessage,
    field: string,
    path: string,
  ): void => {
    if (r.desc.typeName === "sf2e.v1.TextBlock") {
      const markdown = r.get(r.desc.field.markdown!);
      if (typeof markdown === "string") visit.text(field, markdown, r, path);
    } else walk(r, `${path}.`);
  };
  const walk = (r: ReflectMessage, prefix: string): void => {
    for (const f of r.sortedFields) {
      if (!r.isSet(f)) continue;
      const field = `${r.desc.name}.${f.name}`;
      const path = `${prefix}${f.jsonName}`;
      const value = r.get(f);
      if (f.fieldKind === "message")
        walkMessage(value as ReflectMessage, field, path);
      else if (f.fieldKind === "list") {
        let i = 0;
        for (const item of value as Iterable<unknown>) {
          if (f.listKind === "message")
            walkMessage(item as ReflectMessage, field, `${path}[${i}]`);
          else if (typeof item === "string") visit.string(field, item);
          i++;
        }
      } else if (f.fieldKind === "map") {
        for (const [key, item] of value as Iterable<[unknown, unknown]>) {
          if (f.mapKind === "message")
            walkMessage(
              item as ReflectMessage,
              field,
              `${path}.${String(key)}`,
            );
          else if (typeof item === "string") visit.string(field, item);
        }
      } else if (f.scalar === ScalarType.STRING)
        visit.string(field, value as string);
    }
  };
  walk(
    reflect(messageDesc(name), fromJson(messageDesc(name), json as JsonValue)),
    "",
  );
}

/** Every whole-word, case-sensitive occurrence of `term` in one of the `proseVariants`. */
const wholeWord = (term: string, flags = "gu"): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${termPattern(clean(term))}(?![\\p{L}\\p{N}])`,
    flags,
  );

/** `termsIn`'s patterns by term: as listed and all in capitals. No `g` flag, so `test` keeps no position between calls. */
const termPatterns = new Map<string, RegExp[]>();

const patternsOf = (term: string): RegExp[] => {
  let patterns = termPatterns.get(term);
  if (!patterns) {
    patterns = [...new Set([term, term.toUpperCase()])].map((form) =>
      wholeWord(form, "u"),
    );
    termPatterns.set(term, patterns);
  }
  return patterns;
};

/** The listed terms that occur in `text`, as listed or all in capitals, in list order, whatever their `allowAsName`; a term inside a longer allowed name counts too. */
export function termsIn(text: string, terms: ReservedTerm[]): string[] {
  const variants = proseVariants(text);
  return terms
    .map((t) => t.term)
    .filter((term) =>
      patternsOf(term).some((re) => variants.some((v) => re.test(v))),
    );
}

/**
 * The scanned-field hits of `json` (a schema-valid `name` document) against the
 * `allowAsName: false` terms. Walks the parsed message by descriptor.
 */
export function reservedHits(
  name: MessageName,
  json: unknown,
  terms: ReservedTerm[],
): { term: string; field: string }[] {
  const banned = terms
    .filter((t) => !t.allowAsName)
    .map((t) => ({ term: t.term, re: wholeWord(t.term) }));
  const allowed = terms
    .filter((t) => t.allowAsName)
    .map((t) => wholeWord(t.term));
  if (banned.length === 0) return [];
  const spans = (regex: RegExp, text: string): [number, number][] =>
    [...text.matchAll(regex)].map((m) => [m.index, m.index + m[0].length]);
  /**
   * A banned term hits when some variant has an occurrence not covered by an
   * allowed-name match in that variant, and every variant in which an allowed
   * name matches also has an uncovered occurrence (so markup that hides the
   * allowed name in one variant does not turn it into a hit).
   */
  const hitIn = (re: RegExp, variants: string[]): boolean => {
    const per = variants.map((text) => {
      const names = allowed.flatMap((a) => spans(a, text));
      const uncovered = spans(re, text).some(
        ([s, e]) => !names.some(([ns, ne]) => ns <= s && e <= ne),
      );
      return { named: names.length > 0, uncovered };
    });
    return (
      per.some((v) => v.uncovered) && per.every((v) => !v.named || v.uncovered)
    );
  };
  const hits: { term: string; field: string }[] = [];
  const seen = new Set<string>();
  const test = (field: string, raw: string): void => {
    const variants = proseVariants(raw);
    for (const { term, re } of banned) {
      if (hitIn(re, variants) && !seen.has(`${term}\0${field}`)) {
        seen.add(`${term}\0${field}`);
        hits.push({ term, field });
      }
    }
  };
  walkDocument(name, json, {
    text: (field, markdown) => test(field, markdown),
    string: (field, value) => {
      if (SCANNED.has(field)) test(field, value);
    },
  });
  return hits;
}
