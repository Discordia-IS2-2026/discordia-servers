ALTER TABLE "Channel" ADD COLUMN "permissionsVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Channel" ADD CONSTRAINT "Channel_permissionsVersion_nonnegative"
CHECK ("permissionsVersion" >= 0);
