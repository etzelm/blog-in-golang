# Self-contained Playwright e2e image for the blog and the realtor demo.
# Build context: the repo root.
#   docker build --build-arg PW_VERSION=1.66.1 -t blog-e2e:local -f web/e2e/Dockerfile .
#   docker run --rm --network none --ipc=host blog-e2e:local
# Nothing in here needs the network at run time: data comes from fixtures, and
# the external hosts (images, Google sign-in) are stubbed by the tests.
ARG PW_VERSION=1.66.1

# Stage 1: the Go server, the article fixture (no AWS needed), and the browser
# scripts without their comments, as blog/Dockerfile ships them.
FROM golang:1.27.5-alpine3.24 AS go
WORKDIR /src/blog
COPY blog/go.mod blog/go.sum ./
RUN go mod download
COPY blog/ ./
COPY daemon/articles /src/daemon/articles
RUN CGO_ENABLED=0 go build -o /out/blog-in-golang . \
 && CGO_ENABLED=0 go build -o /out/fakeaws ./dev/cmd/fakeaws \
 && go run ./dev/cmd/fixture -articles ../daemon/articles -out /out/articles.json \
 && go run ./dev/cmd/minjs public/js

# Stage 2: the realtor React app (the placeholder Google client id is left as is).
FROM node:26-alpine AS realtor
RUN npm install -g corepack@latest && corepack enable
WORKDIR /src/realtor
COPY realtor/package.json realtor/yarn.lock realtor/.yarnrc.yml ./
RUN yarn install --immutable
COPY realtor/ ./
RUN yarn build

# Stage 3: Playwright image whose tag matches the pinned @playwright/test, so
# the bundled browsers are the ones the library expects (no `playwright install`).
FROM mcr.microsoft.com/playwright:v${PW_VERSION}-noble
WORKDIR /app
COPY --from=go /out/blog-in-golang /out/fakeaws /out/articles.json ./
COPY --from=go /src/blog/templates ./templates
COPY --from=go /src/blog/public ./public
COPY --from=go /src/blog/data ./data
COPY --from=realtor /src/realtor/build ./realtor/build
COPY realtor/test-data ./realtor-test-data

WORKDIR /e2e
# This image's node no longer bundles corepack.
RUN npm install -g --force corepack@latest && corepack enable
COPY web/package.json web/yarn.lock web/.yarnrc.yml ./
RUN yarn install --immutable
COPY web/playwright.config.js ./
COPY web/e2e ./e2e

ENV CI=1 \
    APP_DIR=/app \
    ARTICLES_FIXTURE=/app/articles.json \
    LISTINGS_FIXTURE_DIR=/app/realtor-test-data \
    PLAYWRIGHT_HTML_OPEN=never
CMD ["yarn", "playwright", "test"]
