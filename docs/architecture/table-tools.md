# Chat table tools

Finished Markdown tables with at least two body rows use `MarkdownTable.tsx`.
Inline and streaming messages keep the plain renderer. Foreign content can use these
read-only tools. React cells are retained when rows move, preserving links, code,
emphasis and GFM alignment.

Pure helpers in frontend `state/tableTools.ts` extract cell text, cycle stable
sorting (ascending, descending, original), filter case-insensitively and serialize
RFC 4180 CSV. Blank values stay last in either sort direction. Numeric values,
currency, percentages and ISO dates compare by value, with natural text fallback;
in a mixed column numbers come before text. Cell text reads `@mention`/`/command`
by their name prop (via the hast `node.tagName`, since component names are minified)
and KaTeX by its TeX `<annotation>`, so math is not exported twice.
Tables over five rows show a pill-shaped search field (icon, clear button, Esc clears) and a filtered row count. Filtered-out rows
stay mounted with `visibility: collapse` (`table-row-filtered`), so column widths and
the reply bubble hold still while typing.

Copy CSV reuses CodeBlock's clipboard feedback with a configurable label. Both
exports include the header and current visible rows. CSV prefixes formula-like
text with an apostrophe, except plain numbers.

`state/xlsx.ts` builds inline-string OOXML in a STORE ZIP with CRC32, without
dependencies. Text is XML-escaped and illegal XML characters are dropped.
`xlsxCell` saves plain numbers as numbers, `20%` as 0.2 with a percent format
and `$1,200` (`$ € £ ¥`, `-$5` or `$-5`) as 1200 with a currency format, decimals
as shown, so SUM and charts count them; formats go in `xl/styles.xml` (custom
ids from 164), which also bolds the header. Leading-zero IDs, `+` values and
over 15 digits stay text; text never becomes a formula. A temporary download anchor uses a local-time filename
and releases its Blob URL after the browser starts the download.
Test ids: `table-filter`, `table-copy-csv`, `table-download-xlsx`.
The toolbar stays outside the horizontally scrolling table.

Pure tests in `frontend/tests/state/tableTools.test.ts` cover ordering, filtering,
CSV escaping and formula protection, filenames, CRC32's standard vector and
unpacking the generated XLSX local entries.
