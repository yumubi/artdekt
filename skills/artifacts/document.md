# Document artifacts

**Remote binding:** read [remote.md](remote.md) first. Pull before editing existing
source, then push before check/reply. Local live-file and streaming instructions
below do not synchronize a remote server; upload complete valid artifacts.

A living doc at `.artdekt/artifacts/document/<id>/`. You write it; your human
partner reads it in their browser, comments on passages, and can fix text in
place. Their edits and yours merge live.

This is where architecture and engineering decisions are argued — design
docs, reviews, proposals and flow walkthroughs — with diagrams, code and
tables.

| File            | Written by         | Holds                                                       |
| --------------- | ------------------ | ----------------------------------------------------------- |
| `doc.xml`       | you and the server | the document, in LiteXML                                    |
| `comments.json` | the server only    | comment threads; use the `comment` commands below           |
| `assets/`       | you                | images and Excalidraw scenes, referenced as `assets/<name>` |

## Editing doc.xml

- Re-read it before every edit: their typing and the server's block ids land
  in the file. Edit in place, touching only the blocks you mean to change.
  A whole-file write from an old copy reads as deleting their text.
- The server rewrites the file in its own form after each save: it indents
  blocks, adds ids, writes `<strong>` as `<b>`, `<em>` as `<i>`, `<del>` as
  `<s>`, and `/>` as ` />`. Copy the text you match from that fresh read,
  never from what you wrote earlier.
- Keep the `id` on every top-level block; comments hang on it. The server
  adds ids to blocks you write without one.
- When you edit a whole copy rather than in place, save it with
  `write-document --artifact document/<id> --base <copy before the edit> --input <edited copy>`.
  It writes only while `doc.xml` still equals the base copy; otherwise it
  refuses, and you copy again and redo the edit. Without `--base` it creates a
  new document and refuses if one exists.
- Then run `check` as `SKILL.md` says; it is the validation, so don't
  parse `doc.xml` yourself. A rejected edit names the tag; the file stays as
  you wrote it until you fix it. `"merging": true` means a long edit is
  still playing into the document: run `check` again.

## Questions in a document

Use a top-level `<ask>` when the reader should answer inside the document. Use
stable, distinct keys and option IDs made of ASCII letters, digits, hyphens or
underscores. Keep those identifiers when moving a question or editing its wording.

```xml
<ask key="ship-date" prompt="When should we ship?"
     options='[{"id":"now","label":"Ship now"},{"id":"later","label":"Next week"}]'
     recommended="now" />
<ask key="ship-constraints" prompt="What constraints should we account for?" />
```

Supply two to twenty options for a choice. `recommended` marks an option that
the reader may select. A question without options accepts a typed answer. Escape
XML attribute characters such as `&amp;` and `&gt;`. Run the document check
before sending the artifact link.

The reader saves a draft for each question, then submits every saved answer
on the page at once with **Submit all answers**. Readers with document access
share one draft per question. Until any answer in it is settled, the reader can
withdraw the submission and the answers become drafts again. Treat a submitted
answer as a snapshot of that wording and those options. Answers and drafts are
stored separately from `doc.xml`; public views show the question and its
options. Approval asks (`approve="…"`) are decided on the page only.

Every session watching the document is told when a page is submitted. Read what
waits and settle each answer after applying it:

```bash
# DOC is the document ID, ASK the ask's key.
node app/artdekt.cjs comment list --artifact "document/$DOC" --section asks --detail
node app/artdekt.cjs comment note --artifact "document/$DOC" --ask "$ASK" --text "what changed"
```

`list` without `--section` shows the ask counts in its summary. A second note on
the same ask fails with `E_ASK_SETTLED` and names who settled it: another
session already applied it. Never invent an answer.

When your human partner tells you an answer in the terminal, record it as a
draft, and submit only when they say to:

```bash
node app/artdekt.cjs comment answer --artifact document/<id> --ask <askId> --choice <optionId>
node app/artdekt.cjs comment answer --artifact document/<id> --ask <askId> --text "<their answer>"
node app/artdekt.cjs comment answer --artifact document/<id> --ask <askId> --clear
node app/artdekt.cjs comment submit --artifact document/<id> [--withdraw]
```

The page labels each answer you recorded as recorded by you, and shows your
note under it once settled.

## Reference another artifact

Place a top-level `<ref>` where the reader should open another work. Use the
stable address from its verified artifact link, without the origin, query,
access key or share token.

```xml
<ref type="artboard" target="A12345678901234567890" group="proposal" label="Proposal review" />
<ref type="document" target="D12345678901234567890" block="decision" label="Approved decision" />
<ref type="html" target="B12345678901234567890" label="Interactive preview" />
<ref type="storyboard" target="C12345678901234567890" label="Launch walkthrough" />
```

Use the target type: `document`, `html`, `artboard`, `whiteboard`, `slides`, or
`storyboard`. A reference opens the whole artifact by default. For an artboard
only, use either `group` or `board` to focus an exact ID, even when a group and
a board have the same ID. When the target group
uses human verification, the authenticated document shows its current verdict.

For a document, `block` names the `id` of a top-level block such as
`<h2 id="decision">Decision</h2>`. Keep that ID when updating or moving the
block. Use the current document's stable address to jump within it. A reference
to another document opens a read-only pane on desktop, with a link to open the
document itself. Narrow screens open the document at the block. If the block
is gone, the reference opens the top of the authorized document. Public
sharing requires an explicit selection to publish the referenced document as
a separate whole-document snapshot.

Run the document check and open each reference in the browser with the intended
reader's access. The destination is resolved when the reference is opened. A
public source snapshot shows the reference text. Readers access a separately
shared destination through its own share link.

## Reuse design rules in implementation reviews

When the team has selected a direction, keep the approved rules in a separate
versioned JSON manifest. Give each rule a stable ID and record its decision
source, such as a design review or source commit. Render a readable document
with `node app/artdekt.cjs design-spec --input design.json`. Use `--json`
to get its SHA-256 `revision`. The manifest starts with `schema: 1`,
`title` and `rules`. Each rule has `id`, `category` (typography,
color, layout or component), `title`, `requirement` and `source`.

Keep the exact reviewed manifest alongside its evidence. In the
`verify-report` input set `designSpec` to `{ file, revision, target }`,
where `file` is relative to the report manifest and `target` is the stable
address of the design document. Put the matching IDs in `rules` on each check
or human review. Deliver the verification report as the single reader-facing
entry when the reader asks for one link. It includes the pinned rule text, links to
the reusable design document and the live artboard verdict, and identifies unchecked
rules. Preserve a separate file for a new spec revision and set its
`previous` digest so older reports still identify the original rules.

## Verdicts on a verification report

Record a verdict only when your human partner asks for one. Each human review
in a report is a claim on an artboard verify group; each unverified item is a
gap with its own block ID (give `gaps[].id` in the input, or one is made from
the title).

```bash
node app/artdekt.cjs comment list   --artifact document/<report> --kind verify
node app/artdekt.cjs comment pass   --artifact document/<report> (--claim <claimId> | --all) [--text "<note>"]
node app/artdekt.cjs comment reject --artifact document/<report> --claim <claimId> --text "<reason>"
node app/artdekt.cjs comment waive  --artifact document/<report> --gap <gapId> [--text "<reason>"]
```

`pass` and `reject` write the verdict on the artboard group the claim points at,
so the report and the artboard show the same state. `waive` leaves a comment on
the gap marked as waived; deleting that comment takes the waiver back. A report
generated before gaps had IDs gets one for each unverified item when the
document opens; `--kind verify` lists them.

## Before writing: choose how to tell it

Before the outline, decide what the reader must come away understanding,
and pick the form that shows it fastest. The first screen says what the
document is about and what it asks of them; a reader who stops there
still has the overview.

| The reader needs to grasp                         | Lead with                                        |
| ------------------------------------------------- | ------------------------------------------------ |
| How parts relate: layers, ownership, dependencies | a structure diagram, then a few lines reading it |
| A decision they must make                         | the conclusion and a table of the open choices   |
| What changes: a migration or refactor             | before and after, side by side                   |
| A flow or protocol                                | one request walked through, as a sequence        |

These are starting points, not a template: mix them, or lead with a
table, an example or a chart when that says it better. Prose carries
what diagrams and tables cannot: reasons, trade-offs, constraints. A
section that is paragraph after paragraph is a sign the form was never
chosen.

Diagrams are `<mermaid>` or `<excalidraw>` blocks, never pictures of
text: a PNG of box-drawing art is still a plain-text diagram, harder to
read and impossible to edit.

## Show the document early

For a new document, look up only what the structure needs, then save a
short, valid `doc.xml` inside a closed `<doc>`: the title, a brief
introduction, and each planned section as its heading followed by a
`<pending>` naming what it will cover:

```xml
<h2>2. Storage</h2>
<pending intent="Where each of the three data kinds lives, and the R2 key prefixes"/>
```

The viewer shows each `<pending>` as a placeholder, with your caret on the
first one.

Before your first lookup, write the body of every section you can already
write, in this save or the next, in any order. Then set the `intent` of each
section still waiting to what you are checking, and look it up. Revise
earlier sections whenever you learn more.

For an existing or interrupted document, fill the gaps instead of starting
a new outline. The document is finished when no `<pending>` is left; report
completion only then.

## Diagrams

This document is a rendered page, not Markdown and not a code comment. Draw
every flow, sequence, state or architecture diagram as a `<mermaid>` block:
the viewer renders it as a diagram readers can open and zoom. Diagram rules
written for code comments or Markdown files, such as box-drawing art in a
monospaced block, are for plain text and do not apply here. A code block
drawn with box-drawing characters is reported in `warnings.json`.

## LiteXML

```xml
<doc>
  <h2>2. Design</h2>
  <p>Events carry a <code>seq</code>; see <a href="https://example.com">spec</a>.</p>
  <ul><li>one</li></ul>
  <ul type="check"><li checked="true">done</li><li checked="false">open</li></ul>
  <p>p95 is <math>t_{95}</math> per window<footnote ref="1"/>.</p>
  <table><tr><th>case</th><th>KB</th></tr><tr><td>single</td><td>6</td></tr></table>
  <codeblock lang="ts"><![CDATA[type Event = { seq: number }]]></codeblock>
  <mermaid><![CDATA[sequenceDiagram
  C->>S: ack(41)]]></mermaid>
  <alert type="note"><p>Offline over 7 days falls back to snapshots.</p></alert>
  <details summary="Alternatives considered"><p>Polling every 5s.</p></details>
  <steps><step title="Install the CLI"><p>Run <code>pnpm build</code>.</p></step>
    <step title="Start the relay"><codeblock lang="sh"><![CDATA[artdekt relay]]></codeblock></step></steps>
  <math display="block">x^2</math>
  <img src="assets/flow.png" alt="flow" caption="Sync flow" width="640"/>
  <excalidraw>assets/flow.excalidraw</excalidraw>
  <chart><![CDATA[{"version":1,"type":"bar","title":"Sync size (KB)","x":"case",
    "series":[{"key":"snap","label":"Snapshot"},{"key":"event","label":"Event"}],
    "data":[{"case":"single","snap":180,"event":6},{"case":"three","snap":150,"event":9}]}]]></chart>
  <dynamic url="assets/backoff.html" initial-height="240"><![CDATA[{"base":200}]]></dynamic>
  <footnote-section><def ref="1">Measured on the staging relay.</def></footnote-section>
</doc>
```

`<pending intent="…"/>` marks a section you have not written yet.
`<math>` is inline unless `display="block"`. `<alert>` `type`: `note`,
`tip`, `important`, `warning`, `caution`. `<ol start="3">` and
`<details open="true">` also work.

`<steps>` is a numbered procedure: one `<step title="…">` per step, in
order, each holding block tags. Use it when a reader follows the steps one
by one and a step needs more than a line; a list of short items stays an
`<ol>`. Write the title without its number: the viewer numbers the steps.

`<chart>` holds one ChartSpec: `type` `bar`|`line`|`area`|`pie`, `x` names
the category field, each `series` key names a numeric field in `data`.
Optional: `title`, `subtitle`, `note`, `source`, `xLabel`, `stacked`,
`donut`, `highlight` (a series key), `format` `{unit, compact, decimals,
signed}`, `y` `{min, max}`, `refs` `[{y, label}]`.

Also `h1`–`h6`, `ol`, `blockquote`, `hr`, and inline `b i u s sub sup mark br`.
`strong`, `em` and `del` are read as `b`, `i` and `s`. Any other tag is
rejected.

## Live blocks

`<dynamic>` embeds `assets/<name>.html` as a live block, sandboxed. Write
that file as a small HTML artifact page: [`html.md`](./html.md) and the
`artdekt-*` components in [`ui.md`](./ui.md) apply, but keep it one file with
its scripts and styles inline, and size it by its content, not `vh` or
`height: 100%`. The block sits on the document's own background: don't wrap
it in a `artdekt-card` or give `body` a background.

The CDATA JSON arrives as `window.artdektProps`. Rewriting the file reloads
the block with your human partner's control values kept; changing the
props reloads it with the values reset.

Its errors land in `warnings.json` as `runtime: assets/<name>.html: …`,
complete only once `dynamic["assets/<name>.html"].ran` is `true`.

## Comments

Read and answer comments through the CLI, never through `comments.json`.

```bash
node app/artdekt.cjs comment list --json --project-dir /path/to/project --artifact document/<id> --sections all --detail
node app/artdekt.cjs comment ack --json --project-dir /path/to/project --artifact document/<id> --receipt <receipt>
```

- Reading is three steps. `comment list` alone previews what changed for
  your session and marks nothing read; `--section threads` lists each unread
  thread in one line. `--sections all --detail` (or `comment read --thread
<id>`) delivers the complete threads with a `receipt`. After you have used
  every delivered message (edited, replied, resolved), run `comment ack
--receipt <receipt>`. Until then the threads stay unread, so an
  interrupted session reads them again; a later human reply stays unread
  after the ack. Run it whenever you work on the document, and when a
  message says the document has new comments. `--all` includes threads
  already read; `--limit`, `--cursor`, `--status` and `--waiting-on` page and
  filter.
- Edits your human partner made in the browser, with no comment: `changes
--artifact document/<id>` previews the blocks they changed since you last
  acknowledged, or else since your last write. `changes --detail` delivers
  each block before and after, with a receipt; after you have taken them into
  account, run `changes ack --receipt <receipt>`. `--all` reads the whole
  retained history and needs no ack; `--save <file>` also writes the result
  to a new file.
- Each thread has an `id`, an `anchor` (`blockId`, `quote`), `waitingOn`
  and its `messages`. `"waitingOn": "agent"` means it is waiting on you.
- A comment asking for a change: edit `doc.xml`, reply with what changed,
  resolve only when requested or clearly authorized as settled.
- Reply, with the message on stdin:

  ```bash
  node app/artdekt.cjs comment reply --json --project-dir /path/to/project --artifact document/<id> --thread <thread-id> <<'EOF'
  Changed to 2% and updated the body to match.
  EOF
  ```

- Ask about a passage: `comment add … --block <blockId> --quote "<text>"`,
  message on stdin.
- Ask about one part of a Mermaid flowchart or sequence diagram:
  `--block <blockId> --node <id>`, or `--edge "A->B"` (`"A->B#2"` for the
  second edge between the same two nodes). An unknown node or edge is
  refused with the list that exists.
- Settled: `comment resolve … --thread <thread-id>`.
- An error saying the server is older than the CLI: for local mode run `start`
  again. For remote mode, report the version mismatch and update the self-hosted
  deployment within the user’s authorization; starting locally cannot upgrade it.
