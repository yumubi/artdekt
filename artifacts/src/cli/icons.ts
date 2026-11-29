import type { CommandSpec } from './command';
import index from './icon-index.json';
import { CliError, invocation } from './paths';

type Entry = [name: string, aliases: string[], tags: string[]];

export interface IconMatch {
  aliases: string[];
  name: string;
  tags: string[];
}

const ICONS = (index as unknown as { icons: Entry[] }).icons;
const LINE_TAGS = 8;

/**
 * Lucide icons for what the icon should show. Icons fitting every word come first; within that,
 * a word in the name counts more than one only in the tags, and Lucide's own order breaks ties.
 */
export function searchIcons(words: string[], limit: number): IconMatch[] {
  const terms = words.map((word) => word.toLowerCase()).filter(Boolean);
  const scored: { entry: Entry; hits: number; score: number; order: number }[] = [];
  ICONS.forEach((entry, order) => {
    const [name, aliases, tags] = entry;
    const parts = [name, ...aliases].flatMap((value) => value.split('-'));
    let hits = 0;
    let score = 0;
    for (const term of terms) {
      const inName = [name, ...aliases].includes(term) ? 4 : parts.includes(term) ? 2 : 0;
      const inTags = tags.some((tag) => tag === term || tag.split(' ').includes(term)) ? 1 : 0;
      if (inName || inTags) hits++;
      score += inName + inTags;
    }
    if (hits) scored.push({ entry, hits, score, order });
  });
  scored.sort((a, b) => b.hits - a.hits || b.score - a.score || a.order - b.order);
  return scored
    .slice(0, limit)
    .map(({ entry: [name, aliases, tags] }) => ({ name, aliases, tags }));
}

export const iconsCommand: CommandSpec = {
  name: 'icons',
  summary: 'Find Lucide icon names for <artdekt-icon> by what the icon should show',
  usage: ['<words> [--limit <1-50>]'],
  details:
    'Searches the Lucide icons artdekt-icon draws by their names, earlier names and Lucide tags, in English: `artdekt icons delete trash`. Icons fitting every word come first. Runs offline, without a server.',
  options: {
    limit: { type: 'string', value: '<1-50>', help: 'Maximum icons to list (default 10)' },
  },
  positionals: 20,
  run({ positionals, values }, emit) {
    const words = positionals.flatMap((word) => word.split(/\s+/)).filter(Boolean);
    if (!words.length)
      throw new CliError(
        `Name what the icon should show, in English: ${invocation()} icons <words> (e.g. artdekt icons delete trash)`,
        { code: 'E_ARGUMENT_INVALID' },
      );
    const raw = values.limit === undefined ? '10' : String(values.limit);
    const limit = Number(raw);
    if (!/^\d+$/.test(raw) || limit < 1 || limit > 50)
      throw new CliError('--limit must be a whole number from 1 to 50', {
        code: 'E_ARGUMENT_INVALID',
      });
    emit({ type: 'icons', query: words.join(' '), icons: searchIcons(words, limit) });
    return 0;
  },
  view: (value) =>
    value.type === 'icons' ? { items: value.icons as Record<string, unknown>[] } : null,
  text(value) {
    if (value.type !== 'icons') return null;
    const icons = value.icons as IconMatch[];
    if (!icons.length)
      return `Icons: NONE · ${value.query} · no Lucide icon fits; try other English words`;
    return [
      `Icons: ${value.query} · ${icons.length} Lucide icon${icons.length === 1 ? '' : 's'} · use the first column as <artdekt-icon name>`,
      ...icons.map(
        ({ name, aliases, tags }) =>
          `  ${name}${tags.length ? ` · ${tags.slice(0, LINE_TAGS).join(', ')}` : ''}${aliases.length ? ` · also ${aliases.join(', ')}` : ''}`,
      ),
    ].join('\n');
  },
};
