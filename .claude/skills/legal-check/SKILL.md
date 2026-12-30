---
name: legal-check
description: Check a change for compliance with the Paizo Community Use Policy, the ORC License and this project's privacy rules. Use before merging anything that touches game data, legal notices, UI text and branding, network calls or dependencies.
allowed-tools: Read Grep Glob Bash(git diff *) Bash(git ls-files *) Bash(bun scripts/repo-guard.mjs)
---

# Legal & Privacy Check

LEGAL.md is the reference. These rules are not optional.

## Checks

1. **Run `bun scripts/repo-guard.mjs`.** It confirms that no PDFs or `raw/` files are tracked and that the required notice text is present in LEGAL.md.
2. **Notices unchanged.** If the diff touches LEGAL.md, LICENSE, NOTICE or the app's footer or `/legal` page:
   - the CUP notice is still verbatim;
   - the ORC notice, Reserved Material and Expressly Designated Licensed Material statements are still present.
3. **Game data rules** (sf2e-data, or any fixture that contains game text):
   - Every entity's text declares its `origin` (`TextOrigin`: `VERBATIM_ORC | PARAPHRASE | ORIGINAL`), and a TextBlock's origin fits its source license (DATA-030).
   - Verbatim text is **mechanics only**. It must not include ancestry lore, setting descriptions, story or flavor paragraphs, dialogue, or scenario narrative. Those must be left out or paraphrased.
   - Proper nouns appear only as names and descriptive references. Flag any verbatim passage that contains a proper noun so a human can review it.
   - Every new source has a verbatim attribution line (title, ©, authors) and a trademark notice, and the generated attribution is regenerated.
   - Boons keep their official name and ID.
   - Archives of Nethys (AoN) is read by hand, or with `bun run aon-check` in small paced batches from a hand-written list of the entries being worked on, within the limits of AON-002. Never crawl it, generate lists or addresses by script, run batches in a loop, or change those limits without the maintainer's approval. Hand-written includes a list that a Claude session writes item by item for the work at hand. Copy only ORC mechanics text that matches the book. Never copy AoN's own additions (rewritten cross-references, summaries, tables) or Reserved lore that AoN hosts by its own arrangement with Paizo.
4. **No Paizo art, logos or trade dress.** No images copied from books or from paizo.com, no hotlinked Paizo images, and no styling that imitates Paizo products. Only unmodified Community Use Package assets are allowed.
5. **Free and ungated.** No paywalls, accounts, email capture or other gates.
6. **Privacy.**
   - No analytics, telemetry, error-reporting SDKs, ad scripts, third-party fonts or CDNs.
   - No new network origins: the app may only contact `'self'` and `goodmustache.github.io`. The local `aon-check` command may read `2e.aonsrd.com` within AON-002.
   - Inspect new dependencies for phone-home behavior.
7. **Companion scope.** Telescope calculates the character's values and tracks state the player enters. It doesn't adjudicate outcomes against the GM's numbers, and it doesn't run NPCs or encounters.

## Output

List each check as PASS, FAIL or REVIEW, with evidence (file:line). Any FAIL blocks merge.
