import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpError } from './errors.js';

export interface ProblemDetails {
  type: 'about:blank';
  title: string;
  status: number;
  detail: string;
  instance: string;
  code?: string;
}

export const requestPathname = (req: IncomingMessage): string =>
  (req.url ?? '/').split('?')[0] || '/';

export const sendProblemDetails = (
  req: IncomingMessage,
  res: ServerResponse,
  error: HttpError,
): void => {
  for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
  const problem: ProblemDetails = {
    ...error.extensions,
    type: 'about:blank',
    title: error.title,
    status: error.status,
    detail: error.detail,
    instance: requestPathname(req),
    ...(error.code === undefined ? {} : { code: error.code }),
  };
  res.writeHead(error.status, { 'content-type': 'application/problem+json' });
  res.end(JSON.stringify(problem));
};
