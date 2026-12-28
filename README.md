# Employment News Parser

Upload a weekly **Employment News** PDF, extract recruitment advertisements with your own AI API key, and download a structured Excel tracker.

This is the canonical Employment News app. It is not affiliated with the Government of India.

## What it does

1. Accepts one Employment News PDF (max 50 MB, max 80 pages).
2. Splits the PDF into small page batches.
3. Asks Claude, Gemini, or GPT-4o to extract job ads.
4. Shows live progress and a results table.
5. Downloads an Excel workbook with an application-status tracker.

You bring the API key. The browser sends it to this server for the current job. The key is not written to disk.

## Requirements

- Node.js 20 or newer
- An API key from Anthropic, Google AI Studio, or OpenAI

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
| `POST` | `/api/process/:jobId` | Start extraction (`apiKey`, `provider`, optional `fieldFilter`, `geminiModel`) |
| `GET` | `/api/progress/:jobId` | Server-sent progress events |
| `GET` | `/api/results/:jobId` | Extracted jobs as JSON |
| `GET` | `/api/download/:jobId` | Excel download |

Jobs live in memory and expire after one hour. Finished jobs stay until that TTL so results can be fetched and failed jobs can be retried. At most 40 uploaded or processing jobs can be active at once. Restarting the server drops unfinished jobs.

## Privacy and security

- PDF bytes stay in memory until the job completes or expires. Failed jobs keep the PDF so the same job can be retried.
- API keys are redacted from error messages.
- Gemini requests send the key in the `x-goog-api-key` header, not the URL.
- Uploads must be real PDFs (`%PDF-` header), not just a `.pdf` filename.
- `/api` routes are rate limited.
- Set `TRUST_PROXY=1` only when a reverse proxy is in front of the app. Leave it unset for direct connections, including the published Docker port.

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
