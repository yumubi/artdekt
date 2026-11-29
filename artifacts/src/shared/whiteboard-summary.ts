/** Who drew an element, as the server records it; absent means unknown. */
export interface SummaryAuthor {
  author: 'human' | 'agent' | 'unknown';
  editedBy?: 'human' | 'agent' | 'unknown';
}

export interface SummaryItem {
  author: SummaryAuthor['author'];
  editedBy: SummaryAuthor['editedBy'] | null;
  id: string;
  text: string | null;
  type: string;
}

export interface SummaryArrow {
  author: SummaryAuthor['author'];
  editedBy: SummaryAuthor['editedBy'] | null;
  from: string | null;
  id: string;
  label: string | null;
  to: string | null;
}

export interface WhiteboardSummary {
  arrows: SummaryArrow[];
  frames: { id: string; items: SummaryItem[]; name: string | null }[];
  loose: SummaryItem[];
}

type Element = { [key: string]: unknown };

const FRAMES = new Set(['frame', 'magicframe']);
const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);

/** A page's elements in three groups: each frame and what it holds, what lies outside, arrows. */
export function summarizeWhiteboard(
  raw: readonly Element[],
  authors: { [id: string]: SummaryAuthor },
  onlyFrame?: string,
): WhiteboardSummary {
  const elements = raw.filter(
    (element) => typeof element?.id === 'string' && element.isDeleted !== true,
  ) as (Element & { id: string })[];
  const ids = new Set(elements.map(({ id }) => id));
  // Text bound to a shape or an arrow is that element's label, not an element of its own.
  const labels = new Map<string, string>();
  for (const element of elements)
    if (
      element.type === 'text' &&
      typeof element.containerId === 'string' &&
      ids.has(element.containerId)
    )
      labels.set(element.containerId, String(element.text ?? ''));
  const who = (id: string) => ({
    author: authors[id]?.author ?? ('unknown' as const),
    editedBy: authors[id]?.editedBy ?? null,
  });
  const item = (element: Element & { id: string }): SummaryItem => ({
    id: element.id,
    type: typeof element.type === 'string' ? element.type : 'unknown',
    text: labels.get(element.id) ?? (element.type === 'text' ? str(element.text) : null),
    ...who(element.id),
  });
  const bound = (value: unknown) =>
    value && typeof value === 'object' && typeof (value as Element).elementId === 'string'
      ? String((value as Element).elementId)
      : null;
  const frames = elements
    .filter((element) => FRAMES.has(String(element.type)))
    .map((frame) => ({ id: frame.id, name: str(frame.name), items: [] as SummaryItem[] }));
  const frameIds = new Set(frames.map(({ id }) => id));
  const loose: SummaryItem[] = [];
  const arrows: SummaryArrow[] = [];
  for (const element of elements) {
    if (FRAMES.has(String(element.type))) continue;
    if (
      element.type === 'text' &&
      typeof element.containerId === 'string' &&
      ids.has(element.containerId)
    )
      continue;
    if (element.type === 'arrow') {
      arrows.push({
        id: element.id,
        from: bound(element.startBinding),
        to: bound(element.endBinding),
        label: labels.get(element.id) ?? null,
        ...who(element.id),
      });
      continue;
    }
    const frame =
      typeof element.frameId === 'string' && frameIds.has(element.frameId) ? element.frameId : null;
    if (frame) frames.find(({ id }) => id === frame)!.items.push(item(element));
    else loose.push(item(element));
  }
  if (onlyFrame === undefined) return { frames, loose, arrows };
  const kept = frames.filter(({ id }) => id === onlyFrame);
  const inside = new Set(kept.flatMap(({ id, items }) => [id, ...items.map((entry) => entry.id)]));
  return {
    frames: kept,
    loose: [],
    arrows: arrows.filter(({ from, to }) => (from && inside.has(from)) || (to && inside.has(to))),
  };
}

/** The scene version Excalidraw reports: the sum of its elements' versions. */
export const sceneVersion = (elements: readonly Element[]) =>
  elements.reduce(
    (total, element) => total + (Number.isFinite(element?.version) ? Number(element.version) : 0),
    0,
  );

const byline = ({ author, editedBy }: { author: string; editedBy: string | null | undefined }) =>
  editedBy ? `${author}, edited by ${editedBy}` : author;

const itemLine = (entry: SummaryItem) =>
  `  ${entry.id} ${entry.type}${entry.text ? ` ${JSON.stringify(entry.text)}` : ''} · ${byline(entry)}`;

export function sceneLines(summary: WhiteboardSummary): string[] {
  return [
    ...summary.frames.flatMap((frame) => [
      `frame ${frame.id}${frame.name ? ` ${JSON.stringify(frame.name)}` : ''} (${frame.items.length})`,
      ...frame.items.map(itemLine),
    ]),
    ...(summary.loose.length
      ? [`not in a frame (${summary.loose.length})`, ...summary.loose.map(itemLine)]
      : []),
    ...(summary.arrows.length
      ? [
          `arrows (${summary.arrows.length})`,
          ...summary.arrows.map(
            (arrow) =>
              `  ${arrow.from ?? '?'} → ${arrow.to ?? '?'}${arrow.label ? ` ${JSON.stringify(arrow.label)}` : ''} · ${byline(arrow)}`,
          ),
        ]
      : []),
  ];
}
