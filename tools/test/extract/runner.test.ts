// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "../../../test/helpers/env.ts";
import { loadConfig } from "../../extract/config.ts";
import { realOps, type FileOps } from "../../extract/manifest.ts";
import { build, type BuildDeps } from "../../extract/runner.ts";
import type {
  BookResult,
  BooksConfig,
  BuildContext,
  Manifest,
  RunFn,
} from "../../extract/types.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const run: RunFn = (cmd, argv) => {
  const r = spawnSync(cmd, argv, { env: testEnv(), encoding: "utf8" });
  return Promise.resolve({
    code: r.status ?? 1,
    stdout: r.stdout,
    stderr: r.stderr,
  });
};

interface Rig {
  root: string;
  pdfs: string;
  out: string;
  config: BooksConfig;
  deps: BuildDeps;
  extracted: string[];
  contexts: BuildContext[];
  linked: number;
  dbs: number;
  failing: Set<string>;
  overrides: Map<string, string>;
  logs: string[];
}

const PDF_HEAD = "%PDF-1.7\n";
const sha = (text: string): string =>
  createHash("sha256").update(text).digest("hex");
const pdfBody = (marker: string): string => `${PDF_HEAD}% ${marker}\n%%EOF\n`;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    env: testEnv(),
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(r.stderr);
}

let rig: Rig;
const roots: string[] = [];

function makeRig(): Rig {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf2e-extract-")));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, ".gitignore"), "raw/\n");
  const pdfs = join(root, "pdfs");
  mkdirSync(pdfs);
  const base = loadConfig();
  const r: Rig = {
    root,
    pdfs,
    out: join(root, "raw", "corpus"),
    extracted: [],
    contexts: [],
    linked: 0,
    dbs: 0,
    failing: new Set(),
    overrides: new Map(),
    logs: [],
    config: {
      ...base,
      books: [
        {
          sha256: sha(pdfBody("alpha")),
          id: "alpha",
          title: "Alpha",
          kind: "core",
          profile: "tagged",
        },
        {
          sha256: sha(pdfBody("beta")),
          id: "beta",
          title: "Beta",
          kind: "core",
          profile: "tagged",
        },
      ],
    },
    deps: undefined as unknown as BuildDeps,
  };
  const result = (ctx: BuildContext): BookResult => ({
    blocks: [
      {
        id: `${ctx.entry.id}/x#rules-1`,
        book: ctx.entry.title,
        headings: ["X"],
        entry: `${ctx.entry.id}/x`,
        kind: "rules",
        page: "1",
        pdfPage: 1,
        text: "t",
        class: "unknown",
        conf: 0,
        basis: "test",
        textSha: "0",
        stage: "test",
      },
    ],
    pageMap: { printed: ["1"], source: "labels", mismatches: [] },
    images: [],
    report: {
      unknownTypes: [],
      needsReview: 0,
      staleOverrides: [],
      warnings:
        ctx.entry.id === "beta"
          ? ['reserved path "Nowhere" matches no block']
          : [],
    },
  });
  r.deps = {
    extract: (ctx) => {
      r.extracted.push(ctx.entry.id);
      r.contexts.push(ctx);
      if (r.failing.has(ctx.entry.id))
        return Promise.reject(new Error(`broken ${ctx.entry.id}`));
      return Promise.resolve(result(ctx));
    },
    writeBook: (dir, _res, entry) => {
      writeFileSync(
        join(dir, "marker.txt"),
        `${entry.id} build ${r.extracted.length}`,
      );
      return Promise.resolve();
    },
    buildCorpusDb: () => {
      r.dbs += 1;
      return Promise.resolve();
    },
    linkErrata: () => {
      r.linked += 1;
      return Promise.resolve({ unlinked: [] });
    },
    readOverrides: () => [],
    overridesHash: (id) => r.overrides.get(id) ?? "none",
    probe: () => Promise.resolve({ pages: 4, width: 603, height: 783 }),
  };
  return r;
}

function put(name: string, marker: string): void {
  const p = join(rig.pdfs, name);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, pdfBody(marker));
}

function go(
  over: Partial<{
    force: boolean;
    pdfs: string;
    out: string;
    ops: FileOps;
    skipRoot: string;
  }> = {},
): Promise<{ manifest: Manifest; exitCode: 0 | 1 }> {
  return build({
    pdfs: over.pdfs ?? rig.pdfs,
    out: over.out ?? rig.out,
    force: over.force ?? false,
    tessdata: "/nonexistent",
    config: rig.config,
    run,
    log: (l) => rig.logs.push(l),
    deps: rig.deps,
    ...(over.ops === undefined ? {} : { ops: over.ops }),
    ...(over.skipRoot === undefined ? {} : { skipRoot: over.skipRoot }),
  });
}

beforeEach(() => {
  rig = makeRig();
  put("a.pdf", "alpha");
  put("b.pdf", "beta");
});
afterEach(() => {
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("incremental build", () => {
  it("[EXTRACT-004] second build skips every book", async () => {
    await go();
    expect(rig.extracted.sort()).toEqual(["alpha", "beta"]);
    rig.extracted.length = 0;
    const r = await go();
    expect(rig.extracted).toEqual([]);
    expect(r.manifest.sources.map((s) => s.id)).toEqual(["alpha", "beta"]);
    expect(rig.logs).toContain("skipped alpha");
  });

  it("[EXTRACT-020] a book's build warnings are logged under its id", async () => {
    await go();
    expect(rig.logs).toContain(
      'warning beta: reserved path "Nowhere" matches no block',
    );
    expect(rig.logs.filter((l) => l.startsWith("warning alpha"))).toEqual([]);
  });

  it("[EXTRACT-004] --force rebuilds", async () => {
    await go();
    rig.extracted.length = 0;
    await go({ force: true });
    expect(rig.extracted.sort()).toEqual(["alpha", "beta"]);
  });

  it("[EXTRACT-004] changing the book's settings rebuilds only it", async () => {
    await go();
    rig.extracted.length = 0;
    rig.config.books[0] = {
      ...rig.config.books[0]!,
      settings: {
        bands: { sideTabX: 0.8, headerY: 0.9, chapterTabY: 0.9, footerY: 0.1 },
      },
    };
    await go();
    expect(rig.extracted).toEqual(["alpha"]);
  });

  it("[EXTRACT-004] changing its overrides rebuilds only it", async () => {
    await go();
    rig.extracted.length = 0;
    rig.overrides.set("beta", "changed");
    await go();
    expect(rig.extracted).toEqual(["beta"]);
  });

  it("[EXTRACT-004] linkErrata and buildCorpusDb run on every build, also when all books are skipped", async () => {
    await go();
    await go();
    expect([rig.linked, rig.dbs]).toEqual([2, 2]);
  });

  it("[EXTRACT-004] a removed PDF's folder and manifest entry are pruned", async () => {
    await go();
    rmSync(join(rig.pdfs, "b.pdf"));
    const r = await go();
    expect(existsSync(join(rig.out, "beta"))).toBe(false);
    expect(existsSync(join(rig.out, "alpha", "marker.txt"))).toBe(true);
    expect(r.manifest.sources.map((s) => s.id)).toEqual(["alpha"]);
    expect(
      (
        JSON.parse(
          readFileSync(join(rig.out, "manifest.json"), "utf8"),
        ) as Manifest
      ).sources,
    ).toHaveLength(1);
  });
});

describe("what is a book", () => {
  it("[EXTRACT-005] a renamed copy is listed in duplicates and not built", async () => {
    put("z copy.pdf", "alpha");
    const r = await go();
    expect(r.manifest.duplicates).toEqual([
      { file: "z copy.pdf", sameAs: "alpha" },
    ]);
    expect(rig.extracted.filter((i) => i === "alpha")).toHaveLength(1);
  });

  it("[EXTRACT-005] an unregistered PDF builds with unregistered true", async () => {
    put(
      "Starfinder Society/Starfinder Society Scenario #9-99_ Quiet Orchard's Hum.pdf",
      "unknown",
    );
    const r = await go();
    const s = r.manifest.sources.find((x) => x.unregistered === true);
    expect(s).toMatchObject({
      id: "starfinder-society-scenario-9-99-quiet-orchard-s-hum",
      kind: "scenario",
      unregistered: true,
    });
    expect(s?.id).toMatch(/^[a-z0-9-]+$/);
    const ctx = rig.contexts.find((c) => c.entry.unregistered === true);
    expect(ctx?.pdfPath).toBe(
      join(
        rig.pdfs,
        "Starfinder Society",
        "Starfinder Society Scenario #9-99_ Quiet Orchard's Hum.pdf",
      ),
    );
  });

  it("[EXTRACT-001] the output folder inside --pdfs is skipped", async () => {
    await go({ pdfs: rig.root });
    rig.extracted.length = 0;
    mkdirSync(join(rig.out, "alpha", "img"), { recursive: true });
    writeFileSync(join(rig.out, "alpha", "img", "page.pdf"), pdfBody("inside"));
    const r = await go({ pdfs: rig.root });
    expect(rig.extracted).toEqual([]);
    expect(r.manifest.sources.map((s) => s.id)).toEqual(["alpha", "beta"]);
    expect(r.manifest.duplicates).toEqual([]);
  });

  it("[EXTRACT-001] a symlink to a PDF is read and a symlinked directory is not descended", async () => {
    const elsewhere = join(rig.root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "d.pdf"), pdfBody("linked"));
    symlinkSync(join(elsewhere, "d.pdf"), join(rig.pdfs, "link.pdf"));
    mkdirSync(join(rig.pdfs, "real"));
    writeFileSync(join(rig.pdfs, "real", "c.pdf"), pdfBody("real-dir"));
    symlinkSync(join(rig.pdfs, "real"), join(rig.pdfs, "linkdir"));
    const r = await go();
    expect(r.manifest.sources.map((s) => s.file).sort()).toEqual([
      "a.pdf",
      "b.pdf",
      "link.pdf",
      "real/c.pdf",
    ]);
    expect(r.manifest.duplicates).toEqual([]);
  });
});

describe("skipped folders", () => {
  it("[EXTRACT-001] a PDF under a skipDirs folder is never read", async () => {
    put("Extras/one.pdf", "extra-one");
    put("Extras/Deeper/two.pdf", "extra-two");
    put("Kept/three.pdf", "kept-three");
    const probed: string[] = [];
    rig.deps.probe = (pdf) => {
      probed.push(pdf);
      return Promise.resolve({ pages: 4, width: 603, height: 783 });
    };
    rig.config = { ...rig.config, skipDirs: ["Extras"] };
    const r = await go();
    expect(r.manifest.sources.map((s) => s.file).sort()).toEqual([
      "Kept/three.pdf",
      "a.pdf",
      "b.pdf",
    ]);
    expect(probed.some((p) => p.includes("Extras"))).toBe(false);
    expect(rig.contexts.some((c) => c.pdfPath.includes("Extras"))).toBe(false);
    expect(r.manifest.errors).toEqual([]);
  });

  function probeLog(): string[] {
    const probed: string[] = [];
    rig.deps.probe = (pdf) => {
      probed.push(pdf);
      return Promise.resolve({ pages: 4, width: 603, height: 783 });
    };
    return probed;
  }

  it("[EXTRACT-001] --pdfs pointing inside a skipDirs folder of the default root reads nothing", async () => {
    put("Extras/one.pdf", "extra-one");
    put("Extras/Deeper/two.pdf", "extra-two");
    const probed = probeLog();
    rig.config = { ...rig.config, skipDirs: ["Extras"] };
    const r = await go({ pdfs: join(rig.pdfs, "Extras"), skipRoot: rig.pdfs });
    expect(r.manifest.sources).toEqual([]);
    expect(probed).toEqual([]);
    expect(rig.contexts).toEqual([]);
  });

  it("[EXTRACT-001] --pdfs reached through a symlink into a skipDirs folder reads nothing", async () => {
    put("Extras/one.pdf", "extra-one");
    const via = join(rig.root, "via");
    symlinkSync(join(rig.pdfs, "Extras"), via);
    const probed = probeLog();
    rig.config = { ...rig.config, skipDirs: ["Extras"] };
    const r = await go({ pdfs: via, skipRoot: rig.pdfs });
    expect(r.manifest.sources).toEqual([]);
    expect(probed).toEqual([]);
  });

  it("[EXTRACT-001] a file symlink leading into a skipDirs folder is never read", async () => {
    put("Extras/one.pdf", "extra-one");
    put("Kept/three.pdf", "kept-three");
    symlinkSync(
      join(rig.pdfs, "Extras", "one.pdf"),
      join(rig.pdfs, "Kept", "alias.pdf"),
    );
    const probed = probeLog();
    rig.config = { ...rig.config, skipDirs: ["Extras"] };
    const r = await go();
    expect(r.manifest.sources.map((s) => s.file).sort()).toEqual([
      "Kept/three.pdf",
      "a.pdf",
      "b.pdf",
    ]);
    expect(
      probed.some((p) => p.includes("alias") || p.includes("Extras")),
    ).toBe(false);
    expect(rig.contexts.some((c) => c.pdfPath.includes("alias"))).toBe(false);
  });

  it("[EXTRACT-001] an unreadable skipDirs folder is not listed at all", async () => {
    put("Extras/one.pdf", "extra-one");
    const { chmodSync } = await import("node:fs");
    chmodSync(join(rig.pdfs, "Extras"), 0o000);
    try {
      rig.config = { ...rig.config, skipDirs: ["Extras"] };
      const r = await go();
      expect(r.manifest.sources.map((s) => s.file).sort()).toEqual([
        "a.pdf",
        "b.pdf",
      ]);
    } finally {
      chmodSync(join(rig.pdfs, "Extras"), 0o755);
    }
  });
});

describe("failures", () => {
  it("[EXTRACT-005] a throwing book keeps its old folder, lands in errors, others build, exitCode 1", async () => {
    await go();
    const before = readFileSync(join(rig.out, "alpha", "marker.txt"), "utf8");
    rig.failing.add("alpha");
    rig.overrides.set("beta", "changed");
    const r = await go({ force: true });
    expect(r.exitCode).toBe(1);
    expect(r.manifest.errors).toEqual([
      { file: "a.pdf", message: "broken alpha" },
    ]);
    expect(readFileSync(join(rig.out, "alpha", "marker.txt"), "utf8")).toBe(
      before,
    );
    expect(readFileSync(join(rig.out, "beta", "marker.txt"), "utf8")).toContain(
      "beta",
    );
    expect(r.manifest.sources.map((s) => s.id)).toEqual(["alpha", "beta"]);
    expect(readdirSync(rig.out).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });

  it("[EXTRACT-004] a leftover .tmp-<id>-* folder is removed and the old folder survives", async () => {
    await go();
    mkdirSync(join(rig.out, ".tmp-alpha-abc123"));
    writeFileSync(join(rig.out, ".tmp-alpha-abc123", "half.txt"), "partial");
    const r = await go();
    expect(r.exitCode).toBe(0);
    expect(existsSync(join(rig.out, ".tmp-alpha-abc123"))).toBe(false);
    expect(existsSync(join(rig.out, "alpha", "marker.txt"))).toBe(true);
  });

  it("[EXTRACT-004] a book killed mid-build leaves the previous folder until the rename", async () => {
    await go();
    const before = readFileSync(join(rig.out, "alpha", "marker.txt"), "utf8");
    rig.deps = {
      ...rig.deps,
      writeBook: (dir) => {
        writeFileSync(join(dir, "half.txt"), "partial");
        expect(readFileSync(join(rig.out, "alpha", "marker.txt"), "utf8")).toBe(
          before,
        );
        expect(
          readdirSync(rig.out).filter((n) => n.startsWith(".tmp-alpha-")),
        ).toHaveLength(1);
        return Promise.resolve();
      },
    };
    await go({ force: true });
    expect(existsSync(join(rig.out, "alpha", "half.txt"))).toBe(true);
    expect(existsSync(join(rig.out, "alpha", "marker.txt"))).toBe(false);
  });
});

describe("ids", () => {
  it("[EXTRACT-005] a non-Latin or symbol-only file name gets a hash id and never touches the corpus root", async () => {
    await go();
    for (const [i, name] of [
      "スターファインダー.pdf",
      "Кодекс.pdf",
      "###.pdf",
    ].entries())
      put(name, `odd-${i}`);
    const r = await go();
    expect(r.exitCode).toBe(0);
    const odd = r.manifest.sources.filter((s) => s.unregistered === true);
    expect(odd).toHaveLength(3);
    for (const s of odd) expect(s.id).toMatch(/^book-[0-9a-f]{12}$/);
    expect(existsSync(join(rig.out, ".gitignore"))).toBe(true);
    expect(existsSync(join(rig.out, "alpha", "marker.txt"))).toBe(true);
    expect(existsSync(join(rig.out, "manifest.json"))).toBe(true);
    for (const s of odd)
      expect(existsSync(join(rig.out, s.id, "marker.txt"))).toBe(true);
  });

  it("[EXTRACT-005] build refuses an id that is not a-z, 0-9 and -, keeping the other books", async () => {
    rig.config.books[0] = { ...rig.config.books[0]!, id: "../x" };
    const r = await go();
    expect(r.exitCode).toBe(1);
    expect(r.manifest.errors).toHaveLength(1);
    expect(r.manifest.sources.map((s) => s.id)).toEqual(["beta"]);
    expect(existsSync(join(rig.out, "manifest.json"))).toBe(true);
  });

  it("[EXTRACT-005] a clashing unregistered slug takes a suffix, whichever file comes first", async () => {
    put("Alpha.pdf", "clash");
    const r = await go();
    const ids = r.manifest.sources.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(`alpha-${sha(pdfBody("clash")).slice(0, 8)}`);
    expect(
      readFileSync(join(rig.out, "alpha", "marker.txt"), "utf8"),
    ).toContain("alpha build");
    put("0-beta.pdf", "clash2");
    put("beta-dup.pdf", "clash3");
    rig.config.books.push({
      sha256: sha(pdfBody("clash3")),
      id: "0-beta",
      title: "T",
      kind: "core",
      profile: "tagged",
    });
    const r2 = await go();
    const ids2 = r2.manifest.sources.map((s) => s.id);
    expect(new Set(ids2).size).toBe(ids2.length);
  });

  it("[EXTRACT-005] a failing book with a previous source appears once in the manifest", async () => {
    await go();
    rig.failing.add("alpha");
    const r = await go({ force: true });
    expect(r.manifest.sources.filter((s) => s.id === "alpha")).toHaveLength(1);
  });

  it("[EXTRACT-005] a second copy of a book that failed is still a duplicate", async () => {
    put("z copy.pdf", "alpha");
    rig.failing.add("alpha");
    const r = await go();
    expect(r.manifest.errors).toHaveLength(1);
    expect(r.manifest.duplicates).toEqual([
      { file: "z copy.pdf", sameAs: "alpha" },
    ]);
  });

  it("[EXTRACT-005] a PDF whose probe throws lands in errors and keeps its old folder", async () => {
    put("odd.pdf", "oddball");
    await go();
    const id =
      [...rig.extracted].find((i) => i !== "alpha" && i !== "beta") ?? "";
    expect(id).toMatch(/^odd/);
    const marker = readFileSync(join(rig.out, id, "marker.txt"), "utf8");
    rig.deps = {
      ...rig.deps,
      probe: () => Promise.reject(new Error("zero pages")),
    };
    const r = await go({ force: true });
    expect(r.exitCode).toBe(1);
    expect(r.manifest.errors).toContainEqual({
      file: "odd.pdf",
      message: "zero pages",
    });
    expect(r.manifest.sources.filter((s) => s.id === id)).toHaveLength(1);
    expect(readFileSync(join(rig.out, id, "marker.txt"), "utf8")).toBe(marker);
  });

  it("[EXTRACT-003] each corpus-wide pass fails on its own", async () => {
    rig.deps = {
      ...rig.deps,
      linkErrata: () => Promise.reject(new Error("link")),
    };
    const r = await go();
    expect(rig.dbs).toBe(1);
    expect(r.manifest.errors.map((e) => e.message)).toEqual(["link"]);
  });
});

describe("corpus root", () => {
  it('[EXTRACT-003] corpus root holds .gitignore "*\\n", README.md with the heuristic sentence, manifest.json', async () => {
    await go();
    expect(readFileSync(join(rig.out, ".gitignore"), "utf8")).toBe("*\n");
    expect(readFileSync(join(rig.out, "README.md"), "utf8")).toContain(
      "class is a heuristic, not legal clearance; never paste corpus text into repos, issues, PRs",
    );
    const m = JSON.parse(
      readFileSync(join(rig.out, "manifest.json"), "utf8"),
    ) as Manifest;
    expect(m.sources[0]).toMatchObject({
      id: "alpha",
      sha256: sha(pdfBody("alpha")),
      pdfPages: 4,
    });
    expect(m.sources[0]?.counts).toMatchObject({ blocks: 1, rules: 1 });
    expect(readdirSync(rig.out).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });

  it("[EXTRACT-003] manifest.json and README.md are written by build through temp-and-rename", async () => {
    const writes: string[] = [];
    const renames: [string, string][] = [];
    const ops: FileOps = {
      writeFile: (p, d) => {
        writes.push(p);
        realOps.writeFile(p, d);
      },
      rename: (a, b) => {
        renames.push([a, b]);
        realOps.rename(a, b);
      },
    };
    await go({ ops });
    for (const name of ["manifest.json", "README.md"]) {
      const target = join(rig.out, name);
      expect(writes).not.toContain(target);
      const r = renames.find(([, to]) => to === target);
      expect(r).toBeDefined();
      expect(writes).toContain(r?.[0]);
    }
    expect(existsSync(join(rig.out, "manifest.json"))).toBe(true);
  });

  it("[EXTRACT-002] build refuses an --out that is not under an ignored raw/", async () => {
    await expect(go({ out: join(rig.root, "docs", "corpus") })).rejects.toThrow(
      /refusing --out/,
    );
    expect(rig.extracted).toEqual([]);
  });
});
