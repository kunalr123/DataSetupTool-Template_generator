# Lightweight container for the SQS Template Filler web app.
FROM node:20-alpine

WORKDIR /app

# Install production dependencies first (better layer caching).
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# Copy the app (server, public UI, blank templates).
COPY server ./server
COPY public ./public
COPY templates ./templates

# Persisted session/project files live here.
RUN mkdir -p data
ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "server/index.js"]
