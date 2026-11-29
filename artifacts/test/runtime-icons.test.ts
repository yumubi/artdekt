// @vitest-environment happy-dom
import { expect, test } from 'vitest';

import { registerIcons } from '../src/runtime/icons';

test('an old icon name draws the icon it now names', () => {
  registerIcons({ trash: '<svg data-icon="trash"></svg>' }, { 'trash-2': 'trash' });
  document.body.innerHTML =
    '<artdekt-icon name="trash"></artdekt-icon><artdekt-icon name="trash-2"></artdekt-icon>';
  const drawn = [...document.querySelectorAll('artdekt-icon')].map((el) =>
    el.shadowRoot?.querySelector('svg')?.getAttribute('data-icon'),
  );
  expect(drawn).toEqual(['trash', 'trash']);
});
