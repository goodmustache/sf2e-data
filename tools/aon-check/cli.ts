// SPDX-License-Identifier: Apache-2.0
// `bun run aon-check` (AON-001).
import type { Net } from "./fetch.ts";

export function main(
  argv: string[],
  io: {
    out: (s: string) => void;
    err: (s: string) => void;
    cwd: string;
    net?: Partial<Net>;
  },
): Promise<0 | 1 | 2> {
  throw new Error("not implemented", { cause: [argv, io] });
}
