import type { Express, NextFunction, Request, Response } from "express";
import multer from "multer";
import { fromZodError } from "zod-validation-error";
import { processRequestSchema } from "@shared/schema";
import { createJob, getJob, sendProgress } from "./jobs";
import { MAX_PDF_BYTES } from "./limits";
import { isPdfBuffer, loadPdf } from "./pdf";
import { processJobAsync, retryFailedPagesAsync } from "./process-job";
import { publicErrorMessage } from "./redact";
import { asyncHandler, jsonError } from "./security";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf")) {
      cb(null, true);
    } else {
      cb(new Error("Only PDF files are accepted"));
    }
  },
});

function routeParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function handleUpload(req: Request, res: Response, next: NextFunction) {
  upload.single("pdf")(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        jsonError(res, 413, "PDF is larger than 50MB");
        return;
      }
      jsonError(res, 400, err.message);
      return;
    }
    jsonError(res, 400, publicErrorMessage(err, "Upload failed"));
  });
}

export function registerRoutes(app: Express): void {
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "employment-news-parser",
    });
  });

  app.post(
    "/api/upload",
    handleUpload,
    asyncHandler(async (req, res) => {
      if (!req.file) {
        return jsonError(res, 400, "No PDF file uploaded");
      }
      if (!isPdfBuffer(req.file.buffer)) {
        return jsonError(res, 400, "File is not a valid PDF");
      }

      try {
        await loadPdf(req.file.buffer);
      } catch (err) {
        return jsonError(res, 400, publicErrorMessage(err, "Invalid PDF"));
      }

      try {
        const { jobId } = createJob(req.file.buffer);
        return res.json({ jobId, size: req.file.size });
      } catch (err) {
        const status = typeof err === "object" && err && "status" in err ? Number(err.status) : 500;
        return jsonError(res, status || 500, publicErrorMessage(err, "Could not create job"));
      }
    }),
  );

  app.post(
    "/api/process/:jobId",
    asyncHandler(async (req, res) => {
      const job = getJob(routeParam(req.params.jobId));
      if (!job) {
        return jsonError(res, 404, "Job not found");
      }
      if (job.status === "processing") {
        return jsonError(res, 409, "Job already processing");
      }
      if (job.status === "completed") {
        return jsonError(res, 409, "Job already completed");
      }

      const parsed = processRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return jsonError(res, 400, fromZodError(parsed.error).message);
      }

      if (!job.pdfBuffer.length) {
        return jsonError(res, 400, "The source PDF is no longer available. Upload the PDF again.");
      }

      const { baseUrl, apiKey, model, temperature, maxTokens, fieldFilter } = parsed.data;
      job.status = "processing";
      job.fieldFilter = fieldFilter;
      job.results = [];
      job.pageErrors = [];
      job.error = undefined;

      const jobId = routeParam(req.params.jobId);
      processJobAsync(
        jobId,
        { baseUrl, apiKey, model, temperature, maxTokens },
        fieldFilter,
      ).catch((err) => {
        const current = getJob(jobId);
        if (current && current.status !== "error") {
          current.status = "error";
          current.error = publicErrorMessage(err);
          sendProgress(current, "error", { message: current.error });
        }
      });

      return res.json({ status: "started" });
    }),
  );

  app.post(
    "/api/retry/:jobId",
    asyncHandler(async (req, res) => {
      const job = getJob(routeParam(req.params.jobId));
      if (!job) {
        return jsonError(res, 404, "Job not found");
      }
      if (job.status === "processing") {
        return jsonError(res, 409, "Job already processing");
      }
      if (job.status !== "completed" || job.pageErrors.length === 0) {
        return jsonError(res, 400, "There are no failed pages to retry.");
      }
      if (!job.pdfBuffer.length) {
        return jsonError(res, 400, "The source PDF is no longer available for retry.");
      }

      const parsed = processRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return jsonError(res, 400, fromZodError(parsed.error).message);
      }

      const { baseUrl, apiKey, model, temperature, maxTokens, fieldFilter } = parsed.data;
      job.status = "processing";
      job.fieldFilter = fieldFilter;
      job.error = undefined;

      const jobId = routeParam(req.params.jobId);
      retryFailedPagesAsync(
        jobId,
        { baseUrl, apiKey, model, temperature, maxTokens },
        fieldFilter,
      ).catch((err) => {
        const current = getJob(jobId);
        if (current && current.status !== "error") {
          current.status = "error";
          current.error = publicErrorMessage(err);
          sendProgress(current, "error", { message: current.error });
        }
      });

      return res.json({ status: "started" });
    }),
  );

  app.get("/api/progress/:jobId", (req, res) => {
    const job = getJob(routeParam(req.params.jobId));
    if (!job) {
      return jsonError(res, 404, "Job not found");
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    if (job.status === "completed") {
      res.write(
        `event: complete\ndata: ${JSON.stringify({
          totalJobs: job.results.length,
          fieldFilter: job.fieldFilter,
          pageErrors: job.pageErrors.length,
        })}\n\n`,
      );
      res.end();
      return;
    }

    if (job.status === "error") {
      res.write(`event: error\ndata: ${JSON.stringify({ message: job.error })}\n\n`);
      res.end();
      return;
    }

    res.write(
      `event: status\ndata: ${JSON.stringify({
        status: job.status,
        progress: job.progress,
        currentPage: job.currentPage,
        totalPages: job.totalPages,
        jobsFound: job.results.length,
      })}\n\n`,
    );

    const listener = (data: string) => {
      res.write(data);
    };

    job.progressListeners.add(listener);
    req.on("close", () => {
      job.progressListeners.delete(listener);
    });
  });

  app.get("/api/download/:jobId", (req, res) => {
    const job = getJob(routeParam(req.params.jobId));
    if (!job) {
      return jsonError(res, 404, "Job not found");
    }
    if (job.status !== "completed" || !job.excelBuffer) {
      return jsonError(res, 400, "Excel not ready yet");
    }

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="employment-news-jobs-${Date.now()}.xlsx"`,
    );
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.send(job.excelBuffer);
  });

  app.get("/api/results/:jobId", (req, res) => {
    const job = getJob(routeParam(req.params.jobId));
    if (!job) {
      return jsonError(res, 404, "Job not found");
    }

    return res.json({
      status: job.status,
      results: job.results,
      totalPages: job.totalPages,
      error: job.error,
      pageErrors: job.pageErrors,
    });
  });
}
