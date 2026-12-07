// SPDX-License-Identifier: Apache-2.0
// Comparator for `sort`, by UTF-16 code unit like the default order.

export const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
