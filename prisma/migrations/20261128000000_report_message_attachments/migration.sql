-- Copia de los adjuntos (imágenes, videos, archivos y GIFs) del mensaje reportado,
-- para que el moderador vea lo que se reportó aunque el mensaje no tenga texto.
-- Los reportes anteriores quedan en NULL (la API los devuelve como []).
ALTER TABLE "ServerReport" ADD COLUMN "messageAttachments" JSONB;
