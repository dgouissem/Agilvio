/**
 * Marks a person as platform staff (admin level "Platform operator"), or
 * removes the mark. Only the database owner can do this; the API can't.
 *
 *   npm run operator:set -w apps/api -- --email ops@platform.example [--remove]
 */
import { parseArgs } from 'node:util';
import { ownerClient } from './owner-client.js';

const { values } = parseArgs({ options: { email: { type: 'string' }, remove: { type: 'boolean', default: false } } });
const db = ownerClient();
try {
  const email = (values.email ?? '').toLowerCase();
  const updated = await db.user.updateMany({ where: { email }, data: { platformOperator: !values.remove } });
  if (updated.count === 0) {
    console.error(`No user with email ${email}. They must sign in once first.`);
    process.exitCode = 1;
  } else {
    console.log(`${email} is ${values.remove ? 'no longer' : 'now'} a platform operator`);
  }
} finally {
  await db.$disconnect();
}
