import { requireServerAdministration } from '../roles/server-administration.js';
import type { AuditLogRepository } from './audit-log.repository.js';
import { auditLogCursor, type ListAuditLogInput } from './dtos/list-audit-log.dto.js';

export class AuditLogService {
  constructor(private readonly repository: AuditLogRepository) {}

  async list(serverId: string, userId: string, input: ListAuditLogInput) {
    await this.authorize(serverId, userId);
    const rows = await this.repository.list(serverId, input);
    const data = rows.slice(0, input.limit);
    const last = data.at(-1);
    return {
      data,
      nextCursor:
        rows.length > input.limit && last ? auditLogCursor.encode(last.occurredAt, last.id) : null,
    };
  }

  async participants(serverId: string, userId: string) {
    await this.authorize(serverId, userId);
    return this.repository.participants(serverId);
  }

  private authorize(serverId: string, userId: string) {
    return requireServerAdministration(
      this.repository,
      serverId,
      userId,
      'only the server owner or an administrator can view the audit log',
    );
  }
}
