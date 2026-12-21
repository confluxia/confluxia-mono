# Built from the repository root, which holds the Yarn workspace and its lockfile.
FROM node:24-bookworm-slim AS build
WORKDIR /repo
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/ .yarn/
COPY apps/frontend/package.json apps/frontend/
COPY contracts/package.json contracts/
RUN node .yarn/releases/yarn-4.19.0.cjs workspaces focus confluxia-frontend
COPY apps/frontend/ apps/frontend/
ARG VITE_BITTENSOR_CHAIN_ID=945
ARG VITE_BITTENSOR_NETUID=727
ENV VITE_BITTENSOR_TESTNET_RPC_URL=/rpc \
    VITE_BITTENSOR_CHAIN_ID=$VITE_BITTENSOR_CHAIN_ID \
    VITE_BITTENSOR_NETUID=$VITE_BITTENSOR_NETUID
RUN node .yarn/releases/yarn-4.19.0.cjs workspace confluxia-frontend build

FROM nginx:stable-alpine
COPY --from=build /repo/apps/frontend/dist/ /usr/share/nginx/html/
