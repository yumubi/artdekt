import { approvalCommand } from './approval';
import { changesCommand } from './changes';
import { checkCommand } from './check';
import type { CommandSpec } from './command';
import { commentCommand } from './comment';
import { designSpecCommand } from './design-spec';
import { doctorCommand } from './doctor';
import { feedbackHostCommand } from './feedback-host';
import { getCommand } from './get';
import { iconsCommand } from './icons';
import { modulesCommand } from './modules';
import { previewCommand } from './preview';
import { questionAnswerCommand } from './question-answer';
import { remoteCommands } from './remote-commands';
import { reviewCommand } from './review';
import { sceneCommand } from './scene';
import { serviceCommand } from './service';
import { skillsCommand } from './skills';
import { startCommand } from './start';
import { stopCommand } from './stop';
import { verifyReportCommand } from './verify-report';
import { versionCommand } from './version';
import { writeDocumentCommand } from './write-document';

export const COMMANDS: CommandSpec[] = [
  versionCommand,
  skillsCommand,
  startCommand,
  stopCommand,
  writeDocumentCommand,
  getCommand,
  serviceCommand,
  checkCommand,
  designSpecCommand,
  verifyReportCommand,
  commentCommand,
  iconsCommand,
  modulesCommand,
  sceneCommand,
  previewCommand,
  doctorCommand,
  feedbackHostCommand,
  approvalCommand,
  questionAnswerCommand,
  changesCommand,
  reviewCommand,
  ...remoteCommands,
];
