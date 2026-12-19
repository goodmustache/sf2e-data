// SPDX-License-Identifier: Apache-2.0
// The forbidden-path rule. This module imports nothing, so a host can load it without installing guard-git's dependencies.

export const forbidden = (path) =>
  /\.pdf$/i.test(path) || /(^|\/)raw\//i.test(path);
