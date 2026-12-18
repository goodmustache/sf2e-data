// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { titleCase } from "../../extract/case.ts";

const KEEP = ["SRO", "ZO!", "VESK-8", "AbadarCorp", "UPB"];

describe("titleCase", () => {
  it("[EXTRACT-012] outline casing used when letters match", () => {
    expect(titleCase("LIST OF HAZARDS", "List of Hazards", KEEP)).toBe(
      "List of Hazards",
    );
  });
  it("[EXTRACT-012] the outline's parentheses are taken when the letters match", () => {
    expect(titleCase("LAMP WATCH TRIVIAL", "Lamp Watch (Trivial)", KEEP)).toBe(
      "Lamp Watch (Trivial)",
    );
    expect(
      titleCase("LAMPS RISE! MODERATE", "Lamps Rise! (Moderate)", KEEP),
    ).toBe("Lamps Rise! (Moderate)");
  });
  it("[EXTRACT-012] an outline title with no lowercase letter is put in title case", () => {
    expect(
      titleCase("GLOWING MOSS AND LICHEN", "GLOWING MOSS AND LICHEN", KEEP),
    ).toBe("Glowing Moss and Lichen");
    expect(titleCase("LAMPS RISE!", "LAMPS RISE!", KEEP)).toBe("Lamps Rise!");
  });
  it("[EXTRACT-012] a word with `!` keeps its capitals only when the printed heading has lowercase letters", () => {
    expect(titleCase("Lamps RISE!", undefined, KEEP)).toBe("Lamps RISE!");
    expect(titleCase("WAKE THE LAMP HALL!", undefined, KEEP)).toBe(
      "Wake the Lamp Hall!",
    );
    expect(titleCase("ZO! HOUR!", undefined, KEEP)).toBe("ZO! Hour!");
  });
  it("[EXTRACT-012] typo outline ignored", () => {
    expect(titleCase("HAZARD APPENDIX", "Hazzard Appendix", KEEP)).toBe(
      "Hazard Appendix",
    );
  });
  it("[EXTRACT-012] small words", () => {
    expect(titleCase("THE LAMP OF THE NIGHT", undefined, KEEP)).toBe(
      "The Lamp of the Night",
    );
    expect(titleCase("WHAT IT IS FOR", undefined, KEEP)).toBe("What It Is For");
  });
  it("[EXTRACT-012] kept tokens", () => {
    expect(titleCase("SRO REPAIR", undefined, KEEP)).toBe("SRO Repair");
    expect(titleCase("ZO! HOUR", undefined, KEEP)).toBe("ZO! Hour");
    expect(titleCase("VESK-8 UNIT", undefined, KEEP)).toBe("VESK-8 Unit");
    expect(titleCase("MK 2 RIG", undefined, KEEP)).toBe("MK 2 Rig");
    expect(titleCase("ABADARCORP LAMPS", undefined, KEEP)).toBe(
      "AbadarCorp Lamps",
    );
  });
  it("[EXTRACT-012] parentheses kept", () => {
    expect(titleCase("GLOWMOTH (SWARM FORM)", undefined, KEEP)).toBe(
      "Glowmoth (Swarm Form)",
    );
  });
  it("[EXTRACT-012] hyphenated parts are each cased", () => {
    expect(titleCase("LOW-LIGHT VISION", undefined, KEEP)).toBe(
      "Low-Light Vision",
    );
  });
  it("[EXTRACT-012] parts joined by a dash are each cased", () => {
    expect(titleCase("SOUTH HARBOR—NIGHT LANTERNS", undefined, KEEP)).toBe(
      "South Harbor—Night Lanterns",
    );
    expect(titleCase("LAMPS–AND LANTERNS", undefined, KEEP)).toBe(
      "Lamps–and Lanterns",
    );
  });
  it("[EXTRACT-012] an em dash takes no spaces around it", () => {
    expect(titleCase("SOUTH HARBOR— NIGHT LANTERNS", undefined, KEEP)).toBe(
      "South Harbor—Night Lanterns",
    );
    expect(titleCase("SOUTH HARBOR —NIGHT LANTERNS", undefined, KEEP)).toBe(
      "South Harbor—Night Lanterns",
    );
  });
  it("[EXTRACT-012] ordinals keep a lowercase suffix", () => {
    expect(titleCase("5TH LEVEL", undefined, KEEP)).toBe("5th Level");
    expect(titleCase("BRIGHT TONGUE 19TH", undefined, KEEP)).toBe(
      "Bright Tongue 19th",
    );
  });
  it("[EXTRACT-012] the word after a colon is capitalised", () => {
    expect(titleCase("EVENT 1: THE LAMP", undefined, KEEP)).toBe(
      "Event 1: The Lamp",
    );
  });
  it("[EXTRACT-012] keepCaps applies to a hyphen part", () => {
    expect(titleCase("SRO-UNIT", undefined, KEEP)).toBe("SRO-Unit");
  });
  it("[EXTRACT-012] a keepCaps token is kept", () => {
    expect(titleCase("UPB AND SRO", undefined, KEEP)).toBe("UPB and SRO");
  });
  it("[EXTRACT-012] a token with a digit keeps its printed form, with or without an outline title", () => {
    expect(titleCase("ROLL d20", undefined, KEEP)).toBe("Roll d20");
    expect(titleCase("ROLL D20", undefined, KEEP)).toBe("Roll d20");
    expect(titleCase("ROLL 2D6 DAMAGE", undefined, KEEP)).toBe(
      "Roll 2d6 Damage",
    );
    expect(titleCase("DC 15 CHECK", undefined, KEEP)).toBe("DC 15 Check");
    expect(titleCase("Roll d20", undefined, KEEP)).toBe("Roll d20");
    expect(titleCase("ROLL D20", "Roll d20", KEEP)).toBe("Roll d20");
    expect(titleCase("STEP 1: ROLL D20", "Step 1: Roll D20", KEEP)).toBe(
      "Step 1: Roll d20",
    );
    expect(titleCase("ROLL d20", "ROLL D20", KEEP)).toBe("Roll d20");
    expect(titleCase("THE d20-BASED SYSTEM", undefined, KEEP)).toBe(
      "The d20-Based System",
    );
  });
});
