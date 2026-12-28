import express, { type NextFunction, type Request, type Response } from "express";
import { createServer, type Server } from "http";
import { JSON_BODY_LIMIT } from "./limits";
import { registerRoutes } from "./routes";
import { applySecurity } from "./security";
import { publicErrorMessage } from "./redact";

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
  console.log(`${formattedTime} [${source}] ${message}`);
}

export async function createApp(): Promise<{ app: express.Express; httpServer: Server }> {
  const app = express();
  const httpServer = createServer(app);

  applySecurity(app);

  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: JSON_BODY_LIMIT }));

  app.use((req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      if (req.path.startsWith("/api")) {
        log(`${req.method} ${req.path} ${res.statusCode} in ${Date.now() - start}ms`);
      }
    });
    next();
  });

  registerRoutes(app);

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const status =
      typeof err === "object" && err && "status" in err && typeof err.status === "number"
        ? err.status
        : 500;
    console.error("Internal Server Error:", publicErrorMessage(err, "Internal Server Error"));
    if (res.headersSent) {
      next(err);
      return;
    }
    res.status(status).json({ error: publicErrorMessage(err, "Internal Server Error") });
  });

  return { app, httpServer };
}
