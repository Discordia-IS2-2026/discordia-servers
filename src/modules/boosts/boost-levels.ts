import type { Prisma } from '../../generated/prisma/client.js';
import { MAX_EMOJIS_PER_SERVER } from '../emojis/custom-emojis.js';

/** Boosts acumulados que exige cada nivel (CA3). */
export const BOOST_LEVEL_THRESHOLDS = Object.freeze([5, 15, 30] as const);
export type BoostLevel = 0 | 1 | 2 | 3;

/** Emojis personalizados que admite el servidor según su nivel. */
export const EMOJI_CAPACITY_BY_LEVEL: Readonly<Record<BoostLevel, number>> = Object.freeze({
  0: MAX_EMOJIS_PER_SERVER,
  1: 100,
  2: 150,
  3: 250,
});

/** Nivel desde el que se habilita el banner personalizado (según la consigna). */
export const CUSTOM_BANNER_LEVEL: BoostLevel = 2;

export interface BoostBenefits {
  emojiCapacity: number;
  customBanner: boolean;
}

export const boostLevelFor = (boostCount: number): BoostLevel => {
  let level = 0;
  for (const threshold of BOOST_LEVEL_THRESHOLDS) if (boostCount >= threshold) level++;
  return level as BoostLevel;
};

export const benefitsForLevel = (level: BoostLevel): BoostBenefits => ({
  emojiCapacity: EMOJI_CAPACITY_BY_LEVEL[level],
  customBanner: level >= CUSTOM_BANNER_LEVEL,
});

export const benefitsForBoosts = (boostCount: number): BoostBenefits =>
  benefitsForLevel(boostLevelFor(boostCount));

/** Contador del servidor: solo cuentan los boosts confirmados y no retirados. */
export const countActiveBoosts = (
  tx: Pick<Prisma.TransactionClient, 'serverBoost'>,
  serverId: string,
): Promise<number> => tx.serverBoost.count({ where: { serverId, status: 'ACTIVE' } });
