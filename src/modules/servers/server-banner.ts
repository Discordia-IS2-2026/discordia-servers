import { benefitsForBoosts } from '../boosts/boost-levels.js';

/**
 * Single gate for custom server banners: the story ties them to boost level 2
 * (15 active boosts). Losing the level removes the banner (see BoostsService.withdraw).
 */
export const canUseServerBanner = (activeBoosts: number): boolean =>
  benefitsForBoosts(activeBoosts).customBanner;

export const CUSTOM_BANNER_LOCKED = 'CUSTOM_BANNER_LOCKED';
