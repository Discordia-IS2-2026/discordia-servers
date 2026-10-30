-- Reversión manual de migration.sql (Prisma no aplica migraciones down).
-- Solo pierde los banners cargados; el resto de la fila queda intacto.
ALTER TABLE "Server"
DROP COLUMN "bannerUrl";
