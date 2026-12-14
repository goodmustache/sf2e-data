// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

/** Bump a stage's number when a change alters that stage's output. */
export const STAGE_VERSIONS: Record<string, number> = { reader: 2, pages: 1, join: 2, paths: 6, entries: 2, tables: 2, profiles: 2, assemble: 1, classify: 1, overrides: 1, write: 1 };

export const STAGE = createHash("sha256").update(JSON.stringify(STAGE_VERSIONS)).digest("hex").slice(0, 8);
