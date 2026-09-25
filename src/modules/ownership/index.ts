import type { PrismaClient } from '../../generated/prisma/client.js';
import { OwnershipController } from './ownership.controller.js';
import { OwnershipRepository } from './ownership.repository.js';
import { OwnershipService } from './ownership.service.js';

export const createOwnershipController = (db: PrismaClient): OwnershipController =>
  new OwnershipController(new OwnershipService(new OwnershipRepository(db)));

export type { OwnershipTransferResponseDto } from './dtos/ownership-transfer-response.dto.js';
