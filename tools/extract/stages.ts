// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

/** Bump a stage's number when a change alters that stage's output. */
export const STAGE_VERSIONS: Record<string, number> = {
  reader: 2,
  pages: 3,
  join: 9,
  paths: 20,
  entries: 7,
  tables: 4,
  profiles: 6,
  assemble: 7,
  classify: 3,
  overrides: 1,
  write: 3,
};

export const STAGE = createHash("sha256")
  .update(JSON.stringify(STAGE_VERSIONS))
  .digest("hex")
  .slice(0, 8);
