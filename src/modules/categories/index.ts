export type { Category } from '../../generated/prisma/client.js';

import type { PrismaClient } from '../../generated/prisma/client.js';
import { CategoriesController } from './categories.controller.js';
import { CategoriesRepository } from './categories.repository.js';
import { CategoriesService } from './categories.service.js';

export const createCategoriesController = (db: PrismaClient): CategoriesController =>
  new CategoriesController(new CategoriesService(new CategoriesRepository(db)));
