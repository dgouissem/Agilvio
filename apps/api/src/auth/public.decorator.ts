import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';
/** Marks an endpoint that needs no sign-in (health check only). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
