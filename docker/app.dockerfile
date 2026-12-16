FROM node:22-alpine
ARG APP
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
COPY dist/apps/${APP}/main.js /app/main.js
CMD ["node", "/app/main.js"]
