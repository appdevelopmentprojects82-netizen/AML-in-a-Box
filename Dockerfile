FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci
COPY . .
RUN npm --prefix web run build
ENV HOST=0.0.0.0 COOKIE_SECURE=1 AML_DATA_DIR=/app/data
EXPOSE 10000
CMD ["npm", "run", "start:cloud"]
