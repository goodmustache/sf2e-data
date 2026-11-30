// Per-file schema layers: strict JSON Schema, proto3 JSON parsing, protovalidate.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRegistry, fromJson, type DescEnum, type DescFile, type DescMessage, type JsonValue } from "@bufbuild/protobuf";
import { createValidator } from "@bufbuild/protovalidate";
import { Ajv2020 } from "ajv/dist/2020.js";

export type MessageName = "Source" | "SourceRelease" | "Entity" | "Override" | "ReleaseBundle" | "Manifest";

const packageJsonPath = fileURLToPath(import.meta.resolve("@goodmustache/sf2e-schema/package.json"));
const packageDir = dirname(packageJsonPath);
const jsonSchemaDir = join(packageDir, "gen", "jsonschema");
const tsDir = join(packageDir, "gen", "ts", "sf2e", "v1");

/** The pinned schema version (the schema package's `version`). */
export function schemaVersion(): string {
  return (JSON.parse(readFileSync(packageJsonPath, "utf8")) as { version: string }).version;
}

const ajv = new Ajv2020({ strict: false, allErrors: true });
for (const f of readdirSync(jsonSchemaDir).filter((n) => n.endsWith(".json"))) {
  ajv.addSchema(JSON.parse(readFileSync(join(jsonSchemaDir, f), "utf8")) as object);
}

const files: DescFile[] = [];
for (const name of readdirSync(tsDir).filter((n) => n.endsWith("_pb.js")).sort()) {
  const mod = (await import(join(tsDir, name))) as Record<string, unknown>;
  for (const v of Object.values(mod)) {
    if (typeof v === "object" && v !== null && (v as { kind?: string }).kind === "file") files.push(v as DescFile);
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

/**
 * Runs the strict JSON Schema, then `fromJson`, then protovalidate. Returns
 * human-readable problems; empty means valid. A failing layer skips the later ones.
 */
export function checkMessage(name: MessageName, json: unknown): string[] {
  const validate = ajv.getSchema(`sf2e.v1.${name}.jsonschema.strict.json`);
  if (!validate) throw new Error(`no strict JSON Schema for ${name}`);
  if (validate(json) !== true) {
    return (validate.errors ?? []).map((e) => {
      let path = e.instancePath;
      let message = e.message ?? "";
      if (e.keyword === "additionalProperties") path = `${path}/${String((e.params as { additionalProperty: unknown }).additionalProperty)}`;
      if (e.keyword === "enum") message = `${message}: ${JSON.stringify((e.params as { allowedValues: unknown }).allowedValues)}`;
      return `${path} ${message}`.trim();
    });
  }
  const desc = messageDesc(name);
  let msg;
  try {
    msg = fromJson(desc, json as JsonValue);
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
  const r = validator.validate(desc, msg);
  if (r.kind === "error") return [r.error instanceof Error ? r.error.message : String(r.error)];
  return r.kind === "invalid" ? r.violations.map((v) => v.toString()) : [];
}

/** The `Entity` `body` oneof members, with JSON name, proto name and id prefix. */
export const BODY_MEMBERS: readonly { json: string; proto: string; prefix: string }[] = (() => {
  const oneof = messageDesc("Entity").oneofs.find((o) => o.name === "body");
  if (!oneof) throw new Error("Entity has no body oneof");
  return oneof.fields.map((f) => ({ json: f.jsonName, proto: f.name, prefix: f.name.replaceAll("_", "-") }));
})();

/** The JSON name of the body member set on an entity, if any. */
export function bodyMemberOf(entity: Record<string, unknown>): string | undefined {
  return BODY_MEMBERS.find((m) => m.json in entity)?.json;
}
