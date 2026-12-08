# System Health collector as a container on the app's server (deploy/docker-compose.yml, profile "collector"):
# checks the office devices / internet lines every minute and reports to the app over the Docker network.
FROM node:24-alpine
# Real ping (iputils): the collector counts replies and reads the times (busybox ping lacks some options).
RUN apk add --no-cache iputils
WORKDIR /collector
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY collector.js ./
# config.json (key, SNMP passwords) is NOT in the image: it is mounted from deploy/collector/ at /config.
CMD ["node", "collector.js", "--config", "/config/config.json"]
