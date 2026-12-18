// Per-file schema layers: strict JSON Schema, proto3 JSON parsing, protovalidate.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createRegistry,
  fromJson,
  type DescEnum,
  type DescFile,
  type DescMessage,
  type JsonValue,
} from "@bufbuild/protobuf";
import { createValidator } from "@bufbuild/protovalidate";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parseJson } from "../scripts/cli.mjs";

export type MessageName =
  | "Source"
  | "SourceRelease"
  | "Entity"
  | "Override"
  | "ReleaseBundle"
  | "Manifest";

const packageJsonPath = fileURLToPath(
  import.meta.resolve("@goodmustache/sf2e-schema/package.json"),
);
const packageDir = dirname(packageJsonPath);
const jsonSchemaDir = join(packageDir, "gen", "jsonschema");
const tsDir = join(packageDir, "gen", "ts", "sf2e", "v1");

/** The `version` of the schema package.json at `path`. Throws if it is not JSON or has no version string. */
export function readSchemaVersion(path: string): string {
  const version = (
    parseJson(readFileSync(path, "utf8"), "the schema package.json") as {
      version?: unknown;
    } | null
  )?.version;
  if (typeof version !== "string")
    throw new Error("the schema package.json has no version string");
  return version;
}

/** The installed schema version (the schema package's `version`). */
export function schemaVersion(): string {
  return readSchemaVersion(packageJsonPath);
}

const ajv = new Ajv2020({ strict: false, allErrors: true, verbose: true });
for (const f of readdirSync(jsonSchemaDir).filter((n) => n.endsWith(".json"))) {
  ajv.addSchema(
    JSON.parse(readFileSync(join(jsonSchemaDir, f), "utf8")) as object,
  );
}

const files: DescFile[] = [];
for (const name of readdirSync(tsDir)
  .filter((n) => n.endsWith("_pb.js"))
  .sort()) {
  const mod = (await import(join(tsDir, name))) as Record<string, unknown>;
  for (const v of Object.values(mod)) {
    if (
      typeof v === "object" &&
      v !== null &&
      (v as { kind?: string }).kind === "file"
    )
      files.push(v as DescFile);
  }
}
const registry = createRegistry(...files);
const validator = createValidator();

/** Resolves the message descriptor `sf2e.v1.<name>`. */
export function messageDesc(name: string): DescMessage {
  const m = registry.getMessage(`sf2e.v1.${name}`);
  if (!m) throw new Error(`unknown message sf2e.v1.${name}`);
  return m;
}

/** Every message in the `sf2e.v1` registry, including nested ones. */
export function allMessages(): DescMessage[] {
  const out: DescMessage[] = [];
  for (const f of files) {
    const visit = (m: DescMessage): void => {
      out.push(m);
      m.nestedMessages.forEach(visit);
    };
    f.messages.forEach(visit);
  }
  return out;
}

/** Resolves the enum descriptor `sf2e.v1.<name>`. */
export function enumDesc(name: string): DescEnum {
  const e = registry.getEnum(`sf2e.v1.${name}`);
  if (!e) throw new Error(`unknown enum sf2e.v1.${name}`);
  return e;
}

/** A JSON pointer into a schema message (so no escaped characters, plus an optional property) as a path: `/effects/0/note` -> `effects[0].note`. */
function jsonPath(pointer: string, property?: string): string {
  const segments = pointer.split("/").slice(1);
  if (property !== undefined) segments.push(property);
  return segments.reduce(
    (path, s) =>
      /^\d+$/.test(s) ? `${path}[${s}]` : path ? `${path}.${s}` : s,
    "",
  );
}

/** The default noun for a message's errors: its name in lower case. */
export const labelOf = (name: string): string =>
  name.charAt(0).toLowerCase() + name.slice(1);

/** "<label> is missing required field `<path>`": the one wording for a missing field (DATA-002, DATA-007). */
export const missingField = (label: string, path: string): string =>
  `${label} is missing required field \`${path}\``;

/**
 * Runs the strict JSON Schema, then `fromJson`, then protovalidate. Returns
 * human-readable problems; empty means valid. A failing layer skips the later ones.
 * A missing required field is one `missingField` error and a rejected empty string one
 * "must not be empty" error, both starting with `label` (default: the message name in lower case).
 */
export function checkMessage(
  name: MessageName,
  json: unknown,
  label: string = labelOf(name),
): string[] {
  const validate = ajv.getSchema(`sf2e.v1.${name}.jsonschema.strict.json`);
  if (!validate) throw new Error(`no strict JSON Schema for ${name}`);
  if (validate(json) !== true) {
    const errors = validate.errors ?? [];
    const problems = errors.map((e) => {
      if (e.keyword === "required")
        return missingField(
          label,
          jsonPath(e.instancePath, String(e.params.missingProperty)),
        );
      if (
        e.data === "" &&
        (e.keyword === "minLength" || e.keyword === "pattern")
      )
        return `${label} field \`${jsonPath(e.instancePath)}\` must not be empty`;
      let path = e.instancePath;
      let message = e.message ?? "";
      if (e.keyword === "additionalProperties")
        path = `${path}/${String((e.params as { additionalProperty: unknown }).additionalProperty)}`;
      if (e.keyword === "enum")
        message = `${message}: ${JSON.stringify((e.params as { allowedValues: unknown }).allowedValues)}`;
      return `${path} ${message}`.trim();
    });
    // An empty string can fail both a length and a pattern rule: one error.
    return [...new Set(problems)];
  }
  const desc = messageDesc(name);
  let msg;
  try {
    msg = fromJson(desc, json as JsonValue);
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
  const r = validator.validate(desc, msg);
  if (r.kind === "error")
    return [r.error instanceof Error ? r.error.message : String(r.error)];
  return r.kind === "invalid" ? r.violations.map((v) => v.toString()) : [];
}

/** The `Entity` `body` oneof members, with JSON name, proto name and id prefix. */
export const BODY_MEMBERS: readonly {
  json: string;
  proto: string;
  prefix: string;
}[] = (() => {
  const oneof = messageDesc("Entity").oneofs.find((o) => o.name === "body");
  if (!oneof) throw new Error("Entity has no body oneof");
  return oneof.fields.map((f) => ({
    json: f.jsonName,
    proto: f.name,
    prefix: f.name.replaceAll("_", "-"),
  }));
})();

/** The JSON name of the body member set on an entity, if any. */
export function bodyMemberOf(
  entity: Record<string, unknown>,
): string | undefined {
  return BODY_MEMBERS.find((m) => m.json in entity)?.json;
}
