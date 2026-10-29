import type { Server } from '../../generated/prisma/client.js';

/**
 * Single gate for custom server banners. The story ties the custom banner to
 * boost level 2 (monetization); until boosts exist every server may use it.
 * The boost-level rule plugs in here, and only here.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the boost rule will read it.
export const canUseServerBanner = (server: Pick<Server, 'id'>): boolean => true;
