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

V2 Korean prose wraps at word boundaries in both KO and JA·KO. On an episode
page, scrolling down hides the top bar, scrolling up reveals it, and the
bottom reading controls stay available. The top bar also appears at the start
of the page and when its controls receive keyboard focus.

The v2 reading dock links to adjacent episodes and cycles KO, JA·KO and JA
with one language button. The glossary button toggles highlighting, which
defaults to off and saves the reader's selection. The inspector's glossary
tab also offers highlighting for unconfirmed names only.

Use Chromium for rendering and offline checks. Validate font responses and
actual faces through CDP `CSS.getPlatformFontsForNode`. Computed family names
alone can include unloaded fonts. See [runtime operations](runtime-operations.md).
