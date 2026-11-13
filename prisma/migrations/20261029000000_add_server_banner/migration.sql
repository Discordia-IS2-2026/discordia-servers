-- SCRUM-53: banner opcional del servidor. Como iconUrl, guarda solo la URL ya
-- obtenida del servicio de media. Nullable y sin default: no reescribe filas.
ALTER TABLE "Server"
ADD COLUMN "bannerUrl" TEXT;
