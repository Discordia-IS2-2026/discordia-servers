import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { CategoriesRepository } from './categories.repository.js';
import { toCategoryResponse, type CategoryResponseDto } from './dtos/category-response.dto.js';
import type { CreateCategoryInput } from './dtos/create-category.dto.js';
import type { UpdateCategoryInput } from './dtos/update-category.dto.js';
import { serverOrderUpdatedEvent } from '../outbox/server-order-events.js';

export class CategoriesService {
  constructor(private readonly repository: CategoriesRepository) {}

  update(
    serverId: string,
    categoryId: string,
    userId: string,
    input: UpdateCategoryInput,
  ): Promise<CategoryResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can reorder categories');
      assertServerNotSuspended(server);
      const category = await repository.findCategory(categoryId);
      if (!category || category.serverId !== serverId)
        throw new NotFoundError('category not found');
      const endPosition = (await repository.maxPosition(serverId)) ?? 0;
      if (input.position > endPosition)
        throw new BadRequestError(`position must be between 0 and ${endPosition}`);
      if (input.position !== category.position)
        await repository.shiftRange(serverId, category.position, input.position);
      const updated = await repository.updatePosition(categoryId, input.position);
      if (input.position !== category.position)
        await outbox.append([serverOrderUpdatedEvent(serverId)]);
      return toCategoryResponse(updated);
    });
  }

  create(
    serverId: string,
    userId: string,
    input: CreateCategoryInput,
  ): Promise<CategoryResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can create categories');
      assertServerNotSuspended(server);
      if (await repository.findByName(serverId, input.name)) {
        throw new ConflictError('a category with this name already exists in this server');
      }
      const position = ((await repository.maxPosition(serverId)) ?? -1) + 1;
      if (position > 2147483647) throw new ConflictError('category positions are exhausted');
      return toCategoryResponse(await repository.create(serverId, input.name, position));
    });
  }

  list(serverId: string, userId: string): Promise<CategoryResponseDto[]> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId && !(await repository.findMembership(serverId, userId))) {
        throw new ForbiddenError('only server members can view categories');
      }
      assertServerNotSuspended(server);
      return (await repository.list(serverId)).map(toCategoryResponse);
    });
  }
}
