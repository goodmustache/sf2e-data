// SPDX-License-Identifier: Apache-2.0
// TextBlock origin check (DATA-030): each block's origin must fit its source's license.
import { walkDocument } from "./reserved.ts";
import type { MessageName } from "./schema.ts";

/** Every set `TextBlock` of a schema-valid `name` document, named by the field that holds it, with its JSON path and its origin as the enum name used in JSON. */
export function textOrigins(
  name: MessageName,
  json: unknown,
): { field: string; path: string; origin: string }[] {
  const found: { field: string; path: string; origin: string }[] = [];
  walkDocument(name, json, {
    text: (field, _markdown, block, path) => {
      const f = block.desc.field.origin!;
      const n = block.get(f) as number;
      found.push({
        field,
        path,
        origin: f.enum!.values.find((v) => v.number === n)?.name ?? String(n),
      });
    },
    string: () => {},
  });
  return found;
}

/** Takes the enum names as the JSON carries them (the validator reads YAML, not parsed messages). ORC allows any origin, CUP reference any but verbatim ORC text, original only original text. */
export function originAllowed(license: string, origin: string): boolean {
  if (license === "LICENSE_ORC") return true;
  if (license === "LICENSE_CUP_REFERENCE")
    return origin !== "TEXT_ORIGIN_VERBATIM_ORC";
  if (license === "LICENSE_ORIGINAL") return origin === "TEXT_ORIGIN_ORIGINAL";
  return false;
}
