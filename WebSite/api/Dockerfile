FROM node:22-alpine
WORKDIR /app
COPY package.json .
RUN npm install --omit=dev
COPY src src
COPY public public
USER node
CMD ["npm","start"]
