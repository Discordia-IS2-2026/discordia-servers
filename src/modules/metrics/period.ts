import { BadRequestError } from '../../http/errors.js';

export const SERVER_ACTIVITY_PERIOD_DAYS = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
} as const;

export type ServerActivityPeriod = keyof typeof SERVER_ACTIVITY_PERIOD_DAYS;

export interface ServerActivityWindow {
  from: Date;
  to: Date;
}

export const parseServerActivityPeriod = (value: string | null): ServerActivityPeriod => {
  if (value !== null && Object.hasOwn(SERVER_ACTIVITY_PERIOD_DAYS, value)) {
    return value as ServerActivityPeriod;
  }
  throw new BadRequestError('period must be one of 7d, 30d or 90d');
};

/** Rolling UTC interval [from, to); capture `to` once per request. */
export const serverActivityWindow = (
  period: ServerActivityPeriod,
  to: Date = new Date(),
): ServerActivityWindow => ({
  from: new Date(to.getTime() - SERVER_ACTIVITY_PERIOD_DAYS[period] * 24 * 60 * 60 * 1000),
  to,
});
