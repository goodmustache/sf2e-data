// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { parsePage } from "../../aon-check/page.ts";
import type { PageModel, Segment } from "../../aon-check/types.ts";

const url = {
  href: "https://2e.aonsrd.com/widgets/1-blue-widget",
  key: "widgets/1-blue-widget",
};

const parse = (body: string, pageUrl = url): Promise<PageModel> =>
  parsePage({
    url: pageUrl,
    fetchedOn: "2026-01-02",
    html: `<html><head><title>Zq</title></head><body><nav>Menu</nav><main id="main">${body}</main><footer>End</footer></body></html>`,
  });
const segmentsOf = async (body: string): Promise<Segment[]> =>
  (await parse(body)).segments;
/** Each segment as its kind and text. */
const linesOf = async (body: string): Promise<string[]> =>
  (await segmentsOf(body)).map(({ kind, text }) => `${kind}: ${text}`);
const icon = (name: string): string =>
  `<span class="action" title="x" role="img">[${name}]</span>`;

describe("[AON-004] text", () => {
  it("reads only <main>, and throws on a page without one", async () => {
    expect(await linesOf("<p>Blue.</p>")).toEqual(["paragraph: Blue."]);
    const page = { url, fetchedOn: "2026-01-02", html: "<p>Blue secret</p>" };
    await expect(parsePage(page)).rejects.toThrow(/<main>/);
    await expect(parsePage(page)).rejects.not.toThrow(/secret/);
  });

  it("decodes named, decimal and hexadecimal references once", async () => {
    expect(
      await linesOf(
        "<p>a &amp; b &#43;1 &#x2B;2 &#X2b;3 &#150; &#128; &mdash; &times; &eacute; &lt;i&gt;</p><p>&amp;lt; &amp;#43;</p><p>a & b &unheard; &#0; &#xFFFFFFFF;</p>",
      ),
    ).toEqual([
      "paragraph: a & b +1 +2 +3 – € — × é <i>",
      "paragraph: &lt; &#43;",
      "paragraph: a & b &unheard; &#0; &#xFFFFFFFF;",
    ]);
  });

  it("joins text that arrives in several chunks", async () => {
    const long = "blue &amp; green ".repeat(20_000).trim();
    expect((await segmentsOf(`<p>${long}</p>`))[0]?.text).toBe(
      long.replaceAll("&amp;", "&"),
    );
  });

  it("reads runs of white space as one space", async () => {
    expect(await linesOf("<p>\n blue\n\t <i>red</i>&nbsp; tea \n</p>")).toEqual(
      ["paragraph: blue red tea"],
    );
  });

  it("leaves out scripts and styles", async () => {
    expect(
      await linesOf("<p>a</p><script>let b;</script><style>c{}</style>"),
    ).toEqual(["paragraph: a"]);
  });

  it("keeps the text of markup that it doesn't know", async () => {
    expect(
      await linesOf('<div class="odd"><blink>One</blink> two</div>'),
    ).toEqual(["paragraph: One two"]);
  });
});

describe("[AON-004] segment ends", () => {
  it("ends a segment at line breaks, rules and block tags", async () => {
    expect(
      await linesOf(
        "a<br>b<br /><br />c<hr>d<div>e<div>f</div>g</div>h<p>i</p>j<ul><li>k</li><li>l<br>m</li></ul>n<section>o</section>p",
      ),
    ).toEqual([
      ..."abcdefghij".split("").map((text) => `paragraph: ${text}`),
      "list-item: k",
      "list-item: l",
      "list-item: m",
      ..."nop".split("").map((text) => `paragraph: ${text}`),
    ]);
  });

  it("reads tags whose end is left out", async () => {
    expect(
      await linesOf("<div><p>a<p>b<div>c</div></div><ul><li>d<li>e</ul><p>f"),
    ).toEqual([
      "paragraph: a",
      "paragraph: b",
      "paragraph: c",
      "list-item: d",
      "list-item: e",
      "paragraph: f",
    ]);
    expect(
      (await segmentsOf('<ul class="traits"><li>Red<li>Blue</ul>'))[0]?.traits,
    ).toEqual(["Red", "Blue"]);
    expect(
      (
        await segmentsOf(
          "<table><tr><th>A<th>B<tr><td>1<td>2<tr><td>3<td>4</table>",
        )
      ).map(({ row }) => row?.cells),
    ).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("an unclosed element that is left out doesn't take what follows", async () => {
    expect(
      await linesOf(
        '<div><p class="creature-elite-weak-links"><a>x</a><p>Blue.</p></div>',
      ),
    ).toEqual(["paragraph: Blue."]);
  });
});

describe("[AON-004] headings", () => {
  it("splits a heading into name, actions, type and level", async () => {
    const [heading] = await segmentsOf(
      `<h1 class="title"><span class="sfs"><a href="/x"><img src="y" alt="SFS Std"></a></span> <a href="/z">Blue Dart</a> <span class="header-action">${icon("two-actions")}</span><span class="feature-level">Spell 8</span></h1>`,
    );
    expect(heading).toEqual({
      kind: "heading",
      text: "Blue Dart [two-actions] Spell 8",
      heading: {
        name: "Blue Dart",
        type: "Spell",
        level: "8",
        actions: "two-actions",
        depth: 1,
      },
    });
  });

  it.each([
    ["Item 2+", { type: "Item", level: "2+" }],
    ["Creature <span>-1</span>", { type: "Creature", level: "-1" }],
    ["Level 3", { level: "3" }],
    ["Cantrip", { type: "Cantrip" }],
    ["Level 2 to 4", { rest: "Level 2 to 4" }],
  ])("reads the level text %s", async (level, parts) => {
    const [heading] = await segmentsOf(
      `<h3>Blue<span class="feature-level">${level}</span></h3>`,
    );
    expect(heading?.heading).toEqual({
      name: "Blue",
      actions: "",
      depth: 3,
      ...parts,
    });
  });

  it("keeps apart two icons joined by 'to' and by 'or'", async () => {
    const actions = async (word: string): Promise<string | undefined> =>
      (
        await segmentsOf(
          `<h2>Blue ${icon("one-action")} ${word} ${icon("three-actions")}</h2>`,
        )
      )[0]?.heading?.actions;
    expect(await actions("to")).toBe("one-action to three-actions");
    expect(await actions("or")).toBe("one-action or three-actions");
  });

  it("keeps a printed casting time and any text after the icon", async () => {
    expect(
      (
        await segmentsOf(
          '<h1>Blue <span class="header-action">10 minutes</span></h1>',
        )
      )[0]?.heading,
    ).toEqual({ name: "Blue", actions: "10 minutes", depth: 1 });
    expect(
      (await segmentsOf(`<h1>Blue ${icon("one-action")} or more</h1>`))[0]
        ?.heading,
    ).toEqual({
      name: "Blue",
      actions: "one-action",
      rest: "or more",
      depth: 1,
    });
  });

  it("keeps a second level as further text", async () => {
    const [heading] = await segmentsOf(
      '<h1>Zed <span class="feature-level">Item 3</span> <span class="feature-level">Item 5</span></h1>',
    );
    expect(heading?.heading).toMatchObject({
      name: "Zed",
      type: "Item",
      level: "3",
      rest: "Item 5",
    });
  });

  it("keeps the action or clarification of a heading without a name", async () => {
    expect(
      await linesOf(
        '<h2><div class="template-build-action" data-url="/actions/7-nap"></div></h2>',
      ),
    ).toEqual(["placeholder: actions/7-nap"]);
    const { clarifications } = await parse(
      '<h2><details class="clarification"><summary>Box</summary>Odd.</details></h2>',
    );
    expect(clarifications).toEqual(["Odd."]);
  });

  it("names the grade of a heading below the item's own", async () => {
    const grades = (
      await segmentsOf(
        "<h1>Blue Kit</h1><h2>Blue Kit (Tactical)</h2><h2>Blue Kit (Elite)</h2><h2>Red Kit (Tactical)</h2>",
      )
    ).map(({ grade, heading }) => [heading?.name, grade]);
    expect(grades).toEqual([
      ["Blue Kit", undefined],
      ["Blue Kit (Tactical)", "Tactical"],
      ["Blue Kit (Elite)", "Elite"],
      ["Red Kit (Tactical)", undefined],
    ]);
  });

  it("uses an action's name as the heading only when the page has no other", async () => {
    const action = `<span class="action-definition"><b class="action-definition-name">Activate—Zip</b> ${icon("one-action")} to ${icon("two-actions")} <span class="traits-parenthetical comma-delimited-list">(<span>red</span><span>blue</span>)</span> <span class="semicolon-delimited-list"><div><b>Frequency</b> once</div><div><b>Effect</b> You zip.</div></span></span>`;
    const segments = await segmentsOf(
      `${action}<div class="trait-text-list"><h2>Traits</h2></div>`,
    );
    expect(segments[0]).toEqual({
      kind: "heading",
      text: "Activate—Zip [one-action] to [two-actions]",
      heading: {
        name: "Activate—Zip",
        actions: "one-action to two-actions",
        depth: 1,
      },
    });
    expect(segments.slice(1).map(({ text }) => text)).toEqual([
      "(red, blue)",
      "Frequency once;",
      "Effect You zip.",
    ]);
    expect((await linesOf(`<h1>Zed</h1>${action}`))[1]).toBe(
      "ability: Activate—Zip [one-action] to [two-actions] (red, blue)",
    );
    expect(
      await linesOf(
        `<b class="action-definition-name">Zip</b> ${icon("reaction")}, You zip.`,
      ),
    ).toEqual(["heading: Zip [reaction]", "paragraph: , You zip."]);
  });
});

describe("[AON-004] traits", () => {
  it("reads one segment with each trait", async () => {
    expect(
      await segmentsOf(
        '<ul class="traits"><li class="trait"><a href="/x">Red</a></li><li class="trait"> tether &#x2B;1</li></ul>',
      ),
    ).toEqual([
      { kind: "traits", text: "Red, tether +1", traits: ["Red", "tether +1"] },
    ]);
  });

  it("reads nothing from an empty list", async () => {
    expect(await linesOf('<ul class="traits"><li> </li></ul>')).toEqual([]);
  });

  it("reads 'Complexity Complex' as a trait, and leaves out 'Complexity Simple'", async () => {
    const page = (word: string, traits: string): string =>
      `<div class="hazard"><h1>Zap</h1>${traits}<div><b>Complexity</b> ${word}</div><p>Blue.</p></div>`;
    const list = '<ul class="traits"><li>Red</li></ul>';
    expect(await linesOf(page("Complex", list))).toEqual([
      "heading: Zap",
      "traits: Red, Complex",
      "paragraph: Blue.",
    ]);
    expect((await segmentsOf(page("Complex", list)))[1]?.traits).toEqual([
      "Red",
      "Complex",
    ]);
    expect(await linesOf(page("Complex", ""))).toEqual([
      "heading: Zap",
      "traits: Complex",
      "paragraph: Blue.",
    ]);
    expect(await linesOf(page("Simple", list))).toEqual([
      "heading: Zap",
      "traits: Red",
      "paragraph: Blue.",
    ]);
    expect(await linesOf(page("Odd", ""))).toContain("ability: Complexity Odd");
    expect(await linesOf("<div><b>Complexity</b> Simple</div>")).toEqual([
      "ability: Complexity Simple",
    ]);
    expect(
      await linesOf(
        '<div class="hazard"><p>It has <b>Complexity</b> Simple</p></div>',
      ),
    ).toEqual(["paragraph: It has", "ability: Complexity Simple"]);
    expect(
      await linesOf(
        '<div class="hazard"><div>It zaps.</div><div><b>Complexity</b> <i>Odd</i></div><div><b>Complexity</b> Simple <i>red</i></div></div>',
      ),
    ).toEqual([
      "paragraph: It zaps.",
      "ability: Complexity Odd",
      "ability: Complexity Simple red",
    ]);
  });
});

describe("[AON-004] fields and abilities", () => {
  it.each([
    "Trigger",
    "Craft Requirements",
    "Effect",
    "Special",
    "Damage",
    "Upgrades",
    "Heightened (+1)",
    "Heightened (3rd)",
    "Critical Success",
    "Success",
    "Failure",
    "Critical Failure",
  ])("reads %s as a field", async (label) => {
    for (const tag of ["b", "strong"])
      expect(
        await segmentsOf(`<div><${tag}>${label}</${tag}> two blue</div>`),
      ).toEqual([
        {
          kind: "field",
          text: `${label} two blue`,
          field: { label, value: "two blue" },
        },
      ]);
  });

  it.each(["<b>Price:</b> 3", "<b>Price</b>: 3"])(
    "leaves the colon out of the label and the value of %s",
    async (markup) => {
      expect((await segmentsOf(`<p>${markup}</p>`))[0]?.field).toEqual({
        label: "Price",
        value: "3",
      });
    },
  );

  it("reads any other bold text as an ability, up to the next field or line", async () => {
    expect(
      await linesOf(
        `<div><b>Red Zap ${icon("reaction")}</b> (odd, blue) <b>Trigger</b> You nap; <b>Effect</b> You wake.<br>More.</div><div><b>Dim</b> It dims.</div><div><b>Hum</b> (odd) It hums.</div><p>It sits. <b>Loud Hum</b> It is loud.</p>`,
      ),
    ).toEqual([
      "ability: Red Zap [reaction] (odd, blue)",
      "field: Trigger You nap;",
      "field: Effect You wake.",
      "paragraph: More.",
      "ability: Dim It dims.",
      "ability: Hum (odd) It hums.",
      "paragraph: It sits.",
      "ability: Loud Hum It is loud.",
    ]);
  });

  it("doesn't start an ability at a bold icon", async () => {
    expect(
      await linesOf(
        `<div><b>Zap</b> <b>${icon("reaction")}</b> It zaps.</div>`,
      ),
    ).toEqual(["ability: Zap [reaction] It zaps."]);
  });

  it("reads an icon without text from its title", async () => {
    expect(
      await linesOf(
        '<p>Use <span class="action" title="One Action"></span> or <span class="action"></span>.</p>',
      ),
    ).toEqual(["paragraph: Use [one-action] or [unknown-action]."]);
  });

  it("keeps an attack's Damage behind it", async () => {
    expect(
      await linesOf(
        `<div><b>Melee</b> <span>${icon("one-action")}</span> beak <span class="adjustable-stat">+9</span> <span class="traits-parenthetical comma-delimited-list">(<span><u>deft</u></span><span><u>reach 10 feet</u></span>)</span>, <b>Damage</b> 1d6<span>+2</span> blue</div><div><b>Ranged</b> spit <b>Damage</b> 1d4</div>`,
      ),
    ).toEqual([
      "ability: Melee [one-action] beak +9 (deft, reach 10 feet),",
      "field: Damage 1d6+2 blue",
      "ability: Ranged spit",
      "field: Damage 1d4",
    ]);
  });

  it("reads each degree of success as a field", async () => {
    expect(
      await segmentsOf(
        '<div><b>Effect</b> It naps.<div class="dos"><div class="dos-entry"><span class="dos-name">Success</span>Half.</div><div class="dos-entry"><span class="dos-name">Failure</span> All.</div></div>Then it wakes.</div>',
      ),
    ).toEqual([
      {
        kind: "field",
        text: "Effect It naps.",
        field: { label: "Effect", value: "It naps." },
      },
      {
        kind: "field",
        text: "Success Half.",
        field: { label: "Success", value: "Half." },
      },
      {
        kind: "field",
        text: "Failure All.",
        field: { label: "Failure", value: "All." },
      },
      { kind: "paragraph", text: "Then it wakes." },
    ]);
  });

  it("ends Languages before Skills", async () => {
    expect(
      await linesOf(
        '<span class="languages"><b>Languages</b> Zed;</span><div><b>Skills</b> Nap +2</div>',
      ),
    ).toEqual(["ability: Languages Zed;", "ability: Skills Nap +2"]);
  });

  it("reads the six ability scores as one field", async () => {
    const scores =
      "<b>Str </b>&#x2B;2 <b>Dex </b>-1 <b>Con </b>&#x2B;4 <b>Int </b>0 <b>Wis </b>&#x2B;1 <b>Cha </b>&#x2B;6";
    expect(
      await segmentsOf(`<div>${scores}</div><div><b>Items</b> cup</div>`),
    ).toEqual([
      {
        kind: "field",
        text: "Str +2, Dex -1, Con +4, Int 0, Wis +1, Cha +6",
        field: {
          label: "Str",
          value: "+2, Dex -1, Con +4, Int 0, Wis +1, Cha +6",
        },
      },
      { kind: "ability", text: "Items cup" },
    ]);
    expect(
      await linesOf(`<div>${scores.replaceAll(/ (?=<b>)/g, ", ")}</div>`),
    ).toEqual(["field: Str +2, Dex -1, Con +4, Int 0, Wis +1, Cha +6"]);
  });
});

describe("[AON-004] lists whose separators the style sheet draws", () => {
  it("adds them, and reads a child that starts with bold text as a field", async () => {
    expect(
      await segmentsOf(
        '<div class="semicolon-delimited-list"><div><b>Range</b> 5 feet</div> <div><b>Oddness</b> —</div><div></div><div><b>Hue</b> blue</div></div>',
      ),
    ).toEqual([
      {
        kind: "field",
        text: "Range 5 feet;",
        field: { label: "Range", value: "5 feet" },
      },
      {
        kind: "field",
        text: "Oddness —;",
        field: { label: "Oddness", value: "—" },
      },
      {
        kind: "field",
        text: "Hue blue",
        field: { label: "Hue", value: "blue" },
      },
    ]);
  });

  it("reads a list in a list", async () => {
    expect(
      await linesOf(
        '<div class="semicolon-delimited-list"><div><b>AC</b> 9</div><div class="comma-delimited-list"><div><b>Fort</b> 1</div><div><b>Ref</b> 2</div></div><div><b>HP</b> 3</div></div>',
      ),
    ).toEqual([
      "field: AC 9;",
      "field: Fort 1,",
      "field: Ref 2;",
      "field: HP 3",
    ]);
  });

  it("keeps the text of other children in the segment around the list", async () => {
    const spells = (names: string[]): string =>
      `<div><b>Odd Spells</b> DC 9; <span class="semicolon-delimited-list"><span><b>2nd</b> (3 slots) <div class="comma-delimited-list">${names.map((name) => `<div><i>${name}</i></div>`).join("\n")}</div></span> <span><b>1st</b> <div class="comma-delimited-list"><div><i>hum</i></div></div></span></span></div>`;
    expect(await linesOf(spells(["nap", "zap"]))).toEqual([
      "ability: Odd Spells DC 9;",
      "field: 2nd (3 slots) nap, zap;",
      "field: 1st hum",
    ]);
    expect(await linesOf(spells(["nap zap"]))).not.toEqual(
      await linesOf(spells(["nap", "zap"])),
    );
    const traits = (inner: string): Promise<string[]> =>
      linesOf(
        `<p><b>Hum</b> <span class="comma-delimited-list">(${inner})</span></p>`,
      );
    expect(await traits("<span>odd</span><span>red</span>")).toEqual([
      "ability: Hum (odd, red)",
    ]);
    expect(await traits("<span>odd red</span>")).toEqual([
      "ability: Hum (odd red)",
    ]);
  });

  it("ends the text around a list that is a block, or a list with fields", async () => {
    expect(
      await linesOf(
        '<div>Red<div class="comma-delimited-list"><div>a</div><div>b</div></div>tea</div>',
      ),
    ).toEqual(["paragraph: Red", "paragraph: a, b", "paragraph: tea"]);
    expect(
      await linesOf(
        '<p><span class="semicolon-delimited-list"><span><b>Cost</b> 3</span></span> tea</p>',
      ),
    ).toEqual(["field: Cost 3", "paragraph: tea"]);
  });

  it("keeps a field going after a list inside it", async () => {
    expect(
      await linesOf(
        '<div class="semicolon-delimited-list"><div><b>Cost</b> <span class="comma-delimited-list"><span>a</span><span>b</span></span> each</div><div><b>Hue</b> red</div></div>',
      ),
    ).toEqual(["field: Cost a, b each;", "field: Hue red"]);
  });

  it("adds them after a block that white space follows, and never to text before the list", async () => {
    expect(
      await linesOf(
        '<div class="semicolon-delimited-list"><div><p>a</p><p>b</p> </div><div>c</div></div>',
      ),
    ).toEqual(["paragraph: a", "paragraph: b;", "paragraph: c"]);
    expect(
      await linesOf(
        '<p>Red.</p><div class="comma-delimited-list"><div><table><tr><td>a</td></tr></table></div><div>b</div></div>',
      ),
    ).toEqual(["paragraph: Red.", "table-row: a", "paragraph: ,b"]);
  });

  it("adds them after a child whose text stands in a block of its own", async () => {
    expect(
      await linesOf(
        '<div class="comma-delimited-list"><div><p>red</p></div><div><p>blue</p></div></div>',
      ),
    ).toEqual(["paragraph: red, blue"]);
    expect(
      await segmentsOf(
        '<div class="semicolon-delimited-list"><div><b>Cost</b><div>tea</div></div></div>',
      ),
    ).toEqual([
      {
        kind: "field",
        text: "Cost tea",
        field: { label: "Cost", value: "tea" },
      },
    ]);
  });

  it("adds them after a child that ends in a line break or an action", async () => {
    expect(
      await linesOf(
        '<div class="semicolon-delimited-list"><div><b>Cost</b> tea<br></div><div><b>Hue</b> red</div></div>',
      ),
    ).toEqual(["field: Cost tea;", "field: Hue red"]);
    expect(
      await linesOf(
        '<div class="comma-delimited-list"><div>nap<div class="template-build-action" data-url="/actions/7-nap"></div></div><div>hum</div></div>',
      ),
    ).toEqual([
      "paragraph: nap,",
      "placeholder: actions/7-nap",
      "paragraph: hum",
    ]);
  });

  it("still ends a segment at a line break inside a child", async () => {
    expect(
      await linesOf(
        '<span class="semicolon-delimited-list"><div><b>Cost</b> tea</div><div><b>Effect</b> You nap.<br><br>You wake.<ul><li>Up</li></ul></div></span>',
      ),
    ).toEqual([
      "field: Cost tea;",
      "field: Effect You nap.",
      "paragraph: You wake.",
      "list-item: Up",
    ]);
  });
});

describe("[AON-004] tables", () => {
  it("reads one row for each body row, with its column headings", async () => {
    expect(
      await segmentsOf(
        "<div><table><thead><tr><th>Hue</th><th>Cost</th></tr></thead><tbody><tr><td>Red<br>ish</td><td>&mdash;</td></tr><tr><td></td><td>2</td></tr></tbody></table></div>",
      ),
    ).toEqual([
      {
        kind: "table-row",
        text: "Red ish | —",
        row: { columns: ["Hue", "Cost"], cells: ["Red ish", "—"] },
      },
      {
        kind: "table-row",
        text: " | 2",
        row: { columns: ["Hue", "Cost"], cells: ["", "2"] },
      },
    ]);
  });

  it("keeps a caption, a second header row, a footer and a lone header", async () => {
    expect(
      await linesOf(
        "<table><caption>Hues</caption><thead><tr><th>Group</th></tr><tr><th>Hue</th></tr></thead><tbody><tr><td>Red</td></tr></tbody><tfoot><tr><td>* Odd.</td></tr></tfoot></table>",
      ),
    ).toEqual([
      "paragraph: Hues",
      "table-row: Group",
      "table-row: Red",
      "paragraph: * Odd.",
    ]);
    expect(await segmentsOf("<table><tr><th>Lone</th></tr></table>")).toEqual([
      {
        kind: "table-row",
        text: "Lone",
        row: { columns: [], cells: ["Lone"] },
      },
    ]);
  });
});

describe("[AON-004] table columns", () => {
  const head = "<thead><tr><th>Hue</th><th>Cost</th><th>Size</th></tr></thead>";
  const cellsOf = async (rows: string): Promise<unknown[]> =>
    (await segmentsOf(`<table>${rows}</table>`)).map(
      ({ row, text }) => row ?? text,
    );
  const columns = ["Hue", "Cost", "Size"];

  it("repeats a cell in each column and row that it covers", async () => {
    expect(
      await cellsOf(
        `${head}<tr><td rowspan="2">Red</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr><tr><td colspan="2">Blue</td><td>9</td></tr>`,
      ),
    ).toEqual([
      { columns, cells: ["Red", "1", "2"] },
      { columns, cells: ["Red", "3", "4"] },
      { columns, cells: ["Blue", "Blue", "9"] },
    ]);
  });

  it("names a column by the lowest heading above it", async () => {
    expect(
      await cellsOf(
        '<thead><tr><th rowspan="2">Hue</th><th colspan="2">Tea</th></tr><tr><th>Cost</th><th>Size</th></tr></thead><tr><td>Red</td><td>1</td><td>2</td></tr>',
      ),
    ).toEqual([
      { columns: [], cells: ["Hue", "Tea"] },
      { columns, cells: ["Red", "1", "2"] },
    ]);
  });

  it("gives a cell across the whole table no column", async () => {
    expect(
      await cellsOf(
        `${head}<tr><td colspan="3">Odd hues</td></tr><tr><td>Red</td><td>1</td><td>2</td></tr>`,
      ),
    ).toEqual([
      { columns: [], cells: ["Odd hues"] },
      { columns, cells: ["Red", "1", "2"] },
    ]);
  });

  it.each([
    ["a heading between rows", '<th colspan="3">Odd hues</th>'],
    ["a wider cell", '<td colspan="4">Odd hues</td>'],
  ])("reads %s across the whole table as a title", async (_, title) => {
    expect(
      await cellsOf(
        `${head}<tr><td>Red</td><td>1</td><td>2</td></tr><tr>${title}</tr>`,
      ),
    ).toEqual([
      { columns, cells: ["Red", "1", "2"] },
      { columns: [], cells: ["Odd hues"] },
    ]);
  });

  it("names the column of a table with only one", async () => {
    expect(await cellsOf("<tr><th>Hue</th></tr><tr><td>Red</td></tr>")).toEqual(
      [{ columns: ["Hue"], cells: ["Red"] }],
    );
  });

  it("leaves a column without a cell empty", async () => {
    expect(
      await cellsOf(
        `${head}<tr><td>Red</td><td>1</td><td rowspan="2">2</td></tr><tr><td>Blue</td></tr>`,
      ),
    ).toEqual([
      { columns, cells: ["Red", "1", "2"] },
      { columns, cells: ["Blue", "", "2"] },
    ]);
  });

  it("ends a cell's rows with its part of the table", async () => {
    expect(
      await cellsOf(
        `${head}<tbody><tr><td rowspan="2">Red</td><td>1</td><td>2</td></tr></tbody><tbody><tr><td>Blue</td><td>3</td><td>4</td></tr></tbody>`,
      ),
    ).toEqual([
      { columns, cells: ["Red", "1", "2"] },
      { columns, cells: ["Blue", "3", "4"] },
    ]);
  });

  it.each([
    [
      "overlapping cells",
      `${head}<tr><td>Red</td><td rowspan="2">1</td><td>2</td></tr><tr><td colspan="2">3</td></tr>`,
      ["Red | 1 | 2", "3"],
    ],
    [
      "a span that isn't a number",
      `${head}<tr><td colspan="x">Red</td><td>1</td></tr>`,
      ["Red | 1"],
    ],
    [
      "more cells than headings",
      `${head}<tr><td>Red</td><td>1</td><td>2</td><td>3</td></tr>`,
      ["Red | 1 | 2 | 3"],
    ],
    [
      "new headings further down",
      "<tr><th>Hue</th><th>Cost</th><th>Size</th></tr><tr><td>Red</td><td>1</td><td>2</td></tr><tr><th>Hue</th><th>Size</th><th>Cost</th></tr>",
      ["Red | 1 | 2", "Hue | Size | Cost"],
    ],
    [
      "new headings below a head",
      `${head}<tbody><tr><td>Red</td><td>1</td><td>2</td></tr><tr><th>Hue</th><th>Size</th><th>Cost</th></tr><tr><td>Blue</td><td>3</td><td>4</td></tr></tbody>`,
      ["Red | 1 | 2", "Hue | Size | Cost", "Blue | 3 | 4"],
    ],
  ])("marks every row of a table with %s", async (_, rows, texts) => {
    expect(await linesOf(`<table>${rows}</table>`)).toEqual(
      ["Hue | Cost | Size", ...texts].map(
        (text) => `paragraph: [unclear table] ${text}`,
      ),
    );
  });

  it("marks every row of a table whose headings follow a row", async () => {
    expect(
      await linesOf(
        "<table><tr><td>Red</td><td>1</td></tr><tr><th>Hue</th><th>Cost</th></tr></table>",
      ),
    ).toEqual([
      "paragraph: [unclear table] Red | 1",
      "paragraph: [unclear table] Hue | Cost",
    ]);
  });

  it("keeps the text of a row outside its cells, and a cell in a wrapper", async () => {
    expect(
      await linesOf(
        "<table><tr><td>A</td>stray 3<span> more</span></tr><tr><form><div><td>B</td></div></form></tr></table>",
      ),
    ).toEqual(["paragraph: stray 3 more", "table-row: A", "table-row: B"]);
  });
});

describe("[AON-004] raised text and images", () => {
  it("marks a superscript and a subscript, but not an ordinal", async () => {
    expect(
      await linesOf(
        "<p>10<sup>2</sup> feet, H<sub>2</sub>, 2<sup>nd</sup></p><table><tr><td>10<sup>2</sup></td></tr></table>",
      ),
    ).toEqual(["paragraph: 10^2 feet, H_2, 2nd", "table-row: 10^2"]);
  });

  it("reads an image's text as a token", async () => {
    expect(
      await linesOf('<p>Nap <img alt="[reaction]"> <img alt="Red cup"></p>'),
    ).toEqual(["paragraph: Nap [reaction] [Red cup]"]);
  });

  it.each([
    '<img src="/reaction.png">',
    '<img alt="" title="Reaction">',
    '<img alt="[ ]" title="Reaction" aria-label="Reaction">',
  ])("reads %s, which has no text, as fixed words", async (image) => {
    expect(await linesOf(`<p>Nap ${image} now.</p>`)).toEqual([
      "paragraph: Nap [image without text] now.",
    ]);
    expect((await segmentsOf(`<h1>Zed ${image}</h1>`))[0]?.heading).toEqual({
      name: "Zed",
      actions: "image without text",
      depth: 1,
    });
  });
});

describe("[AON-004] placeholders", () => {
  it("names the action's page without the query", async () => {
    expect(
      await linesOf(
        'Blue.<div class="ui segment"><div class="template-build-action" data-url="/actions/7-red-nap?partial=True&showSource=false" data-actions-id="7"></div></div>Red.',
      ),
    ).toEqual([
      "paragraph: Blue.",
      "placeholder: actions/7-red-nap",
      "paragraph: Red.",
    ]);
    expect(
      (
        await segmentsOf(
          '<div class="template-build-action" data-url="/actions/7-red-nap?a=1"></div>',
        )
      )[0]?.action,
    ).toEqual({
      href: "https://2e.aonsrd.com/actions/7-red-nap",
      key: "actions/7-red-nap",
    });
  });

  it.each([
    "",
    ' data-url="//elsewhere.test/7-red"',
    ' data-url="/actions/../7-red"',
    ' data-url="https://elsewhere.test/actions/7-red"',
  ])("keeps one without a usable address:%s", async (attribute) => {
    const segments = await segmentsOf(
      `<div class="template-build-action"${attribute}></div>`,
    );
    expect(segments).toHaveLength(1);
    expect(segments[0]?.kind).toBe("placeholder");
    expect(segments[0]?.action).toBeUndefined();
  });

  it("follows its own table row", async () => {
    const action =
      '<div class="template-build-action" data-url="/actions/7-nap"></div>';
    expect(
      await linesOf(
        `<table><tr><td>A</td></tr><tr><td>B${action}</td></tr><tr><td>C</td></tr></table>`,
      ),
    ).toEqual([
      "table-row: A",
      "table-row: B",
      "placeholder: actions/7-nap",
      "table-row: C",
    ]);
    expect(
      await linesOf(
        `<table><tr><td>${action}</td></tr><tr><td>C</td></tr></table>`,
      ),
    ).toEqual(["placeholder: actions/7-nap", "table-row: C"]);
  });

  it.each([
    ["a heading", "<h1>Red%</h1>", "heading: Red"],
    [
      "a heading's level",
      '<h1>Red<span class="feature-level">Feat 1%</span></h1>',
      "heading: Red Feat 1",
    ],
    ["bold text", "<div><b>Red%</b></div>", "ability: Red"],
  ])("isn't lost in %s", async (_, markup, line) => {
    const action =
      '<div class="template-build-action" data-url="/actions/7-nap"></div>';
    const lines = await linesOf(markup.replaceAll("%", action));
    expect(lines).toHaveLength(2);
    expect(lines).toContain(line);
    expect(lines).toContain("placeholder: actions/7-nap");
  });

  it("isn't lost in a table cell", async () => {
    expect(
      await linesOf(
        '<table><tr><td>Red<div class="template-build-action" data-url="/actions/7-nap"></div></td></tr></table>',
      ),
    ).toEqual(["table-row: Red", "placeholder: actions/7-nap"]);
  });
});

describe("[AON-004] AoN's additions", () => {
  it("reports a clarification apart from the text", async () => {
    const model = await parse(
      '<p>Blue.</p>Red.<details class="clarification"><summary>Box</summary>It is <b>odd</b>.</details>Tea.',
    );
    expect(model.clarifications).toEqual(["It is odd."]);
    expect(model.segments.map(({ text }) => text)).toEqual([
      "Blue.",
      "Red.",
      "Tea.",
    ]);
    expect(model.url).toBe(url);
  });

  const definition = (text: string): string =>
    `<div class="trait-text-item"><strong class="trait-text-name">Odd:</strong><span class="trait-text-description">${text}</span></div>`;
  const family = (inner: string): string =>
    `<div class="creature-family"><div class="creature"><h3>All Creatures in "Zed"</h3><table><tr><td>Zed</td></tr></table>${inner}</div></div>`;

  it.each([
    [
      "the banner",
      '<div class="agreement-banner-wrapper"><div><a>News</a></div><hr></div>',
    ],
    [
      "page navigation",
      '<div class="page-navigation-wrapper"><div><span><a>Teas</a></span></div></div>',
    ],
    [
      "sources",
      '<div class="sources"><strong>Source</strong> <a>Zq pg. 1</a>, <a>Zr pg. 2</a></div>',
    ],
    [
      "trait definitions",
      `<div class="trait-text-list"><h2>Traits</h2>${definition('You nap.<br>Hum.<div class="template-build-action" data-url="/actions/7-nap"></div>')}</div>`,
    ],
    [
      "Recall Knowledge",
      '<div class="creature-recall-knowledge"><b><a>Recall Knowledge</a></b> DC <span class="adjustable-stat-message is-weak">7</span> <span class="adjustable-stat-message is-default">9</span><span>&bull;<div class="comma-delimited-list"><div>Odd</div><div>Blue Lore (Hum)</div></div></span></div>',
    ],
    [
      "elite and weak links",
      '<p class="creature-elite-weak-links"><a>Elite</a> | <a>Weak</a></p>',
    ],
    [
      "an elite value",
      '<span class="adjustable-stat-message is-elite">(+2 damage to cantrips, +4 damage to other spells)</span>',
    ],
    [
      "a weak value",
      '<span class="adjustable-stat-message is-weak">(-2 damage to cantrips, -4 damage to other spells)</span>',
    ],
    [
      "a weak value with minus signs",
      '<span class="adjustable-stat-message is-weak">(&minus;2 damage to cantrips, &minus;4 damage to other spells)</span>',
    ],
    [
      "an elite mark",
      '<span class="adjustable-stat-message is-elite">Elite</span>',
    ],
    [
      "a weak mark",
      '<span class="adjustable-stat-message is-weak">Weak</span>',
    ],
    [
      "linked images",
      '<div class="image-mappings"><a><img alt="Zed"></a></div>',
    ],
    ["the creature family", family("<h2>Zeds</h2><p>They nap.</p>")],
    ["the play mark", '<span class="sfs"><a><img alt="SFS Odd"></a></span>'],
    [
      "the play mark without text",
      '<span class="sfs"><a><img src="/x.png"></a></span>',
    ],
  ])("leaves out %s", async (_, addition) => {
    expect(await linesOf(`<p>Red.</p>${addition}<p>Blue.</p>`)).toEqual([
      "paragraph: Red.",
      "paragraph: Blue.",
    ]);
  });

  it.each([
    ["banner", '<div class="agreement-banner-wrapper"><a>News</a> Tea 3</div>'],
    [
      "navigation",
      '<div class="page-navigation-wrapper"><a>x</a><h2>Tea 3</h2></div>',
    ],
    [
      "sources",
      '<div class="sources"><strong>Source</strong> <a>Zq</a><p>Tea 3</p></div>',
    ],
    ["unnamed sources", '<div class="sources"><a>Tea 3</a></div>'],
    [
      "definitions",
      `<div class="trait-text-list"><h2>Traits</h2>${definition("x")}<p>Tea 3</p></div>`,
    ],
    [
      "a definition",
      `<div class="trait-text-list">${definition("<h2>Tea 3</h2>")}</div>`,
    ],
    [
      "definitions, between them",
      `<div class="trait-text-list"> ${definition("x")} Tea 3</div>`,
    ],
    [
      "Recall Knowledge",
      '<div class="creature-recall-knowledge"><b>Recall Knowledge</b> DC 9 <div><b>Hum</b> Tea 3</div></div>',
    ],
    [
      "Recall Knowledge without its label",
      '<div class="creature-recall-knowledge">Tea 3</div>',
    ],
    [
      "Recall Knowledge with prose in a block",
      '<div class="creature-recall-knowledge"><b>Recall Knowledge</b> DC 9 <div>You nap: Tea 3</div></div>',
    ],
    [
      "Recall Knowledge with prose in a span",
      '<div class="creature-recall-knowledge"><b>Recall Knowledge</b> DC 9 <span>You nap: Tea 3</span></div>',
    ],
    [
      "Recall Knowledge with prose in its list",
      '<div class="creature-recall-knowledge"><b>Recall Knowledge</b> DC 9 <div class="comma-delimited-list"><div>You nap: Tea 3</div></div></div>',
    ],
    [
      "Recall Knowledge with text between the entries",
      '<div class="creature-recall-knowledge"><b>Recall Knowledge</b> DC 9 <div class="comma-delimited-list"><div>Odd</div>Tea 3</div></div>',
    ],
    [
      "elite links",
      '<p class="creature-elite-weak-links"><a>Elite</a> Tea 3</p>',
    ],
    [
      "the default value",
      '<span class="adjustable-stat-message is-default">Tea 3</span>',
    ],
    [
      "linked images",
      '<div class="image-mappings"><a><img alt="Zed"></a>Tea 3</div>',
    ],
    ["the family", '<div class="creature-family"><p>Tea 3</p></div>'],
    ["a family without markup", '<div class="creature-family">Tea 3</div>'],
    ["the play mark", '<span class="sfs">Tea 3</span>'],
    [
      "a clarification",
      '<details class="clarification"><summary>Box</summary>x<h2>Tea 3</h2></details>',
    ],
    ["other details", "<details><summary>Box</summary>Tea 3</details>"],
    ["noscript", "<noscript>Tea 3</noscript>"],
    ["template", "<template>Tea 3</template>"],
  ])("keeps other text in the markup of %s", async (_, markup) => {
    expect((await linesOf(`<p>Red.</p>${markup}`)).join(" ")).toContain(
      "Tea 3",
    );
  });

  it("reports a clarification among trait definitions or in the family", async () => {
    const box =
      '<details class="clarification"><summary>Box</summary>Tea 3</details>';
    for (const markup of [
      `<div class="trait-text-list">${definition(box)}</div>`,
      family(box),
    ])
      expect((await parse(markup)).clarifications).toEqual(["Tea 3"]);
  });

  it.each([
    ["prose", "You nap.", "You nap."],
    ["a number", "7", "7"],
    ["an action icon", icon("reaction"), "[reaction]"],
    ["a wording inside further markup", "<i>Elite</i><b></b>", "Elite"],
    ["a wording with more text", "Elite cup", "Elite cup"],
    ["the other value's wording", "Weak", "Weak"],
  ])("keeps %s in the markup of an elite value", async (_, inner, text) => {
    expect(
      await linesOf(
        `<p>Red <span class="adjustable-stat-message is-elite">${inner}</span></p>`,
      ),
    ).toEqual([`paragraph: Red ${text}`]);
  });

  it("keeps the text that an unclosed elite or weak value takes in", async () => {
    for (const [name, value] of [
      ["is-elite", "(+2 damage to cantrips, +4 damage to other spells)"],
      ["is-weak", "(-2 damage to cantrips, -4 damage to other spells)"],
    ])
      expect(
        await linesOf(
          `<p>Red <span class="adjustable-stat-message ${name}">${value} tea. You nap.</p>`,
        ),
      ).toEqual([`paragraph: Red ${value} tea. You nap.`]);
  });

  it("closes the gap that a left-out value leaves before punctuation", async () => {
    expect(
      await linesOf(
        '<div>DC <span>9</span> <span class="adjustable-stat-message is-elite"> (+2 damage to cantrips, +4 damage to other spells)</span> <span class="adjustable-stat-message is-weak"> (-2 damage to cantrips, -4 damage to other spells)</span>; red <span class="adjustable-stat-message is-weak">Weak</span> tea</div>',
      ),
    ).toEqual(["paragraph: DC 9; red tea"]);
  });

  it("leaves out the lines 'Archetypes' and 'Vehicle Type'", async () => {
    expect(
      await linesOf(
        '<div><b>Archetypes</b> <a href="/archetypes/1-zed">Zed</a></div><div class="semicolon-delimited-list"><div><b>Price</b> 3</div><div><b>Vehicle Type</b> cart</div></div>',
      ),
    ).toEqual(["field: Price 3"]);
  });

  it.each([
    "<p>You nap. The <b>Archetypes</b> below cost 3 credits.</p>",
    "<p><b>Archetypes</b> You take 4 damage.</p>",
    "<div><b>Archetypes</b> You take 4 damage.</div>",
    '<div><b>Archetypes</b> <a href="/archetypes/1-zed">Zed</a> hums.</div>',
    '<div><b>Archetypes</b> <a href="/conditions/1-zed">Zed</a></div>',
    '<div><b>Archetypes</b> <span><a href="/conditions/1-zed">Zed</a></span></div>',
    "<div><b>Archetypes</b></div>",
    '<div class="semicolon-delimited-list"><div><b>Archetypes</b> hum</div></div>',
    "<ul><li><b>Vehicle Type</b> decides speed: 30 feet.</li></ul>",
    "<div><b>Vehicle Type</b> decides speed: 30 feet.</div>",
    "<div>Its <b>Vehicle Type</b> cart</div>",
    '<div><b>Feats Requiring Zed</b> <a href="/feats/1-nap">Nap</a></div>',
  ])("keeps the words of %s", async (markup) => {
    const words = (await linesOf(markup))
      .map((line) => line.replace(/^[\w-]+: /, ""))
      .join(" ");
    expect(words).toBe(
      (await linesOf(markup.replace("<b>", "<i>").replace("</b>", "</i>")))
        .map((line) => line.replace(/^[\w-]+: /, ""))
        .join(" "),
    );
  });

  const skill = '<a href="/skills/1-odd-zed"> Odd Zed </a>';
  const deity = '<a href="/deities/1-zog">Zog</a>';
  const wordsOn = async (key: string, markup: string): Promise<string> =>
    (await parse(`<p>Red.</p>${markup}<p>Tea.</p>`, { ...url, key })).segments
      .map(({ text }) => text)
      .join(" ");

  it.each([
    ["actions/7-nap", "Skill", skill],
    ["actions/7-nap", "Skill", `${skill}, <a href="/skills/2-hum">Hum</a>`],
    ["spells/7-zap", "Deities", deity],
    [
      "spells/7-zap",
      "Deities",
      `${deity}, <a href="/deities/2-zug">Z'ug-Zed</a>`,
    ],
  ])(
    "leaves out the line on %s with %s and links",
    async (key, label, links) => {
      expect(
        await wordsOn(key, `<div> <strong>${label}</strong> ${links} </div>`),
      ).toBe("Red. Tea.");
    },
  );

  it.each([
    ["on another page", "feats/7-nap", "Skill", skill, "Odd Zed"],
    ["with the label of a spell", "actions/7-nap", "Deities", deity, "Zog"],
    ["with the label of an action", "spells/7-zap", "Skill", skill, "Odd Zed"],
    ["with a link elsewhere", "actions/7-nap", "Skill", deity, "Zog"],
    [
      "with another word",
      "actions/7-nap",
      "Skill",
      `${skill} hum`,
      "Odd Zed hum",
    ],
    [
      "with an unlinked name",
      "actions/7-nap",
      "Skill",
      `${skill}, Hum`,
      "Odd Zed , Hum",
    ],
    ["with only an unlinked name", "actions/7-nap", "Skill", "Hum", "Hum"],
    ["with a number", "actions/7-nap", "Skill", `${skill} 3`, "Odd Zed 3"],
    [
      "with a number in a link",
      "actions/7-nap",
      "Skill",
      '<a href="/skills/1-hum">Hum 3</a>',
      "Hum 3",
    ],
    [
      "with an icon",
      "actions/7-nap",
      "Skill",
      `${skill} ${icon("reaction")}`,
      "Odd Zed [reaction]",
    ],
    [
      "with an icon in a link",
      "actions/7-nap",
      "Skill",
      `<a href="/skills/1-hum">Hum ${icon("reaction")}</a>`,
      "Hum [reaction]",
    ],
    [
      "without a comma",
      "actions/7-nap",
      "Skill",
      `${skill} ${skill}`,
      "Odd Zed Odd Zed",
    ],
    [
      "with a comma at the end",
      "actions/7-nap",
      "Skill",
      `${skill},`,
      "Odd Zed ,",
    ],
    [
      "with another separator",
      "actions/7-nap",
      "Skill",
      `${skill}; ${skill}`,
      "Odd Zed ; Odd Zed",
    ],
    ["without a link", "actions/7-nap", "Skill", "", ""],
  ])("keeps a line %s", async (_, key, label, content, kept) => {
    expect(
      await wordsOn(key, `<div><strong>${label}</strong> ${content}</div>`),
    ).toBe(`Red. ${label} ${kept} Tea.`.replace("  ", " "));
  });

  it("keeps a line 'Skill' whose label or element isn't that of the page's own line", async () => {
    for (const markup of [
      `<div><b>Skill</b> ${skill}</div>`,
      `<p><strong>Skill</strong> ${skill}</p>`,
      `<div><strong>Skills</strong> ${skill}</div>`,
    ])
      expect(await wordsOn("actions/7-nap", markup)).toContain("Odd Zed");
  });

  const before = '<a class="link" href="/rules/1-odd-zed">&lt;&lt; Odd Zed</a>';
  const after = '<a class="link" href="/rules/3-hum">Hum &gt;&gt;</a>';
  const siblings = (previous: string, next: string): string =>
    `<div class="sibling-navigation hide-on-print"> <div class="sibling-navigation-previous"> ${previous} </div> <div class="sibling-navigation-next"> ${next} </div> </div>`;

  it.each([
    ["both rules", before, after],
    ["the previous rule", before, ""],
    ["the next rule", "", after],
  ])("leaves out the links to %s", async (_, previous, next) => {
    expect(await wordsOn("rules/2-nap", siblings(previous, next))).toBe(
      "Red. Tea.",
    );
  });

  it.each([
    [
      "a link elsewhere",
      siblings('<a href="/feats/1-zed">&lt;&lt; Zed</a>', ""),
      "<< Zed",
    ],
    [
      "a link below a rule",
      siblings('<a href="/rules/1-zed/2">&lt;&lt; Zed</a>', ""),
      "<< Zed",
    ],
    [
      "a link without a mark",
      siblings('<a href="/rules/1-zed">Zed</a>', ""),
      "Zed",
    ],
    ["the other side's mark", siblings(after, before), "Hum >> << Odd Zed"],
    [
      "a mark without a name",
      siblings('<a href="/rules/1-zed">&lt;&lt;</a>', ""),
      "<<",
    ],
    [
      "both marks",
      siblings('<a href="/rules/1-zed">&lt;&lt; Zed &gt;&gt;</a>', ""),
      "<< Zed >>",
    ],
    [
      "text before the previous mark",
      siblings('<a href="/rules/1-zed">Tea 3 &lt;&lt; Zed</a>', ""),
      "Tea 3 << Zed",
    ],
    [
      "text after the next mark",
      siblings("", '<a href="/rules/3-hum">Hum &gt;&gt; Tea 3</a>'),
      "Hum >> Tea 3",
    ],
    [
      "both marks on the next side",
      siblings("", '<a href="/rules/3-hum">&lt;&lt; Hum &gt;&gt;</a>'),
      "<< Hum >>",
    ],
    ["no link", siblings("&lt;&lt; Zed", ""), "<< Zed"],
    ["text after the link", siblings(`${before} hum`, ""), "<< Odd Zed hum"],
    [
      "two links on a side",
      siblings(`${before} ${before}`, ""),
      "<< Odd Zed << Odd Zed",
    ],
    [
      "an icon in the link",
      siblings(
        `<a href="/rules/1-zed">&lt;&lt; Zed ${icon("reaction")}</a>`,
        "",
      ),
      "<< Zed [reaction]",
    ],
    [
      "text beside the sides",
      siblings(before, "").replace(/<\/div>$/, "Hum.</div>"),
      "<< Odd Zed Hum.",
    ],
    [
      "another part beside the sides",
      siblings(before, "").replace(/<\/div>$/, "<div>Hum.</div></div>"),
      "<< Odd Zed Hum.",
    ],
    ["no wrapper", `<div>${before}</div>`, "<< Odd Zed"],
    [
      "another wrapper",
      siblings(before, "").replace("sibling-navigation ", "zed "),
      "<< Odd Zed",
    ],
  ])("keeps the navigation to other rules with %s", async (_, markup, kept) => {
    expect(await wordsOn("rules/2-nap", markup)).toBe(`Red. ${kept} Tea.`);
  });

  const nap = '<a href="/feats/1-nap">Nap</a>';
  const feats = `<h3>Feats Requiring Zed&hellip;</h3>${nap}`;

  it("leaves out 'Feats Requiring …' with its links, but no other text", async () => {
    expect(
      await linesOf(
        `<div><h2>Zed</h2>Red.${feats}, <a href="/feats/2-hum">Hum</a></div>Blue.`,
      ),
    ).toEqual(["heading: Zed", "paragraph: Red.", "paragraph: Blue."]);
    expect(await linesOf(`${feats}<p>You hum.</p><h3>Tea</h3>`)).toEqual([
      "paragraph: You hum.",
      "heading: Tea",
    ]);
  });

  it.each([
    [
      '<h2 class="title"><a href="/feats/3-hum">Blue Hum</a></h2>',
      ["heading: Blue Hum"],
    ],
    ['<ul class="traits"><li><a>Tech</a></li></ul>', ["traits: Tech"]],
    ['<p><a href="/feats/3-hum">Hum</a></p>', ["paragraph: Hum"]],
    [
      '<br><a href="/feats/3-fly">Fly</a> up to 20 feet.',
      [
        "heading: Feats Requiring Zed…",
        "paragraph: Nap",
        "paragraph: Fly up to 20 feet.",
      ],
    ],
    [
      ' <a href="/actions/3-hum">Hum</a>',
      ["heading: Feats Requiring Zed…", "paragraph: Nap Hum"],
    ],
  ])("keeps what follows those links: %s", async (markup, lines) => {
    expect(await linesOf(feats + markup)).toEqual(lines);
  });

  it("keeps the heading 'Feats Requiring …' when it has no links", async () => {
    expect(await linesOf("<h3>Feats Requiring Zed&hellip;</h3>")).toEqual([
      "heading: Feats Requiring Zed…",
    ]);
  });

  const effects = (
    effect = "<div><b>Dart</b> It naps.</div>",
    start = "<h2>Critical Specialization Effects</h2>",
  ): string =>
    `${start} <div class="sources"><strong>Source</strong> <a>Zq</a></div><p class="page-header-description">Odd.</p>${effect}`;
  const weapon = (after: string, group = "Dart"): string =>
    `<div class="weapon"><h1>Zed</h1><div class="semicolon-delimited-list"><div><b>Group</b> <a>${group}</a></div></div>${after}</div>`;

  it("leaves out the specialization effect of a weapon's own group", async () => {
    expect(
      await linesOf(weapon(`${effects()}<h3>Zed (Odd)</h3><p>Hot.</p>`)),
    ).toEqual([
      "heading: Zed",
      "field: Group Dart",
      "heading: Zed (Odd)",
      "paragraph: Hot.",
    ]);
  });

  it.each([
    ["on another page", `<h1>Zed</h1>${effects()}`],
    ["of another group", weapon(effects(), "Cup")],
    [
      "after other text",
      weapon(
        effects(undefined, "<h2>Critical Specialization Effects</h2>Tea 3"),
      ),
    ],
    [
      "without its introduction",
      weapon(
        "<h2>Critical Specialization Effects</h2><div><b>Dart</b> It naps.</div>",
      ),
    ],
    [
      "with an action inside",
      weapon(
        effects(
          '<div><b>Dart</b> It naps.<div class="template-build-action" data-url="/actions/7-nap"></div></div>',
        ),
      ),
    ],
    [
      "under a similar heading",
      weapon(effects(undefined, "<h2>Specialization Effects</h2>")),
    ],
  ])("keeps specialization effects %s", async (_, markup) => {
    const lines = await linesOf(markup);
    expect(lines).toContain("ability: Dart It naps.");
    expect(lines.join(" ")).toContain("Specialization Effects");
  });
});
