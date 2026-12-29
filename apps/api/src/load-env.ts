import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reads apps/api/.env, for development. Import this file first, before
 * anything that reads process.env. Values that are already set win over the
 * file. Production never reads it: its settings come from the environment.
 */
const file = fileURLToPath(new URL('../.env', import.meta.url));
if (process.env.NODE_ENV !== 'production' && existsSync(file)) process.loadEnvFile(file);
