-- Filtro automático de palabras prohibidas: lista por servidor que edita el
-- owner/ADMINISTRATOR. Default vacío: los servidores existentes no filtran nada.
-- El formato de cada palabra lo valida la aplicación; acá solo se acota el tamaño.
ALTER TABLE "Server"
ADD COLUMN "blockedWords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Server" ADD CONSTRAINT "Server_blockedWords_max"
CHECK (cardinality("blockedWords") <= 100);
