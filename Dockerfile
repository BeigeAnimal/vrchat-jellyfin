FROM node:22-alpine3.19

LABEL org.opencontainers.image.title="vrchat-jellyfin"
LABEL org.opencontainers.image.source="https://github.com/BeigeAnimal/vrchat-jellyfin"
LABEL org.opencontainers.image.description="A Jellyfin client designed for VRChat (fork of orcachillin/vrchat-jellyfin)."
LABEL org.opencontainers.image.licenses="MIT"
LABEL org.opencontainers.image.authors="Garrett Keneau <gart@gart.sh>, orcachillin/vrchat-jellyfin contributors, BeigeAnimal, Google Gemini (AI contributor)"
LABEL version="1.0"

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

EXPOSE 4000

CMD ["node", "dist/index.js"]

# docker build -t vrchat-jellyfin:local .
