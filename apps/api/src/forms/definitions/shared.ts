import type { FieldDefinition } from '../types.js';

/**
 * Shared fields at the end of every form. Title, owner, contributors, content
 * language and tags are stored on the item and version themselves (they
 * appear in the header strip), so they are not listed here.
 */
export const SHARED_TAIL: FieldDefinition[] = [{ key: 'attachments', type: 'attachments' }];
