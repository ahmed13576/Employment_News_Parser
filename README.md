# Employment News Parser

Upload a weekly **Employment News** PDF, extract recruitment advertisements with any OpenAI-compatible inference endpoint, and download a structured Excel tracker.

This is the canonical Employment News app. It is not affiliated with the Government of India.

## What it does

1. Accepts one Employment News PDF (max 50 MB, max 80 pages).
2. Splits the PDF into small page batches and reads the page text.
3. Sends each batch to the OpenAI-compatible endpoint you enter.
4. Shows live progress, page errors, and a results table.
5. Retries a failed job or failed pages, then downloads an Excel workbook with an application-status tracker.

You bring the endpoint, API key, and model. The browser sends them to this server for the current job. The key is not written to disk.

## Requirements

- Node.js 22 or newer
- An OpenAI-compatible chat completions endpoint, API key, and model name

## Run locally

```bash
npm ci
npm run dev
```

Open [http://localhost:5000](http://localhost:5000).

## Production

```bash
npm ci
npm run build
PORT=5000 npm start
```

Docker:

```bash
docker build -t employment-news-parser .
docker run --rm -p 5000:5000 employment-news-parser
```

GitHub Pages cannot host this app. It needs the Node server for upload, extraction, and Excel download.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development server with Vite |
| `npm run build` | Build client and server into `dist/` |
| `npm start` | Run the production server |
| `npm run check` | Typecheck |
| `npm test` | Unit and API tests |

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness |
| `POST` | `/api/upload` | Upload a PDF, returns `jobId` |
| `POST` | `/api/process/:jobId` | Start extraction (`baseUrl`, `apiKey`, `model`, `temperature`, `maxTokens`, optional `fieldFilter`) |
| `POST` | `/api/retry/:jobId` | Retry failed page batches with the same inference fields |
| `GET` | `/api/progress/:jobId` | Server-sent progress events |
| `GET` | `/api/results/:jobId` | Extracted jobs as JSON |
| `GET` | `/api/download/:jobId` | Excel download |

Jobs live in memory and expire after one hour. Restarting the server drops unfinished jobs.

Process and retry fail closed if `baseUrl`, `apiKey`, or `model` is missing.

## Privacy and security

- PDF bytes stay in memory for the job. The source buffer is cleared after a fully successful extraction, and kept when a job fails or some pages fail so retry can run.
- API keys are redacted from error messages.
- The inference request uses `Authorization: Bearer` and does not put the key in the URL.
- Public OpenAI-compatible endpoints are allowed. Localhost is allowed only when the entered URL is a loopback address. Private, link-local, and cloud metadata addresses are rejected, including IPv4-mapped IPv6 forms. The request is pinned to the checked address. A public endpoint cannot redirect to localhost. Same-host HTTP-to-HTTPS redirects keep the API key; a different host does not receive it. An HTTPS URL cannot redirect to HTTP. Upstream error bodies are not returned to the client.
- Uploads must be real PDFs (`%PDF-` header), not just a `.pdf` filename.
- `/api` routes are rate limited.

Do not commit API keys. This repository does not use a server-side provider key.

## Excel columns

Organization, advertisement number, posts, vacancy count, qualifications, eligibility, age limit, pay scale, deadline, how to apply, selection process, website, Employment News reference, application status, and notes. An optional field filter adds a 1–5 relevance score.

## Limits

- One PDF at a time per job
- 50 MB upload limit
- 80 page limit
- In-memory jobs, so run a single Node process unless you add shared storage

## License

MIT
