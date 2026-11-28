import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { detectAgent } from '../server/agent';
import { parseDocument } from '../server/document-codec';
import { recordDocumentWrite } from '../server/document-writers';
import type { CommandSpec } from './command';
import { CliError, projectPaths } from './paths';

const DOCUMENT_ARTIFACT = /^document\/([a-z0-9][a-z0-9-]*)$/;
const DOCUMENT_FILE = 'doc.xml';

function readText(file: string, flag: string) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    throw new CliError(`${flag} file not found: ${file}`);
  }
}

function readCurrent(file: string) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const CHANGED =
  'The document changed since --base was copied. Copy doc.xml again, redo the edit on the new copy, and retry.';

export const writeDocumentCommand: CommandSpec = {
  name: 'write-document',
  summary: 'Create a document, or save an edit made on a copy, without overwriting newer changes',
  usage: ['--artifact document/<id> --input <edited.xml> [--base <original.xml>]'],
  details:
    'Without --base the document must not exist yet. With --base the edit is saved only while doc.xml still equals the base copy, so changes made after the copy are never overwritten.',
  options: {
    artifact: { type: 'string', value: 'document/<id>', help: 'Document to create or edit' },
    input: { type: 'string', value: '<file>', help: 'Edited copy of doc.xml' },
    base: {
      type: 'string',
      value: '<file>',
      help: 'Unedited copy from before the edit (omit to create a new document)',
    },
  },
  run: async ({ values, projectDir }, emit) => {
    const artifact = values.artifact as string | undefined;
    const id = artifact ? DOCUMENT_ARTIFACT.exec(artifact)?.[1] : undefined;
    if (!id)
      throw new CliError(
        '--artifact must be document/<id> (lowercase letters, digits and hyphens)',
      );
    const inputFile = values.input as string | undefined;
    if (!inputFile) throw new CliError('--input <edited.xml> is required');
    const text = readText(inputFile, '--input');
    try {
      parseDocument(text);
    } catch (error) {
      throw new CliError(`--input is not a valid document: ${(error as Error).message}`);
    }
    const baseFile = values.base as string | undefined;
    const base = baseFile == null ? null : readText(baseFile, '--base');

    const { root } = projectPaths(projectDir);
    const dir = path.join(root, 'document', id);
    const target = path.join(dir, DOCUMENT_FILE);
    const current = readCurrent(target);
    if (base == null && current != null)
      throw new CliError(`document/${id} already exists. Pass --base with the copy you edited.`);
    if (base != null && current == null)
      throw new CliError(`document/${id} has no ${DOCUMENT_FILE}`);
    if (base != null && current !== base) throw new CliError(CHANGED, { artifact });

    fs.mkdirSync(dir, { recursive: true });
    const agent = detectAgent(process.env);
    // Recorded before the write, so the server already knows the caller when it sees the change.
    if (agent) recordDocumentWrite(path.join(root, '.state', 'document', id), text, agent);
    const temporary = path.join(dir, `.${DOCUMENT_FILE}.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, text, { flag: 'wx' });
      if (base == null) {
        try {
          fs.linkSync(temporary, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          throw new CliError(
            `document/${id} already exists. Pass --base with the copy you edited.`,
          );
        }
      } else {
        if (readCurrent(target) !== base) throw new CliError(CHANGED, { artifact });
        fs.renameSync(temporary, target);
      }
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    emit({
      type: 'document-written',
      artifact: `document/${id}`,
      created: base == null,
      file: target,
    });
    return 0;
  },
  text: (value) =>
    value.type === 'document-written'
      ? `${value.created ? 'Created' : 'Saved'} ${value.artifact}: ${value.file}`
      : null,
};
