// SPDX-License-Identifier: Apache-2.0
// A fake host's scripts/cli.mjs: it re-exports the log helpers from the subtree, as a real host's does.
export { escapeForLog, errorForLog } from "../guard-git/log.mjs";
