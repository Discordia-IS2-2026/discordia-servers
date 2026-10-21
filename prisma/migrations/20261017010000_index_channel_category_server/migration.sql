-- Deleting a server filters Channel and Category by "serverId" (deleteMany and
-- the ON DELETE RESTRICT check). Without an index both are sequential scans, and
-- under SERIALIZABLE a sequential scan takes a predicate lock on the whole
-- table: any concurrent transaction that writes channels of another server
-- conflicts with the deletion and can exhaust its retries.

-- CreateIndex
CREATE INDEX "Channel_serverId_idx" ON "Channel"("serverId");

-- CreateIndex
CREATE INDEX "Category_serverId_idx" ON "Category"("serverId");
