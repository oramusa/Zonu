FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv chromium ca-certificates && rm -rf /var/lib/apt/lists/*
ENV PUPPETEER_SKIP_DOWNLOAD=true PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium LOCAL_PDF_PYTHON=/opt/pdfenv/bin/python
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY local_pdf/requirements.txt ./local_pdf/requirements.txt
RUN python3 -m venv /opt/pdfenv && /opt/pdfenv/bin/pip install --no-cache-dir -r local_pdf/requirements.txt
COPY . .
USER node
CMD ["npm", "start"]
