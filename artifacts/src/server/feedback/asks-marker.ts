import path from 'node:path';

import { artifactsRootOf } from '../machine';
import { writeJsonAtomic } from '../state';
import type { AskSubmission } from './store';

/**
 * Session watchers read project files, not the Hub's feedback store, so each page submission
 * or withdrawal also leaves this small marker in the document's review directory.
 */
export const asksMarkerPath = (projectDir: string, id: string) =>
  path.join(artifactsRootOf(projectDir), '.state', 'document', id, 'review', 'asks.json');

export function writeAsksMarker(projectDir: string, id: string, submission: AskSubmission) {
  writeJsonAtomic(asksMarkerPath(projectDir, id), {
    latest: submission.id,
    at: Date.now(),
    count: submission.answers.length,
    state: submission.state,
  });
}
