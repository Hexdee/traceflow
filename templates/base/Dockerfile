FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY packages ./packages
COPY scripts ./scripts
COPY migrations ./migrations
COPY tsconfig.json ./
COPY traceflow.config.json ./
COPY abis ./abis

RUN npm install

CMD ["npm", "--workspace", "packages/indexer", "run", "start"]
