/**
 * US-110: "every API endpoint calls the permission check". Each route must
 * declare what it needs (@Requires), be public (@Public, health only), or
 * say why it needs no check (@NoPermissionNeeded, own data only).
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { PermissionGuard } from '../src/access/permission.guard.js';
import { NO_PERMISSION_NEEDED, REQUIRES } from '../src/access/requires.decorator.js';
import { AppModule } from '../src/app.module.js';
import { IS_PUBLIC } from '../src/auth/public.decorator.js';

type Ctor = new (...args: never[]) => unknown;

function controllersOf(module: Ctor, seen = new Set<Ctor>()): Ctor[] {
  if (seen.has(module)) return [];
  seen.add(module);
  const own: Ctor[] = Reflect.getMetadata('controllers', module) ?? [];
  const imports: Ctor[] = Reflect.getMetadata('imports', module) ?? [];
  return [...own, ...imports.flatMap((m) => controllersOf(m, seen))];
}

const routes = controllersOf(AppModule).flatMap((controller) => {
  const proto = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && Reflect.hasMetadata(PATH_METADATA, proto[name] as object))
    .map((name) => {
      const handler = proto[name] as object;
      const guards: unknown[] = [
        ...(Reflect.getMetadata(GUARDS_METADATA, controller) ?? []),
        ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []),
      ];
      return {
        name: `${controller.name}.${name}`,
        method: Reflect.getMetadata(METHOD_METADATA, handler),
        isPublic: Reflect.getMetadata(IS_PUBLIC, handler) === true,
        requires: Reflect.getMetadata(REQUIRES, handler),
        noPermissionReason: Reflect.getMetadata(NO_PERMISSION_NEEDED, handler) as string | undefined,
        hasPermissionGuard: guards.includes(PermissionGuard),
      };
    });
});

describe('every endpoint goes through the permission check', () => {
  it('finds the routes', () => {
    expect(routes.length).toBeGreaterThan(8);
  });

  it.each(routes.map((r) => [r.name, r]))('%s declares its permission', (_, route) => {
    const declared = [route.isPublic, Boolean(route.requires), Boolean(route.noPermissionReason)].filter(Boolean);
    expect(declared).toHaveLength(1);
    if (route.requires) expect(route.hasPermissionGuard).toBe(true);
  });

  it('only reading endpoints skip the check', () => {
    const skipping = routes.filter((r) => r.noPermissionReason || r.isPublic);
    // RequestMethod.GET is 0
    expect(skipping.filter((r) => r.method !== 0).map((r) => r.name)).toEqual([]);
  });
});
