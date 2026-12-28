FROM node:22-alpine
WORKDIR /app
COPY api/package.json .
RUN npm install --omit=dev
COPY api/src api/src
COPY api/public api/public
COPY db db
USER node
CMD ["node","api/src/server.js"]
