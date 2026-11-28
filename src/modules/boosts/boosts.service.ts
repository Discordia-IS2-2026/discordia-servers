import type { Logger } from 'pino';
import { ForbiddenError, HttpError, NotFoundError } from '../../http/errors.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import { serverUpdatedEvent } from '../servers/servers.service.js';
import {
  BOOST_LEVEL_THRESHOLDS,
  benefitsForLevel,
  boostLevelFor,
  CUSTOM_BANNER_LEVEL,
  type BoostBenefits,
  type BoostLevel,
} from './boost-levels.js';
import type { BoostCharger } from './boost-charger.js';
import type { BoostsRepository, BoostsTransactionRepository } from './boosts.repository.js';

export const BOOST_INSUFFICIENT_POINTS = 'BOOST_INSUFFICIENT_POINTS';
export const BOOST_FORBIDDEN_DETAIL = 'only members of the server can boost it';
export const BOOST_NOT_OWNED_DETAIL = 'you can only withdraw your own boosts';

export interface BoostLevelDto {
  level: BoostLevel;
  requiredBoosts: number;
  benefits: BoostBenefits;
}

export interface ServerBoostsResponseDto {
  serverId: string;
  boostCount: number;
  level: BoostLevel;
  benefits: BoostBenefits;
  /** null en el nivel máximo. */
  nextLevel: (BoostLevelDto & { missingBoosts: number }) | null;
  levels: BoostLevelDto[];
  myBoosts: { id: string; pricePoints: number; boostedAt: string }[];
}

export interface BoostMutationResponseDto extends ServerBoostsResponseDto {
  boostId: string;
  /** El servidor subió (boost) o bajó (retiro) de nivel con esta acción. */
  levelChanged: boolean;
}

const LEVELS: BoostLevelDto[] = BOOST_LEVEL_THRESHOLDS.map((requiredBoosts, index) => {
  const level = (index + 1) as BoostLevel;
  return { level, requiredBoosts, benefits: benefitsForLevel(level) };
});

export class BoostsService {
  constructor(
    private readonly repository: BoostsRepository,
    private readonly charger: BoostCharger,
    private readonly logger?: Logger,
  ) {}

  /** Contador, nivel y beneficios. Lo ve cualquier miembro. */
  async get(serverId: string, userId: string): Promise<ServerBoostsResponseDto> {
    await this.repository.transaction((repository) =>
      this.authorizeMember(repository, serverId, userId),
    );
    await this.settlePending(serverId, userId);
    return this.repository.transaction((repository) => this.summary(repository, serverId, userId));
  }

  /**
   * CA1/CA2/CA3. El boost se registra PENDING (no cuenta), billing descuenta el
   * precio y recién entonces pasa a ACTIVE. Sin saldo se descarta e informa lo que
   * falta. Si billing no responde queda PENDING: el próximo GET/POST del mismo
   * miembro repite el cobro con el mismo id (billing no cobra dos veces).
   */
  async boost(serverId: string, userId: string): Promise<BoostMutationResponseDto> {
    const boostId = await this.repository.transaction(async (repository) => {
      await this.authorizeMember(repository, serverId, userId);
      return (await repository.createPending(serverId, userId)).id;
    });
    await this.settlePending(serverId, userId, boostId);
    const charge = await this.charger.charge(userId, boostId);
    if (charge.status === 'insufficient') {
      await this.repository.transaction((repository) => repository.discardPending(boostId));
      throw new HttpError(
        402,
        `you need ${charge.missingPoints} more points to boost this server`,
        'Payment Required',
        {},
        BOOST_INSUFFICIENT_POINTS,
        {
          pricePoints: charge.pricePoints,
          balance: charge.balance,
          missingPoints: charge.missingPoints,
        },
      );
    }
    const result = await this.repository.transaction(async (repository) => {
      const before = boostLevelFor(await repository.countActive(serverId));
      await repository.activate(boostId, charge.pricePoints);
      const summary = await this.summary(repository, serverId, userId);
      return { ...summary, boostId, levelChanged: summary.level !== before };
    });
    this.logger?.info(
      { serverId, userId, boostId, boostCount: result.boostCount, level: result.level },
      'server boosted',
    );
    return result;
  }

  /**
   * CA4. Retira un boost propio: baja el contador sin reembolso. Si el servidor
   * cae por debajo del nivel del banner, el banner personalizado se quita.
   */
  async withdraw(
    serverId: string,
    userId: string,
    boostId: string,
  ): Promise<BoostMutationResponseDto> {
    const result = await this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      const boost = await repository.findBoost(serverId, boostId);
      if (!boost || boost.status !== 'ACTIVE') throw new NotFoundError('boost not found');
      if (boost.userId !== userId) throw new ForbiddenError(BOOST_NOT_OWNED_DETAIL);
      assertServerNotSuspended(server);
      const before = boostLevelFor(await repository.countActive(serverId));
      await repository.withdraw(boostId);
      const after = boostLevelFor(await repository.countActive(serverId));
      if (before >= CUSTOM_BANNER_LEVEL && after < CUSTOM_BANNER_LEVEL && server.bannerUrl) {
        const updated = await repository.clearBanner(serverId);
        await outbox.append([serverUpdatedEvent(updated, ['bannerUrl'], userId)]);
      }
      const summary = await this.summary(repository, serverId, userId);
      return { ...summary, boostId, levelChanged: after !== before };
    });
    this.logger?.info(
      { serverId, userId, boostId, boostCount: result.boostCount, level: result.level },
      'server boost withdrawn',
    );
    return result;
  }

  /** Reintenta los cobros PENDING del miembro en este servidor (salvo `skip`). */
  private async settlePending(serverId: string, userId: string, skip?: string): Promise<void> {
    const pending = await this.repository.transaction((repository) =>
      repository.findPendingOf(userId, serverId),
    );
    for (const { id } of pending) {
      if (id === skip) continue;
      let charge;
      try {
        charge = await this.charger.charge(userId, id);
      } catch (error) {
        // Billing sigue sin responder: queda PENDING (no cuenta) para la próxima visita.
        this.logger?.warn(
          { serverId, userId, boostId: id, err: error },
          'boost charge still pending',
        );
        continue;
      }
      await this.repository.transaction(async (repository) => {
        if (charge.status === 'charged') await repository.activate(id, charge.pricePoints);
        else await repository.discardPending(id);
      });
    }
  }

  private async authorizeMember(
    repository: BoostsTransactionRepository,
    serverId: string,
    userId: string,
  ) {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (server.ownerId !== userId && !(await repository.isMember(serverId, userId)))
      throw new ForbiddenError(BOOST_FORBIDDEN_DETAIL);
    assertServerNotSuspended(server);
    return server;
  }

  private async summary(
    repository: BoostsTransactionRepository,
    serverId: string,
    userId: string,
  ): Promise<ServerBoostsResponseDto> {
    const boostCount = await repository.countActive(serverId);
    const level = boostLevelFor(boostCount);
    const next = LEVELS.find((candidate) => candidate.level > level);
    const mine = await repository.listActiveOf(serverId, userId);
    return {
      serverId,
      boostCount,
      level,
      benefits: benefitsForLevel(level),
      nextLevel: next ? { ...next, missingBoosts: next.requiredBoosts - boostCount } : null,
      levels: LEVELS,
      myBoosts: mine.map((boost) => ({
        id: boost.id,
        pricePoints: boost.pricePoints ?? 0,
        boostedAt: (boost.activatedAt ?? boost.createdAt).toISOString(),
      })),
    };
  }
}
