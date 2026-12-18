#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Builds the bundle archive (docs/specs/release.md), run from the repository root.
//
//   build-archive.mjs --site <dir> --prefix <name> --out <file.tar.gz>
//
// The archive holds `<prefix>/v1/**` from the built site and the repository's LICENSE, NOTICE,
// LEGAL.md and ATTRIBUTION.md. `--out` must not exist. Files are staged in a temporary directory,
// which is removed, and so is a partial temporary archive if tar fails.
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { errorForLog, escapeForLog, parseOptions } from "./cli.mjs";

const LEGAL = ["LICENSE", "NOTICE", "LEGAL.md", "ATTRIBUTION.md"];
const PREFIX = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

function noSymlinks(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.name.startsWith("._"))
      throw new Error(`${escapeForLog(path)} is an AppleDouble file`);
    if (entry.isSymbolicLink())
      throw new Error(`${escapeForLog(path)} is a symlink`);
    if (entry.isDirectory()) noSymlinks(path);
  }
}

/**
 * Writes the archive `out` from the built `site` and the legal files of `root`. Throws before
 * writing on a missing file, a symlink, a bad prefix or an existing `out`.
 */
export function buildArchive({ site, prefix, root = ".", out }) {
  if (
    typeof prefix !== "string" ||
    !PREFIX.test(prefix) ||
    prefix.endsWith(".")
  ) {
    throw new Error(
      `prefix must be a plain file name, got ${escapeForLog(String(prefix))}`,
    );
  }
  if (!out) throw new Error("missing out");
  if (!site) throw new Error("missing site");
  const siteDir = resolve(site);
  const rootDir = resolve(root);
  const outFile = resolve(out);
  const v1 = join(siteDir, "v1");
  if (
    !existsSync(v1) ||
    lstatSync(v1).isSymbolicLink() ||
    !lstatSync(v1).isDirectory()
  )
    throw new Error(`site has no v1 directory: ${escapeForLog(v1)}`);
  noSymlinks(v1);
  for (const name of LEGAL) {
    const path = join(rootDir, name);
    if (!existsSync(path) && !isLink(path))
      throw new Error(`missing ${name} in ${escapeForLog(rootDir)}`);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`${name} is a symlink`);
    if (!stat.isFile()) throw new Error(`${name} is not a file`);
  }
  if (isLink(outFile) || existsSync(outFile))
    throw new Error(`out ${escapeForLog(outFile)} already exists`);

  const stage = mkdtempSync(join(tmpdir(), "sf2e-archive-"));
  try {
    const dir = join(stage, prefix);
    mkdirSync(dir);
    cpSync(v1, join(dir, "v1"), { recursive: true });
    for (const name of LEGAL) cpSync(join(rootDir, name), join(dir, name));
    mkdirSync(dirname(outFile), { recursive: true });
    const temp = `${outFile}.tmp-${process.pid}`;
    closeSync(openSync(temp, "wx"));
    const tar = spawnSync("tar", ["-C", stage, "-czf", temp, prefix], {
      env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" },
      encoding: "utf8",
    });
    if (tar.status !== 0) {
      rmSync(temp, { force: true });
      throw new Error(
        `tar failed: ${escapeForLog(tar.stderr || tar.error?.message || "")}`,
      );
    }
    renameSync(temp, outFile);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

if (import.meta.main) {
  try {
    const opts = parseOptions(process.argv.slice(2), {
      required: ["--site", "--prefix", "--out"],
    });
    buildArchive({
      site: opts["--site"],
      prefix: opts["--prefix"],
      out: opts["--out"],
    });
  } catch (e) {
    console.error(`build-archive: ${errorForLog(e)}`);
    process.exit(1);
  }
}
