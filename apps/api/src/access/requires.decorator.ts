import { SetMetadata } from '@nestjs/common';
import type { Action } from './permissions.js';

export const REQUIRES = 'requires';
export const NO_PERMISSION_NEEDED = 'noPermissionNeeded';

export type Requirement =
  /** A project action; the project ID is read from the route parameter. */
  | { on: 'project'; action: Action; param?: string }
  /** Company administration: tenant admins only. */
  | { on: 'tenant'; action: 'administer' }
  /** See the company's people: tenant admins and project admins. */
  | { on: 'tenant'; action: 'view_people' }
  /** Platform staff only. */
  | { on: 'platform'; action: 'support' }
  /** The caller's own account (preferences): any signed-in person, never support. */
  | { on: 'self'; action: 'edit' };

/** Declares what an endpoint needs. PermissionGuard checks it on every call. */
export const Requires = (requirement: Requirement) => SetMetadata(REQUIRES, requirement);

/**
 * For the few endpoints that only return the caller's own data. The reason is
 * kept so a reviewer can judge it; the route coverage test lists them.
 */
export const NoPermissionNeeded = (reason: string) => SetMetadata(NO_PERMISSION_NEEDED, reason);
