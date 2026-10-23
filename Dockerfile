FROM node:24-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY prisma ./prisma
COPY prisma7.config.ts ./prisma.config.ts

RUN npx prisma generate

RUN npm run build

FROM node:24-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Para desplegar en la nube (Render): la imagen también puede aplicar migraciones.
# `prisma` es devDependency, así que se instala el CLI aparte (misma versión que package.json).
RUN npm install --no-save prisma@7.10.0 && npm cache clean --force
COPY prisma ./prisma
COPY prisma7.config.ts ./prisma.config.ts

COPY --from=build /app/dist ./dist

USER node

EXPOSE 4020

CMD ["node", "dist/index.js"]
