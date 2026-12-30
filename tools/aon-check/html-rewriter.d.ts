// SPDX-License-Identifier: Apache-2.0
// The parts of Bun's built-in `HTMLRewriter` that the page parser uses; the type check knows only Node's globals.

interface HTMLRewriterElement {
  readonly tagName: string;
  /** False for a void element such as `<br>`, on which `onEndTag` throws. */
  readonly canHaveContent: boolean;
  readonly attributes: IterableIterator<[string, string]>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  /** Called at the tag that closes the element. For an element without its own end tag, such as an unclosed `<p>`, that is its parent's, and `name` is the parent's. */
  onEndTag(handler: (tag: { readonly name: string }) => void): void;
}

interface HTMLRewriterText {
  /** One chunk of a text node, with its character references undecoded. */
  readonly text: string;
  /** True on the node's last chunk, whose text may be empty. */
  readonly lastInTextNode: boolean;
}

interface HTMLRewriterHandlers {
  element?(element: HTMLRewriterElement): void;
  text?(text: HTMLRewriterText): void;
}

declare class HTMLRewriter {
  on(selector: string, handlers: HTMLRewriterHandlers): this;
  onDocument(handlers: {
    text?(text: HTMLRewriterText): void;
    end?(): void;
  }): this;
  transform(html: string): string;
}
