// SPDX-License-Identifier: Apache-2.0
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // guard-git/ is a subtree with its own tests, run in its own repository.
    exclude: [...configDefaults.exclude, "guard-git/**"],
  },
});
