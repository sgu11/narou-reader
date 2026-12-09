# Translation contracts

## Model settings

| Role     | Workloads                        | Use                                                                 |
| -------- | -------------------------------- | ------------------------------------------------------------------- |
| Worker   | `translate`                      | Episode translation                                                 |
| Reviewer | `bootstrap`, `compare`           | Glossary seeding, bounded correction, and requested semantic review |
| System   | `title`, `summary`, `extraction` | Titles, story memory, and glossary suggestions                      |

The instance selects one provider for the app and workers. CPA uses the
configured `CPA_API_URL` and `CPA_KEY`. Provider model eligibility and
reasoning are validated for the selected transport. The settings screen
preserves existing workload overrides until roles change. Jobs and sessions
capture their execution policy, including Reviewer identity and reasoning.
Eligible batch requests can choose a Worker and low reasoning for that session.
OpenRouter's `exclude` controls visibility. Disabling reasoning also requires
`effort: "none"` and a model that supports it.

## Input and output priority

1. The provider base prompt enforces exact source layout and Korean output.
   Normal translation uses `[1]..[N]` for non-blank lines. Decode restores source
   blank lines and leading fullwidth indentation, drops trailing fullwidth
   padding, and can fall back to raw line normalization. Unresolved layout
   failures block publication.
2. Exact confirmed character and place spellings, author readings, and
   relevant entry notes appear in chunk-local `<active_reference>`. Novel
   translation notes fill gaps under confirmed terms and server guidelines.
   The current source governs facts, voice, and speaker relations.
3. Summaries, prior source and target tails, glossary evidence, and source
   text are data. The model translates the current source block only.

The default guidelines preserve actor and recipient, register changes, idioms,
and original paragraph structure. Spoken dialogue uses double quotes.
Thought, nested quotations, and inline skill labels use single quotes. Book
titles use double angle brackets `《…》`. Author notes may share a marked
request with the body or be translated separately.

HTML ruby emphasis is projected against the exact saved source. Every fitting
chunk-local emphasis phrase goes into `<active_reference>`. Output places
`(・・・)` directly after the corresponding Korean word. Punctuation cleanup
uses nearby title descriptors and label context to normalize paired corner
brackets. Unclassified author-note pairs use single quotes. The body keeps
dialogue-specific handling. Parenthesized Japanese citations retain their
original punctuation.

## Glossary and continuity

Source bootstrap and paired extraction propose character and place names.
Paired extraction needs an aligned Japanese name and Korean spelling.
Suggestions can retain up to three source occurrences with line positions,
source checksums, context and author ruby. Character notes prioritize supported
speech register, relationships, or a key role. Place notes describe the
location's relevance. Notes use up to 80 characters. Unsupported detail is
omitted.

Confirmed two-part katakana names can derive a standalone given name when the
first part has at least three katakana characters and Korean has two parts.
An explicit entry takes precedence and conflicting aliases are suppressed.
Korean name separators become spaces. Derived names have no stored entry ID.

A topic overview, recent recap and up to two aligned bilingual tails provide
continuity. An ordered session periodically compacts this memory. Failed
compaction retains the previous recap. A standalone request can reuse a recap
whose scope ends before the current chapter. A 7,500-unit threshold and
5,500-unit target govern episode chunks. Exact separators are restored and
paired tails are context only.

## Verification and corrections

- Aligned glossary lint checks the corresponding Korean line. It warns when
  no mention matches, or when at least three lines mention the name and fewer
  than half match. Unaligned editions use an edition-level check.
- Script residue checks body and author notes. Exact source-backed Japanese
  citations, corresponding Hanja, and verified character-shape examples are
  permitted. `JAPANESE_PUNCTUATION_LEAK` separately counts leaked punctuation
  and brackets outside parenthesized Japanese citations.
- Partial correction operates on bounded, aligned lines. Verification
  preserves confirmed names, verified citations, numbers, and untouched
  lines. A repair rechecks the selected edition and source revision before
  publishing. Earlier editions remain readable.
- Re-lint recomputes deterministic warnings without a model. Requested
  semantic review proposes changes for explicit approval. See the
  [translation workbench](translation-workbench.md).

## Reproducibility

| Contract         | Version                            |
| ---------------- | ---------------------------------- |
| Benchmark prompt | `benchmark-prompt-contract-v12`    |
| Provider base    | `provider-base-system-prompt-v9`   |
| Shared default   | `default-global-prompt-v9`         |
| Indexed layout   | `indexed-nonblank-lines-v4`        |
| Chunk continuity | `paired-source-target-tail-v3`     |
| Active context   | `story-recap-active-reference-v7`  |
| Episode chunking | `exact-separators-safe-unicode-v6` |

Exact prior built-in defaults resolve to the current default on read.
Edited settings and queued snapshots retain their text. Fingerprints cover
injected prompt and context contracts, confirmed terms, and execution policy.
Benchmark receipts compare fixed inputs. Use synthetic content for shareable
runs and keep private snapshots outside the repository.
