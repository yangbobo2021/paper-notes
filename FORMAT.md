# Paper Notes Package 1

`.papernotes` is a ZIP file containing one paper with an English facsimile and a Chinese reading view. The logical paths use ASCII and forward slashes, are case sensitive, and are unique. JSON is UTF‑8. The package is self-contained.

## Files

| Path | Purpose |
| --- | --- |
| `manifest.json` | Package identity and integrity |
| `source.pdf` | Original PDF bytes |
| `sentences.json` | Ordered index of stable bilingual anchors |
| `layout.json` | Page geometry, drawing order, fonts, and display elements |
| `annotations.json` | Saved annotations and AI conversation history |
| `assets/<name>.png`, `assets/<name>.woff2` | Images and fonts referenced by the layout |

The manifest is an object with `format: "paper-notes"`, `version: 1`, `documentId` (a stable nonempty string), `title`, `titleZh`, and `files`. The latter maps every payload path to its lowercase, 64-digit SHA-256 digest. The digest of `source.pdf` identifies the exact PDF edition. The file list excludes the manifest itself. Use ordinary DEFLATE or stored ZIP entries. Package readers reject duplicate or unlisted entries, encrypted files, invalid paths, unsupported compression or version, and digest mismatches. V1 readers support 2,000 files, up to 64 MiB per file and 128 MiB total uncompressed payload.

## Text and anchors

`sentences.json` is an array of objects with `id`, `en`, `zh`, `page`, `endPage`, `kind` (optional), and `section` (optional). IDs match `[A-Za-z0-9_-]+`. Page values are the positive integer labels in the layout; a single-page entry uses the same start and end. Array order is reading order. Each ID has exactly one starting point in each reading view and may bind multiple fragments, including fragments on later pages. Reflow and translation revisions reuse existing IDs. A changed source hash or ambiguous anchor mapping calls for a conflict decision.

## Layout

`layout.json` contains `fonts`, `toc`, and `views`. The views `en` and `zh` are arrays of pages with `number`, `width`, `height`, and `items`. Both views cover the same pages, in order, with the same positive page dimensions. Dimensions and coordinates are in PDF points, with origin at the top-left and positive axes toward the right and bottom. The renderer scales them with the page width. Array order is DOM order. For the facsimile, positioned text paints above diagrams and rules; otherwise overlapping items with the same paint level follow array order.

- Font entries contain `id`, CSS `family`, `asset`, and numeric percentage overrides `ascent`, `descent`, and `lineGap`. The embedded font applies to its explicit fixed-text runs. An optional `fallback` is `serif` (Georgia/serif, default), `sans` (UI sans-serif), or `mono` (UI monospace). Chinese text uses Songti SC, Noto Serif CJK SC, SimSun, then a platform serif. Embedded type faces for the shared reading style may be named Paper Libertine and Paper Inconsolata. Installed fallback fonts can change glyph metrics and wrapping.
- A `line` item has `items` containing literal whitespace and `text` runs. A fixed `text` run has `text`, `x`, `y`, `width`, `size`, `color` as `#rrggbb`, and an optional font ID in `font`. The Y value is the CSS line box top, with an explicit font size and fixed line height of 1. A text run can sit directly in the page list.
- A `rule` item has `x`, `y`, `width`, `height` for a black rectangle. An `image` has `asset`, native pixel `pixelWidth` and `pixelHeight`, and `alt`. Fixed images also have `x`, `y`, `width`, `height` in points. A flow image can carry an allowed `roles` token for its size treatment. A complex figure may be a cropped PNG, while its caption lives in the text layer.
- A flow `element` has a semantic `tag`, `items`, optional `roles`, and optional `box: [x, y, width]` for a positioned region. This defines the location and width of blocks like columns and captions, with the flow renderer measuring their content height. The positioned roles `zh-paper-column`, `zh-paper-title`, `zh-running-head`, `zh-paper-license`, and `zh-paper-page-num` require this box. Typical HTML tags are `p`, `span`, headings, `figure`, `figcaption`, `pre`, `code`, `table`, `thead`, `tbody`, `tr`, `th`, and `td`. The renderer owns the stylesheet and the render contract's allowed tags and roles. Text children are strings. Optional element fields are `href` (for links), `label`, `language`, `rowSpan`, `colSpan`, `scope`, and `lineNumber` (code). Tables use actual rows and cells, including spans. The English facsimile may encode table glyphs and rules as positioned items instead.
- Items and elements may declare arrays `anchors`, `starts`, and `targets`. A start ID is also in that item's anchors. Target IDs identify navigation locations and are unique per view. `toc` entries have `id` (an existing target in each view) and `label`. Page navigation IDs are generated from language and page number.

The renderer uses the declared data to produce native HTML. V1 does not include executable source or author-supplied stylesheets. Unsupported source elements require converter review or a bounded image asset. Passing structural checks does not establish fidelity to the PDF; compare page rendering and visual content separately.

## Saved annotations

`annotations.json` is an array. The reader groups notes by sentence reading order and preserves their order within the same sentence. A note has a portable `id`, `sentenceId`, `body`, `version` (positive integer), `createdAt`, `updatedAt`, and ordered `rounds`. A round has `id`, `question`, `askedAt`, `answer`, `answeredAt`, and `reviewedAt`. Timestamps use UTC ISO 8601 with milliseconds. The last three fields are nullable, an unanswered round has no review date, and only the last round can be unanswered. The reader derives the review status from the history. A new conversion uses the empty annotation array.

Identities in this file are portable; SQLite numeric identifiers are allocated by the importing application. An identical repeated import is a no-op. An existing document with differing content or notes is reported as a conflict. A legacy document can be attached explicitly only if its current bilingual anchors and saved notes match the package; attaching keeps its existing SQLite note and round rows.

## Producer and consumer checks

A producer (including Codex) may populate the files in a directory, then use the shared builder to stamp digests and run the same validator as import. The builder emits a bundle only after validation. The acceptance sample exercises PDF and resource integrity, rendering of both views, annotation round-trip, hover, selection, and persistence. The reference renderer and validation tooling are part of this repository.

## Producer commands

Generate the source PDF, layout, bilingual index, annotation array and assets in a staging directory. Write the manifest metadata with a `files` object or omit that object before building. The builder replaces it from actual bytes.

```sh
python3 tools/paperpack.py build ./paper-stage ./paper.papernotes
python3 tools/paperpack.py validate ./paper.papernotes
node src/cli.mjs package-import paper ./paper.papernotes
node src/cli.mjs package-export paper ./reviewed.papernotes
```

The Python 3 codec uses the standard library. Paper Notes may be pointed to a different Python executable through `PAPER_NOTES_PYTHON`. The decoded layout produces the same DOM contract as the legacy viewer. The V1 reader renders imported data into a cache in SQLite and keeps the validated original bundle for export with current annotations.
