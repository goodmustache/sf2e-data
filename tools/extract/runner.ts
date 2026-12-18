// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { bookFor, bookSettingsHash, ID, settingsFor } from "./config.ts";
import { extractBook } from "./book.ts";
import { linkErrata } from "./errata.ts";
import {
  readManifest,
  realOps,
  writeAtomic,
  writeManifest,
  type FileOps,
} from "./manifest.ts";
import { guardOut } from "./outdir.ts";
import { overridesHash, readOverrides } from "./overrides.ts";
import { readPdf } from "./pdf/reader.ts";
import { renderReadme } from "./readme.ts";
import { STAGE_VERSIONS } from "./stages.ts";
import { buildCorpusDb } from "./write/sqlite.ts";
import { writeBook } from "./write/index.ts";
import type {
  BookEntry,
  BooksConfig,
  ExtractBook,
  Manifest,
  ManifestSource,
  RunFn,
} from "./types.ts";

export interface BuildDeps {
  extract: ExtractBook;
  writeBook: typeof writeBook;
  buildCorpusDb: typeof buildCorpusDb;
  linkErrata: typeof linkErrata;
  readOverrides: typeof readOverrides;
  overridesHash: typeof overridesHash;
  probe: (
    pdf: string,
  ) => Promise<{ pages: number; width: number; height: number }>;
}

export const realDeps: () => BuildDeps = () => ({
  extract: extractBook,
  writeBook,
  buildCorpusDb,
  linkErrata,
  readOverrides,
  overridesHash,
  probe: async (pdf) => {
    const doc = await readPdf(pdf, { pages: [1] });
    const first = doc.pages[0];
    return {
      pages: doc.pdfPages,
      width: first?.width ?? 0,
      height: first?.height ?? 0,
    };
  },
});

export interface BuildOptions {
  pdfs: string;
  out: string;
  force: boolean;
  tessdata: string;
  config: BooksConfig;
  run: RunFn;
  log: (line: string) => void;
  deps: BuildDeps;
  /** File operations for the README and manifest writes. */ ops?: FileOps;
  /** A second root whose `skipDirs` folders are also skipped: the default PDF root, so `--pdfs` inside one of them reads nothing. */ skipRoot?: string;
}

const TEMP_MARK = ".tmp-";

function sha256File(path: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (d) => hash.update(d))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

/**
 * PDFs under `root`, sorted: symlinks to files are followed, symlinked directories are not entered, `skip` is not entered,
 * and a `skipDirs` folder (relative to `root` and to each `skipRoots` entry) is neither entered nor stat'ed beyond its
 * directory entry. Paths are compared by realpath, so a `root` inside a skipped folder yields nothing and a file symlink
 * leading into one is not followed.
 */
function listPdfs(
  root: string,
  skip: string,
  skipDirs: readonly string[],
  skipRoots: readonly string[],
): string[] {
  const named = new Set(
    [root, ...skipRoots].flatMap((r) => skipDirs.map((d) => resolve(r, d))),
  );
  const skipped = [...named].map(realOrResolved);
  const inSkipped = (p: string): boolean => skipped.some((d) => within(p, d));
  if (inSkipped(realOrResolved(root))) return [];
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const p = join(dir, e.name);
      if (named.has(resolve(p))) continue;
      if (e.isDirectory()) {
        if (!inSkipped(realOrResolved(p)) && !isInside(p, skip)) walk(p);
      } else if ((e.isFile() || e.isSymbolicLink()) && /\.pdf$/i.test(e.name)) {
        let real: string;
        try {
          real = realpathSync(p);
        } catch {
          continue; // a dangling or unresolvable link is not a PDF
        }
        if (inSkipped(real) || isInside(p, skip)) continue;
        try {
          if (statSync(p).isFile()) found.push(p);
        } catch {
          // a dangling link is not a PDF
        }
      }
    }
  };
  walk(root);
  return found;
}

function realOrResolved(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function within(a: string, b: string): boolean {
  return a === b || a.startsWith(b + sep);
}

function isInside(path: string, dir: string): boolean {
  return within(realOrResolved(path), realOrResolved(dir));
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function buildKey(
  sha256: string,
  settingsHash: string,
  overrides: string,
): string {
  return createHash("sha256")
    .update(
      [sha256, JSON.stringify(STAGE_VERSIONS), settingsHash, overrides].join(
        "\n",
      ),
    )
    .digest("hex");
}

/** Builds the corpus: guard, scan, per-book extract with atomic renames, corpus-wide passes, README and manifest. */
export async function build(
  opts: BuildOptions,
): Promise<{ manifest: Manifest; exitCode: 0 | 1 }> {
  const { config, deps, log } = opts;
  const out = await guardOut(opts.out, opts.run);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, ".gitignore"), "*\n");
  for (const name of readdirSync(out)) {
    if (name.includes(TEMP_MARK))
      rmSync(join(out, name), { recursive: true, force: true });
  }

  let previous: Manifest | undefined;
  try {
    previous = readManifest(readFileSync(join(out, "manifest.json"), "utf8"));
  } catch {
    previous = undefined;
  }
  const before = new Map(
    (previous?.sources ?? [])
      .filter((s) => ID.test(s.id))
      .map((s) => [s.id, s]),
  );

  const manifest: Manifest = {
    generated: new Date().toISOString(),
    sources: [],
    duplicates: [],
    unlinked: [],
    errors: [],
  };
  const seenSha = new Map<string, string>();
  // Registered ids are claimed up front, so a registered book always keeps its id.
  const claimed = new Set(config.books.map((b) => b.id));
  let failed = false;
  const recordError = (file: string, message: string): void => {
    failed = true;
    manifest.errors.push({ file, message });
  };

  for (const pdfPath of listPdfs(
    opts.pdfs,
    out,
    config.skipDirs ?? [],
    opts.skipRoot === undefined ? [] : [opts.skipRoot],
  )) {
    const file = relative(opts.pdfs, pdfPath).split(sep).join("/");
    let entry: BookEntry | undefined;
    try {
      const sha256 = await sha256File(pdfPath);
      const dupOf = seenSha.get(sha256);
      seenSha.set(sha256, dupOf ?? file);
      if (dupOf !== undefined) {
        manifest.duplicates.push({ file, sameAs: dupOf });
        log(`skipped duplicate ${file}`);
        continue;
      }
      entry = config.books.find((b) => b.sha256 === sha256);
      let size: { pages: number; width: number; height: number } | undefined;
      if (entry === undefined) {
        size = await deps.probe(pdfPath);
        entry = bookFor(config, sha256, file, size, realpathSync(pdfPath));
        if (claimed.has(entry.id))
          entry = { ...entry, id: `${entry.id}-${sha256.slice(0, 8)}` };
        claimed.add(entry.id);
      }
      if (!ID.test(entry.id))
        throw new Error(`id "${entry.id}" is not a-z, 0-9 and - only`);
      seenSha.set(sha256, entry.id);

      const key = buildKey(
        sha256,
        bookSettingsHash(config, entry),
        deps.overridesHash(entry.id),
      );
      const bookDir = join(out, entry.id);
      const old = before.get(entry.id);
      if (!opts.force && old?.buildKey === key && existsSync(bookDir)) {
        manifest.sources.push({
          ...old,
          file,
          title: entry.title,
          kind: entry.kind,
          profile: entry.profile,
          ...(entry.errataFor === undefined
            ? {}
            : { errataFor: entry.errataFor }),
        });
        log(`skipped ${entry.id}`);
        continue;
      }

      size ??= await deps.probe(pdfPath);
      const tmp = mkdtempSync(join(out, `${TEMP_MARK}${entry.id}-`));
      try {
        const result = await deps.extract({
          config,
          entry,
          settings: settingsFor(config, entry),
          pdfPath,
          bookDir: tmp,
          overrides: deps.readOverrides(entry.id),
          run: opts.run,
          tessdata: opts.tessdata,
        });
        await deps.writeBook(tmp, result, entry);
        rmSync(bookDir, { recursive: true, force: true });
        renameSync(tmp, bookDir);
        const counts: Record<string, number> = { blocks: result.blocks.length };
        for (const b of result.blocks)
          counts[b.kind] = (counts[b.kind] ?? 0) + 1;
        const source: ManifestSource = {
          id: entry.id,
          title: entry.title,
          kind: entry.kind,
          profile: entry.profile,
          file,
          sha256,
          pdfPages: size.pages,
          pageMap: result.pageMap,
          buildKey: key,
          stages: { ...STAGE_VERSIONS },
          counts,
          needsReview: result.report.needsReview,
          unknownTypes: result.report.unknownTypes,
          staleOverrides: result.report.staleOverrides,
          ...(entry.errataFor === undefined
            ? {}
            : { errataFor: entry.errataFor }),
          ...(entry.unregistered === true ? { unregistered: true } : {}),
        };
        manifest.sources.push(source);
        for (const w of result.report.warnings)
          log(`warning ${entry.id}: ${w}`);
        log(`built ${entry.id}`);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    } catch (e) {
      const keep =
        entry === undefined
          ? [...before.values()].find((s) => s.file === file)
          : before.get(entry.id);
      if (keep !== undefined && !manifest.sources.some((s) => s.id === keep.id))
        manifest.sources.push(keep);
      recordError(file, messageOf(e));
      log(`error ${entry?.id ?? file}: ${messageOf(e)}`);
    }
  }

  const present = new Set(manifest.sources.map((s) => s.id));
  for (const id of before.keys()) {
    if (!present.has(id))
      rmSync(join(out, id), { recursive: true, force: true });
  }

  try {
    manifest.unlinked = (await deps.linkErrata(out, manifest)).unlinked;
  } catch (e) {
    recordError("(errata)", messageOf(e));
    log(`error errata linking: ${messageOf(e)}`);
  }
  try {
    await deps.buildCorpusDb(out, manifest);
  } catch (e) {
    recordError("(sqlite)", messageOf(e));
    log(`error corpus database: ${messageOf(e)}`);
  }
  const ops = opts.ops ?? realOps;
  writeAtomic(join(out, "README.md"), renderReadme(manifest), ops);
  writeManifest(out, manifest, ops);
  return { manifest, exitCode: failed ? 1 : 0 };
}
