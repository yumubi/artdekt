import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { buildInfo, hashFile } from './build-info.mjs';
import { root } from './versions.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    'dmg': { type: 'boolean' },
    'identity': { type: 'string' },
    'notary-profile': { type: 'string' },
  },
});
const [output, sha, architecture] = positionals;
const platform = process.platform;
const { dmg, identity, 'notary-profile': profile } = values;
if (
  positionals.length !== 3 ||
  !output ||
  !/^[a-f0-9]{40}$/.test(sha ?? '') ||
  !['arm64', 'x64'].includes(architecture) ||
  !['darwin', 'linux'].includes(platform) ||
  process.arch !== architecture
) {
  throw new Error(
    'Usage on the target Linux or Mac: node scripts/release/package-standalone.mjs <output-dir> <commit> <arm64|x64> [--dmg]',
  );
}
if (dmg && platform !== 'darwin') throw new Error('Disk images require macOS');
if ((identity !== undefined || profile !== undefined) && (!dmg || !identity || !profile))
  throw new Error('Notarization requires --dmg, --identity and --notary-profile together');

const info = buildInfo();
if (info.sha !== sha || info.state !== 'clean')
  throw new Error('Packaging requires the exact clean source checkout');

const node = fs.realpathSync(process.execPath);
const distribution = path.dirname(path.dirname(node));
const nodeLicense = path.join(distribution, 'LICENSE');
if (!fs.existsSync(nodeLicense))
  throw new Error('Use an official Node.js binary distribution with its LICENSE.');

const artifact = `artdekt-v${info.version}-${platform}-${architecture}`;
const directory = path.resolve(output);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-package-'));
const bundle = path.join(temporary, artifact);
const dist = path.join(root, 'artifacts/dist');

function copyNotices(target) {
  // Include notice files for the installed dependency tree. The bundles also retain inline legal comments.
  const store = path.join(root, 'artifacts/node_modules/.pnpm');
  const recorded = new Set();
  for (const entry of fs.readdirSync(store).sort()) {
    const modules = path.join(store, entry, 'node_modules');
    if (!fs.existsSync(modules)) continue;
    const directories = fs.readdirSync(modules, { withFileTypes: true });
    for (const { name } of directories.filter((item) => item.isDirectory())) {
      const location = path.join(modules, name);
      const packages = name.startsWith('@')
        ? fs
            .readdirSync(location, { withFileTypes: true })
            .filter((item) => item.isDirectory())
            .map((item) => path.join(location, item.name))
        : [location];
      for (const dependency of packages) {
        const manifest = path.join(dependency, 'package.json');
        if (!fs.existsSync(manifest)) continue;
        const { name, version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        const identity = `${name}@${version}`;
        if (recorded.has(identity)) continue;
        recorded.add(identity);
        for (const notice of fs.readdirSync(dependency, { withFileTypes: true })) {
          if (
            !notice.isFile() ||
            !/^(?:licen[cs]e|notice|copying|copyright|authors|third[-_ ]party)(?:[._-]|$)/i.test(
              notice.name,
            )
          )
            continue;
          const destination = path.join(target, identity, notice.name);
          fs.mkdirSync(path.dirname(destination), { recursive: true });
          fs.copyFileSync(path.join(dependency, notice.name), destination);
        }
      }
    }
  }
}

function sortedEntries(directory, prefix) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))
    .flatMap((entry) => {
      const relative = `${prefix}/${entry.name}`;
      return entry.isDirectory()
        ? [relative, ...sortedEntries(path.join(directory, entry.name), relative)]
        : [relative];
    });
}

function diskImage(bundledNode) {
  const run = (command, args) =>
    execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const image = path.join(temporary, `${artifact}.dmg`);
  const entitlements = path.join(temporary, 'node-entitlements.plist');
  fs.writeFileSync(
    entitlements,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<plist version="1.0"><dict>',
      '<key>com.apple.security.cs.allow-jit</key><true/>',
      // The pinned Intel Node runtime also uses executable allocations without MAP_JIT.
      ...(architecture === 'x64'
        ? ['<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>']
        : []),
      '</dict></plist>',
    ].join('\n'),
  );
  run('/usr/bin/codesign', [
    '--force',
    '--sign',
    identity ?? '-',
    identity ? '--timestamp' : '--timestamp=none',
    '--identifier',
    'local.artdekt.cli',
    '--options',
    'runtime',
    '--entitlements',
    entitlements,
    bundledNode,
  ]);
  run('/usr/bin/codesign', ['--verify', '--strict', bundledNode]);
  run('/usr/bin/hdiutil', [
    'create',
    '-quiet',
    '-ov',
    '-format',
    'UDZO',
    '-volname',
    `Artdekt ${info.version}`,
    '-srcfolder',
    bundle,
    image,
  ]);
  run('/usr/bin/hdiutil', ['verify', '-quiet', image]);
  if (identity) {
    run('/usr/bin/codesign', [
      '--sign',
      identity,
      '--timestamp',
      '--identifier',
      'local.artdekt.cli.disk-image',
      image,
    ]);
    const result = JSON.parse(
      run('/usr/bin/xcrun', [
        'notarytool',
        'submit',
        image,
        '--keychain-profile',
        profile,
        '--wait',
        '--output-format',
        'json',
      ]),
    );
    if (result.status !== 'Accepted')
      throw new Error(`Apple notarization ${result.status} (submission ${result.id})`);
    run('/usr/bin/xcrun', ['stapler', 'staple', image]);
    run('/usr/bin/xcrun', ['stapler', 'validate', image]);
    run('/usr/bin/codesign', ['--verify', '--strict', image]);
  }
  return image;
}

try {
  const payload = path.join(bundle, 'dist');
  const runtime = path.join(bundle, 'lib');
  const notices = path.join(bundle, 'licenses');
  fs.mkdirSync(payload, { recursive: true });
  fs.mkdirSync(runtime);
  fs.mkdirSync(notices);

  for (const file of ['cli.cjs', 'server.cjs', 'viewer', 'runtime'])
    fs.cpSync(path.join(dist, file), path.join(payload, file), { recursive: true });
  const bundledNode = path.join(runtime, 'node');
  fs.copyFileSync(node, bundledNode);
  fs.chmodSync(bundledNode, 0o755);
  fs.copyFileSync(nodeLicense, path.join(notices, 'Node.js.txt'));
  // The license texts are inherited unchanged, so they are named by what they cover, not as
  // artdekt's own notices, and README.txt says where each came from.
  for (const [source, name] of [
    ['LICENSE', 'MIT-skills-and-integrations.txt'],
    ['artifacts/LICENSE', 'AGPL-3.0-application.txt'],
    ['UPSTREAM.md', 'UPSTREAM-anjian.md'],
  ])
    fs.copyFileSync(path.join(root, source), path.join(notices, name));
  fs.writeFileSync(
    path.join(notices, 'README.txt'),
    [
      'Licenses in this Artdekt package',
      '',
      'Artdekt is a fork of anjian (github.com/yusixian/anjian, commit',
      'd66b11946f7eccf688cb1eaa0159590778e27f73), which forked Innei/ryugi v1.51.2.',
      'Artdekt is not affiliated with Innei/ryugi or artideck. The license texts',
      'below are inherited unchanged from that lineage.',
      '',
      '- AGPL-3.0-application.txt: the Artdekt application (server, viewer, CLI,',
      '  everything under dist/). Its corresponding source is the Artdekt commit',
      '  named in build.json.',
      '- MIT-skills-and-integrations.txt: the skills, integrations and documents,',
      '  including the skill documents built into the CLI. The copyright line and',
      '  wording come from the upstream projects.',
      "- UPSTREAM-anjian.md: anjian's record of where its code came from, kept as",
      '  written by anjian.',
      '- Node.js.txt: the bundled Node.js runtime.',
      '- dependencies/: notices of the bundled third-party packages.',
      '',
    ].join('\n'),
  );
  copyNotices(path.join(notices, 'dependencies'));

  fs.writeFileSync(
    path.join(bundle, 'artdekt'),
    [
      '#!/bin/sh',
      'set -eu',
      'bundle=$(CDPATH= cd -P "$(dirname "$0")" && pwd)',
      'exec "$bundle/lib/node" "$bundle/dist/cli.cjs" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  const version = JSON.parse(
    execFileSync(path.join(bundle, 'artdekt'), ['version', '--json'], { encoding: 'utf8' }),
  );
  if (version.version !== info.version || version.sha !== sha || version.state !== 'clean')
    throw new Error('Compiled CLI identity does not match the package source checkout');

  // artdekt has no public repository yet, so the package names its exact source commit instead of a URL.
  // Whoever hands this package to someone else must offer that source with it (AGPL-3.0).
  fs.writeFileSync(
    path.join(bundle, 'build.json'),
    `${JSON.stringify(
      {
        version: info.version,
        commit: sha,
        platform,
        architecture,
        node: process.version,
        source: `artdekt commit ${sha}; no public repository yet. Distribute the matching source with this package.`,
        nodeSource: `https://nodejs.org/dist/${process.version}/node-${process.version}.tar.gz`,
        install: 'docs/install.md in the artdekt source',
      },
      null,
      2,
    )}\n`,
  );
  const entries = [artifact, ...sortedEntries(bundle, artifact)];
  const timestamp = new Date('2000-01-01T00:00:00Z');
  for (const file of entries) {
    const destination = path.join(temporary, file);
    const mode = fs.statSync(destination).mode;
    fs.chmodSync(destination, mode & 0o111 ? 0o755 : 0o644);
    fs.utimesSync(destination, timestamp, timestamp);
  }
  fs.mkdirSync(directory, { recursive: true });
  const filename = `${artifact}.${dmg ? 'dmg' : 'tar.gz'}`;
  const archive = path.join(directory, filename);
  if (dmg) {
    if (fs.existsSync(archive)) throw new Error(`Disk image already exists: ${archive}`);
    fs.copyFileSync(diskImage(bundledNode), archive, fs.constants.COPYFILE_EXCL);
  } else if (platform === 'linux') {
    execFileSync(
      '/usr/bin/tar',
      [
        '--format=ustar',
        '--owner=0',
        '--group=0',
        '--numeric-owner',
        '--no-recursion',
        '-czf',
        archive,
        '-C',
        temporary,
        '--verbatim-files-from',
        '-T',
        '-',
      ],
      { input: `${entries.join('\n')}\n` },
    );
  } else
    execFileSync(
      '/usr/bin/tar',
      [
        '--format',
        'ustar',
        '--uid',
        '0',
        '--gid',
        '0',
        '--uname',
        'root',
        '--gname',
        'wheel',
        '--no-recursion',
        '--options',
        'gzip:!timestamp',
        '-czf',
        archive,
        '-C',
        temporary,
        '-T',
        '-',
      ],
      {
        env: { ...process.env, COPYFILE_DISABLE: '1' },
        input: `${entries.join('\n')}\n`,
      },
    );
  fs.writeFileSync(`${archive}.sha256`, `${hashFile(archive)}  ${filename}\n`);
  console.info(archive);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
