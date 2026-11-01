import { BadRequestError } from '../../../http/errors.js';

export interface ResolveReportDto {
  /** RESOLVED: se tomó una medida. DISMISSED: el reporte no corresponde. */
  status: 'RESOLVED' | 'DISMISSED';
}

export const parseResolveReport = (body: unknown): ResolveReportDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'status')) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (data.status !== 'RESOLVED' && data.status !== 'DISMISSED') {
    throw new BadRequestError('status must be RESOLVED or DISMISSED');
  }
  return { status: data.status };
};
