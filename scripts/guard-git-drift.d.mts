// SPDX-License-Identifier: Apache-2.0
/** guard-git's upstream repository. */
export const DEFAULT_REMOTE: string;
/** Why `cwd`'s guard-git/ is not the tree of a tagged guard-git commit on `remote`, or undefined when it is. Throws if git can't be run. */
export function driftProblem(remote: string, cwd?: string): string | undefined;
