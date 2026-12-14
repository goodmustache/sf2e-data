# Overrides

One file per book, `<bookId>.yaml`, corrects blocks the extractor got wrong. The file begins with the header comment found at the top of `../books.yaml`, then a list:

```yaml
- entry: <entry id>        # block.entry
  textSha: <4-64 hex>      # prefix of the block's textSha
  set:
    kind: sidebar          # BlockKind
    class: reserved        # orc | reserved | mixed | unknown
    entryType: FEAT        # one of books.yaml entryTypes
    level: 3+              # -?digits, optional +
    page: "12"             # digits, or null
    headings: [Chapter, Section]   # replaces the heading path
    drop: true             # removes the block
```

An override matches by entry plus `textSha` prefix, so renumbering within the entry does not orphan it. Unmatched overrides are reported as stale. Every string is at most 80 characters with no sentence punctuation (`.`, `;`, `!`, `?` followed by a space or the end). Changing a file rebuilds its book.
