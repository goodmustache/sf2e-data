// SPDX-License-Identifier: Apache-2.0
/** True for a path that must never be committed: a PDF, or anything under a `raw/` directory, in any case. */
export function forbidden(path: string): boolean;
