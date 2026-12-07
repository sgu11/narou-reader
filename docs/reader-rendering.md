# Reader rendering

Cozy uses native DOM text for selection, search, paragraph anchors, and active
reading progress. The reader payload supplies one text layout for online and
saved reading. See [architecture](architecture.md) for the offline contract.

| Setting         | Contract                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Palette         | Sepia is the default. Explicit paper, night, and system selections use the `theme` cookie. Persist `theme=system` explicitly |
| Typography      | `reader-prefs` sets the initial CSS variables. Default MaruBuri at 17px with a 680px maximum prose width. Sizes span 15–22px |
| MaruBuri        | Same-origin Regular 400 and Bold 700 WOFF2. Legacy Extra Bold maps to Bold. Japanese uses the serif fallback                 |
| Alternate fonts | Optional same-origin stylesheets and font assets. Explicit downloads save the assets needed by the selected font             |

For verified Syosetu HTML ruby, the Japanese view renders author emphasis
above the marked characters. With matching text layouts, Korean displays
dot or legacy ellipsis markers as emphasis only when the corresponding
source line has the same count of known emphasis spans. Legacy Japanese
plain text can supply evidence through `(・)`, `（・）`, and `《・》`.
Ordinary parenthesized ellipses remain visible on unmarked lines.

JA·KO pairs corresponding paragraphs directly. Unaligned layouts use local
structural cues and can show unmatched or grouped paragraphs. Switching modes
preserves the current viewport anchor where available. Comparison views and
chapters without source text leave saved progress unchanged.

Use Chromium for rendering and offline checks. Validate font responses and
actual faces through CDP `CSS.getPlatformFontsForNode`. Computed family names
alone can include unloaded fonts. See [runtime operations](runtime-operations.md).
