FROM mcr.microsoft.com/playwright:v1.50.1-noble
WORKDIR /e2e
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY run.mjs ./
RUN mkdir -p /e2e/evidence
CMD ["node", "run.mjs"]
