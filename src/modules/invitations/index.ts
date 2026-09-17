export type { Invitation } from '../../generated/prisma/client.js';

import type { PrismaClient } from '../../generated/prisma/client.js';
import { AllowAllInvitePermissionChecker } from './allow-all-invite-permission-checker.js';
import { CryptoInvitationCodeGenerator } from './invitation-code-generator.js';
import type { InvitationCodeGenerator } from './invitation-code-generator.js';
import type { InvitePermissionChecker } from './invite-permission-checker.js';
import { InvitationsController } from './invitations.controller.js';
import { InvitationsRepository } from './invitations.repository.js';
import { InvitationsService } from './invitations.service.js';

export interface InvitationsDependencies {
  permissionChecker?: InvitePermissionChecker;
  codeGenerator?: InvitationCodeGenerator;
  now?: () => Date;
}

export const createInvitationsController = (
  db: PrismaClient,
  dependencies: InvitationsDependencies = {},
): InvitationsController =>
  new InvitationsController(
    new InvitationsService(
      new InvitationsRepository(db),
      dependencies.permissionChecker ?? new AllowAllInvitePermissionChecker(),
      dependencies.codeGenerator ?? new CryptoInvitationCodeGenerator(),
      dependencies.now,
    ),
  );

export type { InvitePermissionChecker } from './invite-permission-checker.js';
export { isInvitationActive } from './invitation-validity.js';
