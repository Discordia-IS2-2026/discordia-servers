import type { IncomingMessage, ServerResponse } from 'node:http';
import { MethodNotAllowedError } from '../../http/errors.js';
import { requireStaff } from '../../http/identity.js';
import { sendJson } from '../../http/json.js';
import { parseListStaffServers } from './dtos/list-staff-servers.dto.js';
import type { StaffService } from './staff.service.js';

export class StaffController {
  constructor(private readonly service: StaffService) {}

  async listServers(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    // El rol se valida antes que la query para no revelar nada a quien no es staff.
    requireStaff(req.headers);

    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const input = parseListStaffServers(query);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.listServers(input));
  }
}
