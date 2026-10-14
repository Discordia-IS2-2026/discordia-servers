import {
  encodeStaffServerCursor,
  toStaffServerResponse,
  type ListStaffServersInput,
  type ListStaffServersResponseDto,
} from './dtos/list-staff-servers.dto.js';
import type { StaffRepository } from './staff.repository.js';

export class StaffService {
  constructor(private readonly repository: StaffRepository) {}

  async listServers(input: ListStaffServersInput): Promise<ListStaffServersResponseDto> {
    const rows = await this.repository.listServers(input);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);

    return {
      data: page.map(toStaffServerResponse),
      nextCursor: hasMore && last ? encodeStaffServerCursor(last) : null,
    };
  }
}
