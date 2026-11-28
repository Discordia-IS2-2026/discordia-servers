import type { PrismaClient } from '../../generated/prisma/client.js';
import { config } from '../../config/index.js';
import { loggerFor } from '../../logging/logger.js';
import { HttpBoostCharger, type BoostCharger } from './boost-charger.js';
import { BoostsController } from './boosts.controller.js';
import { BoostsRepository } from './boosts.repository.js';
import { BoostsService } from './boosts.service.js';

export interface BoostsDependencies {
  charger?: BoostCharger;
}

export const createBoostsController = (
  db: PrismaClient,
  dependencies: BoostsDependencies = {},
): BoostsController =>
  new BoostsController(
    new BoostsService(
      new BoostsRepository(db),
      dependencies.charger ?? new HttpBoostCharger(config.billingServiceUrl),
      loggerFor('boosts'),
    ),
  );

export {
  BOOST_LEVEL_THRESHOLDS,
  CUSTOM_BANNER_LEVEL,
  EMOJI_CAPACITY_BY_LEVEL,
  benefitsForBoosts,
  benefitsForLevel,
  boostLevelFor,
  countActiveBoosts,
} from './boost-levels.js';
export type { BoostBenefits, BoostLevel } from './boost-levels.js';
export {
  BOOST_CHARGE_UNAVAILABLE,
  HttpBoostCharger,
  type BoostCharge,
  type BoostCharger,
} from './boost-charger.js';
export { BOOST_INSUFFICIENT_POINTS } from './boosts.service.js';
export type { ServerBoostsResponseDto, BoostMutationResponseDto } from './boosts.service.js';
