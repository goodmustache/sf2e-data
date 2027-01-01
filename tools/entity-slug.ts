// SPDX-License-Identifier: Apache-2.0
import { slug } from "./extract/config.ts";

/** The slug of an entity's id: `slug` of its name without apostrophes, straight or curly. Corpus ids keep `slug`. */
export const entitySlug = (name: string): string =>
  slug(name.replaceAll(/['‘’]/g, ""));
