import { HttpError } from '../../http/errors.js';

export type BoostCharge =
  | { status: 'charged'; pricePoints: number }
  | { status: 'insufficient'; pricePoints: number; balance: number; missingPoints: number };

/** Cobro del boost en discordia-billing (dueño de los saldos). */
export interface BoostCharger {
  /**
   * Idempotente por boostId: repetirlo después de un error incierto devuelve el
   * mismo cobro sin descontar de nuevo.
   */
  charge(userId: string, boostId: string): Promise<BoostCharge>;
}

export const BOOST_CHARGE_UNAVAILABLE = 'BOOST_CHARGE_UNAVAILABLE';
export const billingUnavailable = () =>
  new HttpError(
    503,
    'points could not be charged right now; try again',
    undefined,
    {},
    BOOST_CHARGE_UNAVAILABLE,
  );

const points = (value: unknown): number | null => {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) return null;
  return Number(value);
};

/** POST /internal/boosts/charges en discordia-billing. */
export class HttpBoostCharger implements BoostCharger {
  constructor(
    private readonly baseUrl: string,
    private readonly internalToken: string | undefined = process.env.INTERNAL_SERVICE_TOKEN,
    private readonly request: typeof fetch = fetch,
    private readonly timeoutMs = 5000,
  ) {}

  async charge(userId: string, boostId: string): Promise<BoostCharge> {
    let response: Response;
    try {
      response = await this.request(`${this.baseUrl}/internal/boosts/charges`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.internalToken ? { 'x-internal-token': this.internalToken } : {}),
        },
        body: JSON.stringify({ userId, boostId }),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw billingUnavailable();
    }
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.status === 409 && body?.code === 'BOOST_INSUFFICIENT_POINTS') {
      const pricePoints = points(body.pricePoints);
      const balance = points(body.balance);
      const missingPoints = points(body.missingPoints);
      if (pricePoints === null || balance === null || missingPoints === null)
        throw billingUnavailable();
      return { status: 'insufficient', pricePoints, balance, missingPoints };
    }
    if (response.status !== 200 && response.status !== 201) throw billingUnavailable();
    const data = body?.data as Record<string, unknown> | undefined;
    const pricePoints = points(data?.pricePoints);
    if (data?.boostId !== boostId || pricePoints === null) throw billingUnavailable();
    return { status: 'charged', pricePoints };
  }
}
