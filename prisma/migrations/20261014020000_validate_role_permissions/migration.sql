-- Keep aligned with VALID_PERMISSIONS in src/modules/roles/permissions.ts.
-- Preserve string-array storage while rejecting unknown permissions from direct DB writes.
ALTER TABLE "Role" ADD CONSTRAINT "Role_permissions_valid"
CHECK ("permissions" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE']::TEXT[]);
