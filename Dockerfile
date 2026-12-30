FROM node:22-alpine

WORKDIR /app

COPY package.json server.js ./
COPY lib ./lib
COPY public ./public

RUN mkdir -p /app/data/snapshots

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV GO2RTC_CONFIG_PATH=/app/data/go2rtc.yaml

EXPOSE 3000

CMD ["node", "server.js"]
