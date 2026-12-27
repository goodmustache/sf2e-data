// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

/** Bump a stage's number when a change alters that stage's output. */
export const STAGE_VERSIONS: Record<string, number> = {
  reader: 2,
  pages: 3,
  join: 6,
  paths: 18,
  entries: 6,
  tables: 2,
  profiles: 5,
  assemble: 4,
  classify: 2,
  overrides: 1,
  write: 2,
};

export const STAGE = createHash("sha256")
  .update(JSON.stringify(STAGE_VERSIONS))
  .digest("hex")
  .slice(0, 8);
