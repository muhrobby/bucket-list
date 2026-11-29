FROM node:latest

ENV NODE_ENV=production
WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node backend/src ./src

USER node
EXPOSE 3305
CMD ["node", "src/server.js"]
