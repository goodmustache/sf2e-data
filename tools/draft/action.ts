// SPDX-License-Identifier: Apache-2.0
import type { DraftType } from "./record.ts";

export const ACTION: DraftType = {
  name: "action",
  field: "action",
  labels: {},
  select: () => [],
  body: () => ({}),
};
