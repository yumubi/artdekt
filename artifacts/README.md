# artdekt-artifacts

Server, viewer and CLI for Artdekt, a local-first artifact workbench for
learning and verification work: artboards, documents, HTML pages, whiteboards
and slides that a coding agent writes into a project and you open in the
browser.

```bash
artdekt # open the library of the current project
artdekt start --project-dir /path/to/project --artifact document/plan --no-open
artdekt --help # every command, and `artdekt <command> --help`
```

The server reads `.artdekt/artifacts/` in the selected project. The Artdekt
skills start it for you; this package also runs standalone. Node.js is
required. Installation and packaging: `docs/install.md` in the Artdekt source.

## License

AGPL-3.0-only — see [LICENSE](LICENSE). The skill documents built into the CLI
are MIT-licensed; their license is `dist/LICENSE-MIT`. The corresponding source for this
package is the `artifacts/` directory of the Artdekt source at the commit that
`artdekt version` prints. Artdekt has no public repository yet: whoever passes
this package on must offer that source with it. Running a modified version as
a network service means offering its source to that service's users
(AGPL section 13).

The application derives from earlier AGPL-3.0 work; `UPSTREAM.md` in the
Artdekt source records that lineage. Artdekt is not affiliated with those
projects.
