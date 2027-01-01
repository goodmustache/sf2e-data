// SPDX-License-Identifier: Apache-2.0
// Validates a data root (DATA-001 to DATA-004, DATA-007 to DATA-016, DATA-018, DATA-019, DATA-025 to DATA-027, DATA-041, DATA-042, DATA-046).
//
// Usage: bun tools/validate.ts <root> [--fixtures]
//
// Four passes, each reporting errors against the file they came from:
//   1. Per file: the strict JSON Schema, `fromJson` and protovalidate for the
//      file's message (tools/schema.ts), then the whole-entity fields of the
//      presence table (tools/presence.ts) and the layout and consistency checks. A file the
//      schema layers reject skips the rest, so one mistake yields one error. A
//      REMOVE that carries `entity` or `fieldMask` gets only its shape error (DATA-012).
//   2. Per release: protovalidate on the assembled `ReleaseBundle`, for the rules
//      tied to the container (`release_bundle.entity_*`). Skipped for a
//      release with any per-file error.
//   3. Reserved terms (DATA-016): prose fields of the files that passed pass 1,
//      against reserved-terms.yaml next to the root. A hit does not skip its
//      release from pass 4 (the set of failed files is taken before this pass).
//   4. Cross-file: `crossFileChecks`.
import { dirname, sep } from "node:path";
import { errorForLog, escapeForLog } from "../scripts/cli.mjs";
import { entitySlug } from "./entity-slug.ts";
import { loadConfig } from "./extract/config.ts";
import type { BookEntry, ExcerptEntry } from "./extract/types.ts";
import { assembleBundle, sortedEntities, sortedOverrides } from "./assemble.ts";
import {
  type Json,
  type LoadResult,
  type LoadedEntity,
  type LoadedRelease,
  type LoadedSource,
  loadRoot,
  rel,
} from "./load.ts";
import { originAllowed, textOrigins } from "./origin.ts";
import {
  loadReservedTerms,
  reservedHits,
  type ReservedTerm,
} from "./reserved.ts";
import { type OrderedRelease, orderReleases, releaseKey } from "./order.ts";
import { relationErrors, relationGraph } from "./relations.ts";
import { presenceErrors } from "./presence.ts";
import {
  BODY_MEMBERS,
  bodyMemberOf,
  checkMessage,
  type MessageName,
} from "./schema.ts";
import {
  closureErrors,
  entityLocalErrors,
  grantedSpellcastingIds,
  itemSlotErrors,
  loreTopicErrors,
  presetChoiceErrors,
  spellcastingErrors,
  spellEntryErrors,
} from "./refs.ts";
import {
  applyPatch,
  fieldMaskErrors,
  foldReleases,
  type Resolved,
  taintedIds,
} from "./state.ts";

export interface ValidationError {
  path: string;
  message: string;
}

export interface ValidateOptions {
  /**
   * Treat the root as fixture data: fixture sources whose license is
   * `LICENSE_ORIGINAL` may omit `trademarkNotice`. Set only explicitly (the
   * `--fixtures` flag); the root path never implies it.
   */
  fixtures?: boolean;
}

export const ID_RE = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
export const SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";
const isValidDate = (v: string): boolean =>
  DATE_RE.test(v) &&
  !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const idPrefix = (id: string): string => id.split(".")[0] ?? "";

type Report = (path: string, message: string) => void;

/**
 * Runs the schema layers on one document and, for a bundle entity that passes
 * them, the whole-entity fields of the presence table (tools/presence.ts,
 * DATA-002). Returns true when the schema layers passed, so the layout and
 * consistency checks run (each skips a field that is absent). A bundle entity's
 * missing body is left to `release_bundle.entity_body` (DATA-009).
 */
function schemaCheck(
  name: MessageName,
  doc: { path: string; data: Json },
  report: Report,
  label: string,
): boolean {
  const problems = checkMessage(name, doc.data, label);
  for (const p of problems) report(doc.path, p);
  if (problems.length > 0) return false;
  if (name === "Entity") {
    for (const p of presenceErrors(name, doc.data, {
      label,
      except: new Set(["Entity.body"]),
    }))
      report(doc.path, p);
  }
  return true;
}

/**
 * The source id or release date a file inside a source or release may name: the
 * declared value (`source.id`, `releaseDate`; named in messages) or the folder
 * name. A folder that disagrees with its declared value is one error, on
 * source.yaml or release.yaml, and a file matching either is not blamed again.
 */
interface Expected {
  declared: string;
  folder: string;
}
const sourceIdOf = (source: LoadedSource): Expected => ({
  declared: isNonEmptyString(source.data.id) ? source.data.id : source.folder,
  folder: source.folder,
});
const releaseDateOf = (release: LoadedRelease): Expected => ({
  declared: isNonEmptyString(release.data.releaseDate)
    ? release.data.releaseDate
    : release.folder,
  folder: release.folder,
});
const matches = (value: string, e: Expected): boolean =>
  value === e.declared || value === e.folder;

/** Provenance and id-prefix checks shared by bundle entities and REPLACE override entities. */
function checkEntityShape(
  e: Json,
  path: string,
  where: string,
  sourceId: Expected,
  releaseDate: Expected,
  report: Report,
): void {
  if (isObj(e.provenance))
    checkProvenance(e.provenance, path, sourceId, releaseDate, report);
  checkBodyPrefix(e, path, where, report);
}

/**
 * DATA-019: provenance names the containing source and release. Only the fields
 * present are compared: a missing one is reported by the schema layers or the presence table (DATA-002).
 */
function checkProvenance(
  p: Json,
  path: string,
  sourceId: Expected,
  releaseDate: Expected,
  report: Report,
): void {
  const fields = [
    ["sourceId", sourceId, "source"],
    ["releaseDate", releaseDate, "release"],
  ] as const;
  for (const [field, expected, what] of fields) {
    const value = p[field];
    if (isNonEmptyString(value) && !matches(value, expected)) {
      report(
        path,
        `provenance.${field} \`${value}\` does not match ${what} \`${expected.declared}\``,
      );
    }
  }
}

/** DATA-001: the id prefix is the body member name (with `_` as `-`). */
function checkBodyPrefix(
  e: Json,
  path: string,
  where: string,
  report: Report,
): void {
  const body = bodyMemberOf(e);
  if (!body || !isNonEmptyString(e.id)) return;
  const member = BODY_MEMBERS.find((m) => m.json === body)!;
  if (idPrefix(e.id) !== member.prefix) {
    report(
      path,
      `${where} id \`${e.id}\` has prefix \`${idPrefix(e.id)}\` but its body member is \`${body}\` (expected prefix \`${member.prefix}\`)`,
    );
  }
}

function checkSource(
  source: LoadedSource,
  fixtures: boolean,
  report: Report,
): void {
  // A placeholder's load issue is already reported; its releases are skipped from the cross-file checks.
  if (source.placeholder) return;
  if (!schemaCheck("Source", source, report, "source")) return;
  const s = source.data;
  const path = source.path;
  if (isNonEmptyString(s.id) && s.id !== source.folder) {
    report(
      path,
      `source id \`${s.id}\` does not match its folder name \`${source.folder}\``,
    );
  }
  if (isNonEmptyString(s.id) && !SOURCE_ID_RE.test(s.id))
    report(path, `source id \`${s.id}\` must be lowercase kebab-case`);
  // DATA-004: the verbatim attribution is required by the schema layers; the trademark notice depends on the license.
  const trademarkExempt = fixtures && s.license === "LICENSE_ORIGINAL";
  if (!trademarkExempt && !isNonEmptyString(s.trademarkNotice)) {
    report(path, "source is missing required field `trademarkNotice`");
  }
}

function checkRelease(
  source: LoadedSource,
  release: LoadedRelease,
  report: Report,
): void {
  const path = release.path;
  const sourceId = sourceIdOf(source);
  if (!isValidDate(release.folder))
    report(
      path,
      `release folder \`${release.folder}\` is not a YYYY-MM-DD date`,
    );
  if (release.placeholder) return;
  if (!schemaCheck("SourceRelease", release, report, "release")) return;
  const r = release.data;
  if (isNonEmptyString(r.releaseDate) && r.releaseDate !== release.folder) {
    report(
      path,
      `releaseDate \`${r.releaseDate}\` does not match its folder name \`${release.folder}\``,
    );
  }
  if (isNonEmptyString(r.sourceId) && !matches(r.sourceId, sourceId)) {
    report(
      path,
      `release sourceId \`${r.sourceId}\` does not match source \`${sourceId.declared}\``,
    );
  }
}

function checkEntities(
  source: LoadedSource,
  release: LoadedRelease,
  report: Report,
): void {
  const seen = new Map<string, LoadedEntity>();
  for (const entity of release.entities) {
    if (!schemaCheck("Entity", entity, report, "entity")) continue;
    const e = entity.data;
    const path = entity.path;
    checkEntityShape(
      e,
      path,
      "entity",
      sourceIdOf(source),
      releaseDateOf(release),
      report,
    );
    for (const m of entityLocalErrors(e)) report(path, m);
    if (isNonEmptyString(e.id)) {
      if (e.id !== entity.fileId)
        report(
          path,
          `entity id \`${e.id}\` does not match its file name \`${entity.fileId}.yaml\``,
        );
      const prefix = idPrefix(e.id);
      if (prefix !== entity.typeDir) {
        report(
          path,
          `entity folder \`entities/${entity.typeDir}/\` does not match its id prefix \`${prefix}\``,
        );
      }
      const prior = seen.get(e.id);
      if (prior)
        report(
          path,
          `duplicate entity id \`${e.id}\` in release (also in ${rel(prior.path)})`,
        );
      else seen.set(e.id, entity);
    }
  }
}

/**
 * DATA-012: a REMOVE that carries `entity` or `fieldMask`. It gets only that error, since the schema layers
 * would ask to complete them.
 */
const isMisshapenRemove = (o: Json): boolean =>
  o.op === "OVERRIDE_OP_REMOVE" &&
  (o.entity !== undefined || o.fieldMask !== undefined);

function checkOverrides(
  source: LoadedSource,
  release: LoadedRelease,
  report: Report,
): void {
  const seenTargets = new Set<string>();
  for (const override of release.overrides) {
    const o = override.data;
    const path = override.path;
    if (isMisshapenRemove(o)) {
      checkOverrideShape(o, path, report);
      continue;
    }
    if (!schemaCheck("Override", override, report, "override")) continue;
    if (isNonEmptyString(o.targetId)) {
      if (o.targetId !== override.fileId) {
        report(
          path,
          `override targetId \`${o.targetId}\` does not match its file name \`${override.fileId}.yaml\``,
        );
      }
      if (seenTargets.has(o.targetId))
        report(path, `duplicate override of \`${o.targetId}\` in release`);
      seenTargets.add(o.targetId);
    }
    checkOverrideShape(o, path, report);
    if (o.op === "OVERRIDE_OP_REPLACE" && isObj(o.entity)) {
      checkEntityShape(
        o.entity,
        path,
        "override entity",
        sourceIdOf(source),
        releaseDateOf(release),
        report,
      );
      for (const m of entityLocalErrors(o.entity)) report(path, m);
    } else if (o.op === "OVERRIDE_OP_PATCH" && isObj(o.entity)) {
      checkBodyPrefix(o.entity, path, "override entity", report);
      // The target-independent mask checks run here, per file, so a bad mask is reported on its file and
      // never reaches `applyPatch` (the target-body check needs the target and runs in the fold).
      const maskProblems =
        typeof o.fieldMask === "string"
          ? fieldMaskErrors(o.fieldMask, undefined)
          : [];
      for (const m of maskProblems) report(path, m);
      // A partial: the self-contained rules run on the masked subset only (the rest never reaches the
      // result); the whole-entity rules run on the patched result in `crossFileChecks`.
      const masked =
        typeof o.fieldMask === "string" && maskProblems.length === 0
          ? applyPatch({}, o.entity, o.fieldMask)
          : {};
      for (const m of entityLocalErrors(masked, { partial: true }))
        report(path, m);
      // Only the provenance fields the mask copies reach the result, so only those are compared.
      const copied =
        typeof o.fieldMask === "string" && maskProblems.length === 0
          ? applyPatch({}, o.entity, o.fieldMask).provenance
          : undefined;
      if (isObj(copied))
        checkProvenance(
          copied,
          path,
          sourceIdOf(source),
          releaseDateOf(release),
          report,
        );
    }
  }
}

/** DATA-012: `entity` and `fieldMask` match the op, and `entity.id` is the target. */
function checkOverrideShape(o: Json, path: string, report: Report): void {
  const op = typeof o.op === "string" ? o.op : "";
  const hasEntity = isObj(o.entity);
  const hasMask = isNonEmptyString(o.fieldMask);
  if (op === "OVERRIDE_OP_REPLACE" || op === "OVERRIDE_OP_PATCH") {
    if (!hasEntity) report(path, `\`${op}\` override must carry \`entity\``);
    if (op === "OVERRIDE_OP_PATCH" && !hasMask)
      report(path, `\`${op}\` override must carry \`fieldMask\``);
    if (op === "OVERRIDE_OP_REPLACE" && o.fieldMask !== undefined)
      report(path, `\`${op}\` override must not carry \`fieldMask\``);
    if (hasEntity && (o.entity as Json).id !== o.targetId) {
      report(
        path,
        `override entity.id \`${String((o.entity as Json).id)}\` does not match targetId \`${String(o.targetId)}\``,
      );
    }
  } else if (op === "OVERRIDE_OP_REMOVE") {
    if (o.entity !== undefined)
      report(path, `\`${op}\` override must not carry \`entity\``);
    if (o.fieldMask !== undefined)
      report(path, `\`${op}\` override must not carry \`fieldMask\``);
  }
}

/**
 * DATA-009: protovalidate on the assembled `ReleaseBundle`. A violation on
 * `entities[i]` or `overrides[i]` is reported against that file; the rest against
 * release.yaml.
 */
function checkBundle(
  source: LoadedSource,
  release: LoadedRelease,
  report: Report,
): void {
  const entities = sortedEntities(release);
  const overrides = sortedOverrides(release);
  for (const problem of checkMessage(
    "ReleaseBundle",
    assembleBundle(source, release),
  )) {
    const m = /(entities|overrides)\[(\d+)\]/.exec(problem);
    const file = m
      ? (m[1] === "entities" ? entities : overrides)[Number(m[2])]
      : undefined;
    report(file?.path ?? release.path, problem);
  }
}

/** Cross-file checks (source relations, release order, fold, closure). */
export function crossFileChecks(
  result: LoadResult,
  errors: ValidationError[],
  failedPaths: ReadonlySet<string>,
  books: readonly BookEntry[],
): void {
  // DATA-025: relation problems across sources, for the sources whose source.yaml passed.
  errors.push(...relationErrors(result.sources, failedPaths));
  // Releases with a failed file stay in the graph but are not ordered: their JSON may not be schema-valid.
  const skip = new Set<string>();
  const skipped: LoadedRelease[] = [];
  for (const source of result.sources) {
    for (const release of source.releases) {
      if (releaseFailed(source, release, failedPaths)) {
        skip.add(releaseKey(source, release));
        skipped.push(release);
      }
    }
  }
  const { order, errors: orderErrors } = orderReleases(result.sources, skip);
  errors.push(...orderErrors);
  // Releases left out of the order by a supersedes cycle are tolerated like skipped ones.
  const ordered = new Set(order.map((o) => o.key));
  for (const source of result.sources) {
    for (const release of source.releases) {
      const key = releaseKey(source, release);
      if (!ordered.has(key) && !skip.has(key)) skipped.push(release);
    }
  }
  const relations = relationGraph(result.sources);
  const {
    snapshots,
    final,
    errors: foldErrors,
    tainted,
    patches,
  } = foldReleases(order, taintedIds(skipped, failedPaths), relations);
  errors.push(...foldErrors);

  // DATA-011: references resolve in the state of the selection their release's source implies, as of that release,
  // in the final state, and in each source's whole implied selection after all its releases apply. Modelling choice:
  // a published reference never depends on a book its source doesn't declare, so it resolves wherever the source is
  // selected: the selection holds the core source, the sources required and amended (to a fixed point), and the
  // releases of each dated on or before the release (RULING-026). The same holds for a REPLACE or PATCH target, since
  // selecting a remaster doesn't select the source it revises. Collisions and scope problems were reported by the
  // full fold above, so the selection folds' other errors are dropped.
  type Fold = ReturnType<typeof foldReleases>;
  const selectionFolds = new Map<string, Fold>();
  const foldOf = (subset: OrderedRelease[]): Fold => {
    const id = subset.map((o) => o.key).join("\0");
    if (!selectionFolds.has(id))
      selectionFolds.set(id, foldReleases(subset, tainted, relations));
    return selectionFolds.get(id)!;
  };
  const selectionFold = (index: number): Fold => {
    const { source, release } = order[index]!;
    const implied = relations.implied(source.folder);
    return foldOf(
      order
        .slice(0, index + 1)
        .filter(
          (o) =>
            implied.has(o.source.folder) && o.release.folder <= release.folder,
        ),
    );
  };
  const fullFoldErrors = new Set(foldErrors.map((e) => e.path));
  const seen = new Set(errors.map((e) => `${e.path}\0${e.message}`));
  const everDefined = new Set<string>();
  const reported = new Set<string>(); // (path, id) pairs reported at their release
  const add = (list: { path: string; message: string }[]): void => {
    for (const e of list) {
      const k = `${e.path}\0${e.message}`;
      if (seen.has(k)) continue;
      seen.add(k);
      errors.push(e);
    }
  };
  for (const [index, { source, release, key }] of order.entries()) {
    const snapshot = snapshots.get(key)!;
    const own: Pick<Resolved, "json" | "path">[] = release.entities.map(
      (e) => ({ json: e.data, path: e.path }),
    );
    for (const id of snapshot.keys()) everDefined.add(id);
    for (const o of sortedOverrides(release)) {
      const { op, entity, fieldMask } = o.data;
      if (op === "OVERRIDE_OP_REPLACE" && isObj(entity))
        own.push({ json: entity, path: o.path });
      // A PATCH copies only the masked fields, so only those can dangle; a bad mask is reported elsewhere.
      if (
        op === "OVERRIDE_OP_PATCH" &&
        isObj(entity) &&
        typeof fieldMask === "string" &&
        fieldMaskErrors(fieldMask, undefined).length === 0
      ) {
        own.push({ json: applyPatch({}, entity, fieldMask), path: o.path });
      }
    }
    const selection = selectionFold(index);
    add(
      closureErrors(own, selection.final, {
        tainted,
        reported,
        outside: { defined: snapshot, sourceId: source.folder },
      }),
    );
    // A REPLACE or PATCH whose target the selection lacks; a target missing from the full fold is DATA-012's.
    const targetsMissing = new Set(
      selection.errors
        .filter((e) => e.message.startsWith("override target `"))
        .map((e) => e.path),
    );
    for (const o of sortedOverrides(release)) {
      const { op, targetId } = o.data;
      if (
        (op !== "OVERRIDE_OP_REPLACE" && op !== "OVERRIDE_OP_PATCH") ||
        !targetsMissing.has(o.path) ||
        fullFoldErrors.has(o.path)
      )
        continue;
      add([
        {
          path: o.path,
          message: `override target \`${String(targetId)}\` is not defined in the releases \`${source.folder}\` builds on as of release \`${key}\``,
        },
      ]);
    }
  }
  add(closureErrors(final.values(), final, { tainted, everDefined, reported }));
  // Each source's whole implied selection, as choosing that source alone resolves it, so a later REMOVE in a source
  // it builds on can't strand a reference that only an unrelated source's define keeps resolving.
  const sourceIds = [...new Set(order.map((o) => o.source.folder))].sort();
  for (const id of sourceIds) {
    const implied = relations.implied(id);
    const { final: whole } = foldOf(
      order.filter((o) => implied.has(o.source.folder)),
    );
    add(
      closureErrors(whole.values(), whole, {
        tainted,
        everDefined,
        reported,
        selection: id,
      }),
    );
  }

  // DATA-002/009/013/015: a PATCH partial passed only the self-contained rules per file; run the schema layers,
  // the presence table and the whole-entity rules on each patched result. A schema layer
  // that fails hides the later ones and the presence table, so errors before and after a PATCH can't be
  // compared: a PATCH is checked only if the entity was valid just before it. The first PATCH that breaks
  // an entity is always reported, and no later one is blamed for it.
  const wholeEntityErrors = (json: Json): string[] => {
    const label = "patched entity";
    const schema = checkMessage("Entity", json, label).map((p) =>
      p.startsWith(`${label} `) ? p : `${label}: ${p}`,
    );
    const presence =
      schema.length === 0 ? presenceErrors("Entity", json, { label }) : [];
    return [...schema, ...presence, ...entityLocalErrors(json)];
  };
  for (const { id, path, before, after } of patches) {
    if (tainted.has(id) || wholeEntityErrors(before).length > 0) continue;
    add(wholeEntityErrors(after).map((message) => ({ path, message })));
  }

  // DATA-014 and DATA-041: spellcasting ids and the references to them, in the final state.
  const skippedEntities = skipped
    .flatMap((r) => [
      ...r.entities.map((e): unknown => e.data),
      ...r.overrides.map((o) => o.data.entity),
    ])
    .filter(isObj);
  const tolerated = new Set<string>();
  for (const e of skippedEntities)
    grantedSpellcastingIds(e).forEach((id) => tolerated.add(id));
  add(spellcastingErrors(final, tainted, tolerated));
  add(spellEntryErrors(final, tainted, tolerated));
  // DATA-013: preset choice ids resolve in the granted entity or built-in item, in the final state.
  add(presetChoiceErrors(final, tainted));
  // DATA-015: items and the slots they go into, in the final state.
  add(itemSlotErrors(final, tainted, skippedEntities));
  // DATA-015: terms with a Lore topic, in the final state.
  add(loreTopicErrors(final, tainted));
  // DATA-042 and DATA-046: entities that another book prints.
  add(reprintErrors(result.sources, books, order, snapshots, failedPaths));
}

/** True when the source, the release, one of its files, or anything under its directory has an error. */
function releaseFailed(
  source: LoadedSource,
  release: LoadedRelease,
  failedPaths: ReadonlySet<string>,
): boolean {
  const dir = `${dirname(release.path)}${sep}`;
  const files = [
    source.path,
    release.path,
    ...release.entities.map((e) => e.path),
    ...release.overrides.map((o) => o.path),
  ];
  return (
    files.some((p) => failedPaths.has(p)) ||
    [...failedPaths].some((p) => p.startsWith(dir))
  );
}

function reservedChecks(
  result: LoadResult,
  terms: ReservedTerm[],
  report: Report,
): void {
  const scan = (name: MessageName, doc: { path: string; data: Json }): void => {
    if (checkMessage(name, doc.data).length > 0) return;
    for (const h of reservedHits(name, doc.data, terms))
      report(doc.path, `Reserved term \`${h.term}\` in ${h.field}`);
  };
  if (!terms.some((t) => !t.allowAsName)) return;
  for (const source of result.sources) {
    for (const release of source.releases) {
      scan("SourceRelease", release);
      release.entities.forEach((e) => scan("Entity", e));
      release.overrides
        .filter((o) => !isMisshapenRemove(o.data))
        .forEach((o) => scan("Override", o));
    }
  }
}

/** DATA-030: each TextBlock's origin fits the license of the source that holds the file; documents that fail the schema are not walked. */
function originChecks(result: LoadResult, report: Report): void {
  for (const source of result.sources) {
    if (source.placeholder || checkMessage("Source", source.data).length > 0)
      continue;
    const license = String(source.data.license);
    const scan = (
      name: MessageName,
      doc: { path: string; data: Json },
    ): void => {
      if (checkMessage(name, doc.data).length > 0) return;
      for (const { field, origin } of textOrigins(name, doc.data)) {
        if (!originAllowed(license, origin))
          report(
            doc.path,
            `Text origin \`${origin}\` in ${field} is not allowed for a ${license} source`,
          );
      }
    };
    for (const release of source.releases) {
      release.entities.forEach((e) => scan("Entity", e));
      release.overrides
        .filter((o) => !isMisshapenRemove(o.data))
        .forEach((o) => scan("Override", o));
    }
  }
}

/** Id prefix of the entities that an entry heading's TYPE becomes; no entity may come from another type. */
const TYPE_PREFIX: Partial<Record<string, string>> = {
  FEAT: "feat",
  SPELL: "spell",
  CANTRIP: "spell",
  FOCUS: "spell",
};
const listedId = (e: ExcerptEntry): string | undefined => {
  const prefix = TYPE_PREFIX[e.type];
  return prefix === undefined
    ? undefined
    : `${prefix}.${entitySlug(e.heading)}`;
};

/** DATA-042: a source of an excerpt book defines only that book's listed entries, under their printed names. */
function excerptChecks(
  source: LoadedSource,
  books: readonly BookEntry[],
  report: Report,
): void {
  const text = (v: unknown, fallback: string): string =>
    typeof v === "string" ? v : fallback;
  const book = books.find(
    (b) => b.entries !== undefined && isSourceOf(source, b),
  );
  if (book === undefined) return;
  const check = (path: string, id: string, name: unknown): void => {
    const listed = book.entries?.find((e) => listedId(e) === id);
    if (listed === undefined)
      report(
        path,
        `\`${id}\` is not on the list of entries that may come from ${book.title} (tools/extract/books.yaml)`,
      );
    else if (isNonEmptyString(name) && name !== listed.heading)
      report(
        path,
        `name \`${name}\` is not the listed heading \`${listed.heading}\``,
      );
  };
  for (const release of source.releases) {
    for (const e of release.entities)
      check(e.path, text(e.data.id, e.fileId), e.data.name);
    for (const o of release.overrides) {
      if (o.data.op === "OVERRIDE_OP_REMOVE") continue;
      const entity = isObj(o.data.entity) ? o.data.entity : {};
      check(o.path, text(o.data.targetId, o.fileId), entity.name);
    }
  }
}

/** An entity's `provenance.printedIn`, empty when it has none. */
const printedInOf = (entity: unknown): string => {
  const provenance = isObj(entity) ? entity.provenance : undefined;
  const id = isObj(provenance) ? provenance.printedIn : undefined;
  return typeof id === "string" ? id : "";
};

const lowerTitle = (v: unknown): string =>
  typeof v === "string" ? v.trim().toLowerCase() : "";
/** True when the source is of the book: by id, or by title compared without case (DATA-042). */
const isSourceOf = (source: LoadedSource, book: BookEntry): boolean =>
  [source.folder, source.data.id].includes(book.id) ||
  book.title.toLowerCase() === lowerTitle(source.data.title);

/**
 * DATA-042 and DATA-046: each `provenance.printedIn` names one of its source's `reprints`, that book's list in
 * books.yaml has the entity, for a book that the source is of, and each `reprints` entry is named by an entity and
 * has the title of the book that its id names. A PATCH or REPLACE keeps the `printedIn` of the entity that it
 * overrides, or its lack of one, and its result is checked in the source that defines that entity.
 */
function reprintErrors(
  allSources: readonly LoadedSource[],
  books: readonly BookEntry[],
  order: readonly OrderedRelease[],
  snapshots: ReadonlyMap<string, ReadonlyMap<string, Resolved>>,
  failedPaths: ReadonlySet<string>,
): ValidationError[] {
  const errors: ValidationError[] = [];
  const sources = allSources.filter(
    (s) => !s.placeholder && !failedPaths.has(s.path),
  );
  const used = new Map(sources.map((s) => [s, new Set<string>()]));
  const reprintsOf = (source: LoadedSource): Json[] =>
    Array.isArray(source.data.reprints)
      ? source.data.reprints.filter(isObj)
      : [];

  /** The problem with one entity of `source`, if it has any. */
  const problem = (
    source: LoadedSource | undefined,
    entity: Json,
  ): string | undefined => {
    const { id, name } = entity;
    const printedIn = printedInOf(entity);
    if (source === undefined || typeof id !== "string" || printedIn === "")
      return undefined;
    used.get(source)?.add(printedIn);
    const reprint = reprintsOf(source).find((r) => r.id === printedIn);
    if (reprint === undefined)
      return `provenance.printedIn \`${printedIn}\` is not the id of one of the \`reprints\` of source \`${source.folder}\``;
    const book =
      books.find((b) => b.id === printedIn) ??
      books.find((b) => b.title.toLowerCase() === lowerTitle(reprint.title));
    const prefix = idPrefix(id);
    const namedIn = [
      ...(book?.entries ?? []).filter(
        (e) => TYPE_PREFIX[e.type] === prefix && e.heading === name,
      ),
      ...(book?.names ?? []).filter(
        (n) => n.kind === prefix && n.names.some((x) => x === name),
      ),
    ].flatMap((e) => e.namedIn);
    const what = `\`${id}\` (${String(name)})`;
    const title = book?.title ?? String(reprint.title);
    if (namedIn.length === 0)
      return `${what} is not on the list of entries that may come from ${title} (tools/extract/books.yaml)`;
    // An errata that added the name to the book's page is the one that names the entry.
    const naming = [...new Set(namedIn.map((n) => n.errata ?? n.book))];
    if (books.some((b) => naming.includes(b.id) && isSourceOf(source, b)))
      return undefined;
    return `${what} may come from ${title} only in a source of a book that names it (${naming.join(", ")}), not in \`${source.folder}\` (tools/extract/books.yaml)`;
  };

  for (const source of sources) {
    for (const release of source.releases) {
      for (const { path, data } of release.entities) {
        if (failedPaths.has(path)) continue;
        const message = problem(source, data);
        if (message !== undefined) errors.push({ path, message });
      }
      for (const { data } of release.overrides)
        used.get(source)?.add(printedInOf(data.entity));
    }
  }

  /** The source that defines each entity with `printedIn`. */
  const origins = new Map<string, LoadedSource>();
  let state: ReadonlyMap<string, Resolved> = new Map();
  for (const { source, release, key } of order) {
    const defined = new Map(release.entities.map((e) => [e.data.id, e.data]));
    for (const [id, entity] of defined) {
      if (typeof id !== "string") continue;
      if (printedInOf(entity) === "") origins.delete(id);
      else origins.set(id, source);
    }
    const next = snapshots.get(key) ?? state;
    for (const { path, data } of release.overrides) {
      const id = String(data.targetId);
      const before = defined.get(id) ?? state.get(id)?.json;
      const after = next.get(id);
      // An override that wasn't applied has its own error.
      if (before === undefined || after?.path !== path) continue;
      const kept = printedInOf(before);
      const printedIn = printedInOf(after.json);
      if (kept === "") {
        if (printedIn !== "")
          errors.push({
            path,
            message: `this override adds the provenance.printedIn \`${printedIn}\` to \`${id}\`, which has none; leave it out`,
          });
        continue;
      }
      if (printedIn !== kept)
        errors.push({
          path,
          message: `this override ${printedIn === "" ? "drops" : "changes"} the provenance.printedIn \`${kept}\` of \`${id}\`${printedIn === "" ? "" : ` to \`${printedIn}\``}; keep \`printedIn: ${kept}\``,
        });
      const origin = origins.get(id);
      const message = problem(origin, {
        ...after.json,
        provenance: { printedIn: kept },
      });
      if (message !== undefined && message !== problem(origin, before))
        errors.push({ path, message });
    }
    state = next;
  }
  for (const source of sources) {
    for (const { id, title } of reprintsOf(source)) {
      const book = books.find((b) => b.id === id);
      if (book !== undefined && title !== book.title)
        errors.push({
          path: source.path,
          message: `\`reprints\` entry \`${book.id}\` has the title \`${String(title)}\`; give it that book's title, \`${book.title}\` (tools/extract/books.yaml)`,
        });
    }
    // A file that failed may be the one that names the entry.
    const dir = `${dirname(source.path)}${sep}`;
    if ([...failedPaths].some((p) => p.startsWith(dir))) continue;
    for (const { id } of reprintsOf(source)) {
      if (typeof id === "string" && !used.get(source)?.has(id))
        errors.push({
          path: source.path,
          message: `\`reprints\` entry \`${id}\` is named by no entity's provenance.printedIn`,
        });
    }
  }
  return errors;
}

export function validateLoaded(
  result: LoadResult,
  options: ValidateOptions = {},
): ValidationError[] {
  const fixtures = options.fixtures ?? false;
  const errors: ValidationError[] = result.issues.map((i) => ({ ...i }));
  const report: Report = (path, message) => errors.push({ path, message });

  // Per file.
  const { books } = loadConfig();
  for (const source of result.sources) {
    checkSource(source, fixtures, report);
    excerptChecks(source, books, report);
    for (const release of source.releases) {
      checkRelease(source, release, report);
      checkEntities(source, release, report);
      checkOverrides(source, release, report);
    }
  }

  // Per release.
  const perFileFailed = new Set(errors.map((e) => e.path));
  for (const source of result.sources) {
    for (const release of source.releases) {
      if (!releaseFailed(source, release, perFileFailed))
        checkBundle(source, release, report);
    }
  }

  // The files that fail the cross-file checks are fixed here: a Reserved-term hit is a prose problem that
  // leaves the JSON valid, so it does not skip its release from the cross-file checks.
  const failedPaths = new Set(errors.map((e) => e.path));

  // DATA-016: Reserved terms, on the documents that passed the schema layers.
  const { terms, issues } = loadReservedTerms(result.root);
  errors.push(...issues);
  reservedChecks(result, terms, report);

  // DATA-030: text origin against the source license.
  originChecks(result, report);

  crossFileChecks(result, errors, failedPaths, books);
  return errors;
}

export function validateRoot(
  root: string,
  options: ValidateOptions = {},
): ValidationError[] {
  return validateLoaded(loadRoot(root), options);
}

function main(argv: string[]): number {
  const args = argv.filter((a) => !a.startsWith("--"));
  const root = args[0];
  if (!root) {
    console.error("usage: bun tools/validate.ts <root> [--fixtures]");
    return 2;
  }
  const options: ValidateOptions = argv.includes("--fixtures")
    ? { fixtures: true }
    : {};
  try {
    const result = loadRoot(root);
    const errors = validateLoaded(result, options);
    for (const e of errors)
      console.log(
        `ERROR ${escapeForLog(rel(e.path))}: ${escapeForLog(e.message)}`,
      );
    const releases = result.sources.reduce((n, s) => n + s.releases.length, 0);
    const entities = result.sources.reduce(
      (n, s) => n + s.releases.reduce((m, r) => m + r.entities.length, 0),
      0,
    );
    console.log(
      `validate ${root}: ${result.sources.length} source(s), ${releases} release(s), ${entities} entit${entities === 1 ? "y" : "ies"}, ${errors.length} error(s)`,
    );
    return errors.length ? 1 : 0;
  } catch (e) {
    console.error(`validate: ${errorForLog(e)}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
