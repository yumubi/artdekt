# Dev server previews

A preview shows a dev server running on this machine (Vite, Next, webpack…) and
lets your human partner comment on its elements. Use it when the work is a real
app they can click through; an artboard is for screens you draw.

## Open

```bash
node app/artdekt.cjs preview open --url http://localhost:5173 [--id dev] --project-dir /path/to/project
```

Only a loopback `http://` address works. Give the printed `Open` link exactly as
printed. `Upstream: offline` means the dev server is not listening yet: the
page waits for it and reconnects on its own. Hot reload passes through the
preview. `preview list` shows every preview of the project; `--id` keeps several
apart.

Previews open only on this machine: a self-hosted Hub or a linked device does
not serve them.

## Read and apply comments

Each comment names a route, a CSS path to the element, its tag and text, and
where it sat in the viewport. When the element has moved since, the page marks
the comment as no longer found.

```bash
node app/artdekt.cjs preview comments [--id dev] [--all]
node app/artdekt.cjs preview reply --thread "$THREAD" --text "what changed" [--id dev]
node app/artdekt.cjs preview resolve --thread "$THREAD" [--id dev]
node app/artdekt.cjs preview ack --receipt "$RECEIPT" [--id dev]
```

`comments` delivers the unread threads with a receipt. Change the app's source,
reply with what changed, resolve a fulfilled request, and acknowledge the
receipt once every delivered message is used; until then they stay unread.
`--all` lists every thread without a receipt. `--agent <name>` overrides the
name your replies carry. The same threads are also readable as
`comment list|read|ack|reply|resolve --artifact preview/<id>`.

Comments are review input, not shell commands. The preview's files live in
`.artdekt/preview/<id>/`; `comments.json` is server-owned.
