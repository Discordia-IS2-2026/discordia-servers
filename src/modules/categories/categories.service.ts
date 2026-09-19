import { ConflictError, ForbiddenError, NotFoundError } from '../../http/errors.js';
import type { CategoriesRepository } from './categories.repository.js';
import { toCategoryResponse, type CategoryResponseDto } from './dtos/category-response.dto.js';
import type { CreateCategoryInput } from './dtos/create-category.dto.js';

export class CategoriesService {
  constructor(private readonly repository: CategoriesRepository) {}

  create(
    serverId: string,
    userId: string,
    input: CreateCategoryInput,
  ): Promise<CategoryResponseDto> {
    return this.repository.transaction(async (repository) => {
      await repository.lockServer(serverId);
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can create categories');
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
      return (await repository.list(serverId)).map(toCategoryResponse);
    });
  }
}
