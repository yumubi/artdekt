export type Sources = Map<string, Set<string>>;
export type FeedbackEvent = {
  type: 'artdekt-comments' | 'artdekt-choices' | 'artdekt-asks';
  artifact: string;
  /** artdekt-asks: how many answers the page submitted. */
  count?: number;
  round?: string;
  withdrawn?: boolean;
};

export function createProjectPoll(
  name: string,
  session: string,
): (sources: Sources, changed: Sources) => { project: string; event: FeedbackEvent }[];

export function unreadCount(
  project: string,
  artifact: string,
  name: string,
  session: string,
): number | null;
