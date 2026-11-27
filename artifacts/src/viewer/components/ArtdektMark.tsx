import { useId } from 'react';

import { ARTDEKT_MARK_VIEWBOX,artdektMarkBody } from '../../shared/brand';

export function ArtdektMark({ size = 16, color }: { size?: number; color?: string }) {
  const id = useId();
  return (
    <svg
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: artdektMarkBody(id) }}
      fill="currentColor"
      height={size}
      style={{ flex: 'none', display: 'block', color }}
      viewBox={ARTDEKT_MARK_VIEWBOX}
      width={size}
    />
  );
}
