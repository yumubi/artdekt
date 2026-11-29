import type { ServerContext } from '../context';
import { agentBoardCommentsRoute, agentCheckRoute, agentCommentsRoute } from './agent';
import { artboardPositionsRoute } from './artboard-positions';
import {
  artifactApiRoute,
  avatarRoute,
  listRoute,
  previewApiRoute,
  thumbnailRoute,
} from './artifacts';
import { commentRecoveryRoute } from './comment-recovery';
import { boardCommentsRoute } from './comments';
import { contentRoute, robotsRoute, statusRoute } from './content';
import { documentStateRoute, documentWriteRoute } from './documents';
import { previewAgentRoute, previewHumanRoute, previewStateRoute } from './preview';
import { reviewEvidenceRoute } from './review-evidence';
import { selectionSendRoute } from './selection-send';
import { slideDeckRoute } from './slides';
import { slidesAgentCommentRoute, slidesCommentRoute } from './slides-comments';
import { clientSocketRoute } from './sockets';
import {
  storyboardAssetsRoute,
  storyboardJobRoute,
  storyboardNarrationRoute,
  storyboardRenderRoute,
  storyboardRoute,
  storyboardVideoRoute,
} from './storyboard';
import { storyboardAgentCommentRoute, storyboardCommentRoute } from './storyboard-comments';
import type { HttpRoute, UpgradeRoute } from './table';
import { verificationRunsRoute } from './verification-runs';
import { devPreviewShellRoute, libraryRoute, shellRoute, viewerFileRoute } from './viewer';
import {
  whiteboardAgentCommentRoute,
  whiteboardAgentSceneRoute,
  whiteboardCommentRoute,
  whiteboardPagesRoute,
  whiteboardSceneRoute,
} from './whiteboard';

// Order matters: earlier routes shadow later ones.
export const HTTP_ROUTES: HttpRoute<ServerContext>[] = [
  statusRoute,
  robotsRoute,
  contentRoute,
  listRoute,
  avatarRoute,
  previewApiRoute,
  thumbnailRoute,
  agentCommentsRoute,
  agentBoardCommentsRoute,
  agentCheckRoute,
  reviewEvidenceRoute,
  boardCommentsRoute,
  artboardPositionsRoute,
  selectionSendRoute,
  storyboardAssetsRoute,
  storyboardNarrationRoute,
  storyboardRenderRoute,
  storyboardJobRoute,
  storyboardVideoRoute,
  storyboardCommentRoute,
  storyboardAgentCommentRoute,
  storyboardRoute,
  slideDeckRoute,
  slidesCommentRoute,
  slidesAgentCommentRoute,
  documentStateRoute,
  documentWriteRoute,
  verificationRunsRoute,
  commentRecoveryRoute,
  whiteboardSceneRoute,
  whiteboardPagesRoute,
  whiteboardCommentRoute,
  whiteboardAgentCommentRoute,
  whiteboardAgentSceneRoute,
  previewStateRoute,
  previewHumanRoute,
  previewAgentRoute,
  artifactApiRoute,
  libraryRoute,
  devPreviewShellRoute,
  shellRoute,
  viewerFileRoute,
];

export const UPGRADE_ROUTES: UpgradeRoute<ServerContext>[] = [clientSocketRoute];
