import type { Category } from '../../../generated/prisma/client.js';

export interface CategoryResponseDto {
  id: string;
  serverId: string;
  name: string;
  position: number;
  createdAt: string;
}

export const toCategoryResponse = (category: Category): CategoryResponseDto => ({
  id: category.id,
  serverId: category.serverId,
  name: category.name,
  position: category.position,
  createdAt: category.createdAt.toISOString(),
});
