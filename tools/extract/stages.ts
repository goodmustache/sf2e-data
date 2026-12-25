// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

/** Bump a stage's number when a change alters that stage's output. */
export const STAGE_VERSIONS: Record<string, number> = {
  reader: 2,
  pages: 2,
  join: 5,
  paths: 14,
  entries: 5,
  tables: 2,
  profiles: 4,
  assemble: 4,
  classify: 2,
  overrides: 1,
  write: 2,
};

export const STAGE = createHash("sha256")
  .update(JSON.stringify(STAGE_VERSIONS))
  .digest("hex")
  .slice(0, 8);
