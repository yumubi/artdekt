import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'node',
    globalSetup: ['test/global-setup.ts'],
    setupFiles: [
      'test/setup-isolation.ts',
      'test/setup-tokens.ts',
      'test/setup-locale.ts',
      'test/setup-text-measurement.ts',
    ],
    hookTimeout: 120000,
    // Spawned CLIs and servers inherit these, so no test can sign in with the developer's real account.
    env: {
      XDG_CONFIG_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-test-config-')),
      ARTDEKT_RUNTIME_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-test-runtime-')),
      ARTDEKT_CLOUD_ORIGIN: 'http://127.0.0.1:9',
      ARTDEKT_ARTIFACTS_PORTS: '0',
      ARTDEKT_ARTIFACTS_BOARD_PORTS: '0',
      ARTDEKT_NO_UPDATE_CHECK: '1',
    },
  },
});
