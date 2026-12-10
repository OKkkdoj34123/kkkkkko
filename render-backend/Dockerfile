# render-backend 容器镜像（配合 docker-compose.yml 的 backend profile 使用）
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production TZ=Asia/Shanghai

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

EXPOSE 3001
CMD ["node", "server.js"]
