import { useState, useRef, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import {
  FileText,
  FileUp,
  Download,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Cpu,
  X,
} from "lucide-react";
import type { JobNotification } from "@shared/schema";
import { DEFAULT_MAX_TOKENS, DEFAULT_TEMPERATURE } from "@shared/schema";

type AppState = "idle" | "uploading" | "processing" | "completed" | "error";

interface ProgressMessage {
  status?: string;
  progress?: number;
  currentPage?: number;
  totalPages?: number;
  jobsFound?: number;
  message?: string;
  count?: number;
  newJobs?: Array<{
    organizationName: string;
    postName: string;
    numberOfPosts: string;
    applicationDeadline: string;
    relevanceScore?: number;
  }>;
}

function inferencePayload(fields: {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: string;
  maxTokens: string;
  fieldFilter: string;
}) {
  return {
    baseUrl: fields.baseUrl.trim(),
    apiKey: fields.apiKey.trim(),
    model: fields.model.trim(),
    temperature: Number(fields.temperature),
    maxTokens: Number(fields.maxTokens),
    fieldFilter: fields.fieldFilter.trim() || undefined,
  };
}

export default function Home() {
  const { toast } = useToast();

  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState("");
  const [temperature, setTemperature] = useState(String(DEFAULT_TEMPERATURE));
  const [maxTokens, setMaxTokens] = useState(String(DEFAULT_MAX_TOKENS));
  const [fieldFilter, setFieldFilter] = useState("");
  const [search, setSearch] = useState("");

  const [appState, setAppState] = useState<AppState>("idle");
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState("");
  const [currentPage, setCurrentPage] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [jobsFound, setJobsFound] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");
  const [results, setResults] = useState<JobNotification[]>([]);
  const [pageErrors, setPageErrors] = useState<Array<{ pages: number[]; message: string }>>([]);
  const [elapsedLabel, setElapsedLabel] = useState("");

  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sseRef = useRef<EventSource | null>(null);
  const startedAtRef = useRef<number>(0);

  const busy = appState === "uploading" || appState === "processing";

  function closeSse() {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
  }

  function resetJob() {
    closeSse();
    setAppState("idle");
    setJobId(null);
    setProgress(0);
    setStatusMsg("");
    setCurrentPage(0);
    setTotalPages(0);
    setJobsFound(0);
    setErrorMsg("");
    setResults([]);
    setPageErrors([]);
    setPdfFile(null);
    setSearch("");
    setElapsedLabel("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleFileSelect(file: File) {
    if (file.type !== "application/pdf") {
      toast({ title: "Invalid file", description: "Please upload a PDF file.", variant: "destructive" });
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      toast({ title: "File too large", description: "Maximum file size is 50MB.", variant: "destructive" });
      return;
    }
    setPdfFile(file);
  }

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFileSelect(file);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback(() => setIsDragging(false), []);

  function missingEndpointField(): string | null {
    if (!baseUrl.trim()) return "Enter the inference base URL.";
    if (!apiKey.trim()) return "Enter the API key.";
    if (!model.trim()) return "Enter the model name.";
    const temp = Number(temperature);
    const tokens = Number(maxTokens);
    if (!Number.isFinite(temp) || temp < 0 || temp > 2) return "Temperature must be between 0 and 2.";
    if (!Number.isInteger(tokens) || tokens < 1) return "Max tokens must be a positive integer.";
    return null;
  }

  async function listenForJob(activeJobId: string) {
    await new Promise<void>((resolve, reject) => {
      const sse = new EventSource(`./api/progress/${activeJobId}`);
      sseRef.current = sse;

      sse.addEventListener("status", (e) => {
        const data: ProgressMessage = JSON.parse(e.data);
        setAppState("processing");
        setProgress(data.progress ?? 0);
        setCurrentPage(data.currentPage ?? 0);
        setTotalPages(data.totalPages ?? 0);
        setJobsFound(data.jobsFound ?? 0);
        setStatusMsg(data.message || `Processing page ${data.currentPage} of ${data.totalPages}...`);
      });

      sse.addEventListener("jobsFound", (e) => {
        const data: ProgressMessage = JSON.parse(e.data);
        setJobsFound(data.count ?? 0);
      });

      sse.addEventListener("pageError", (e) => {
        const data = JSON.parse(e.data) as { pages?: number[]; message?: string };
        setPageErrors((prev) => [
          ...prev,
          { pages: data.pages ?? [], message: data.message || "A page batch failed" },
        ]);
      });

      sse.addEventListener("complete", () => {
        sse.close();
        setProgress(100);
        resolve();
      });

      sse.addEventListener("error", (e) => {
        sse.close();
        try {
          const data = JSON.parse((e as MessageEvent).data);
          reject(new Error(data.message));
        } catch {
          // Connection error from SSE (not message error)
        }
      });

      sse.onerror = () => {
        // SSE connection error — might be transient
      };
    });
  }

  async function loadResults(activeJobId: string) {
    const resultsRes = await fetch(`./api/results/${activeJobId}`);
    if (!resultsRes.ok) {
      const err = await resultsRes.json().catch(() => ({ error: "Could not load results" }));
      throw new Error(err.error || "Could not load results");
    }
    const resultsData = await resultsRes.json();
    if (resultsData.status === "error") {
      throw new Error(resultsData.error || "Processing failed");
    }
    if (resultsData.status !== "completed") {
      throw new Error("Results are not ready yet");
    }
    setResults(resultsData.results ?? []);
    setPageErrors(resultsData.pageErrors ?? []);
    setTotalPages(resultsData.totalPages ?? 0);
    setJobsFound(resultsData.results?.length ?? 0);
    setAppState("completed");
    const elapsedMs = Date.now() - startedAtRef.current;
    const seconds = Math.max(1, Math.round(elapsedMs / 1000));
    setElapsedLabel(seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`);
    setStatusMsg(`Done! Extracted ${resultsData.results?.length ?? 0} job notifications.`);
  }

  async function startProcess(existingJobId?: string) {
    const missing = missingEndpointField();
    if (missing) {
      toast({ title: "Inference settings required", description: missing, variant: "destructive" });
      return;
    }
    if (!existingJobId && !pdfFile) {
      toast({ title: "No PDF selected", description: "Please upload an Employment News PDF.", variant: "destructive" });
      return;
    }

    startedAtRef.current = Date.now();
    setAppState(existingJobId ? "processing" : "uploading");
    setStatusMsg(existingJobId ? "Retrying extraction..." : "Uploading PDF...");
    setProgress(2);
    setPageErrors([]);
    if (!existingJobId) {
      setResults([]);
      setJobsFound(0);
    }
    setErrorMsg("");

    try {
      let activeJobId = existingJobId ?? null;
      if (!activeJobId) {
        const formData = new FormData();
        formData.append("pdf", pdfFile!);
        const uploadRes = await fetch("./api/upload", { method: "POST", body: formData });
        if (!uploadRes.ok) {
          const err = await uploadRes.json().catch(() => ({ error: "Upload failed" }));
          throw new Error(err.error || "Upload failed");
        }
        const uploaded = await uploadRes.json();
        activeJobId = uploaded.jobId as string;
        setJobId(activeJobId);
        setProgress(5);
        setStatusMsg("PDF uploaded. Starting extraction...");
      }

      const processRes = await fetch(`./api/process/${activeJobId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          inferencePayload({ baseUrl, apiKey, model, temperature, maxTokens, fieldFilter }),
        ),
      });
      if (!processRes.ok) {
        const err = await processRes.json().catch(() => ({ error: "Processing failed" }));
        throw new Error(err.error || "Processing failed");
      }
      await listenForJob(activeJobId);
      await loadResults(activeJobId);
      toast({
        title: "Extraction complete",
        description: "Results are ready in the table.",
      });
    } catch (err: unknown) {
      closeSse();
      setAppState("error");
      setErrorMsg(err instanceof Error ? err.message : "An unexpected error occurred");
      setStatusMsg("");
    }
  }

  async function retryFailedPages() {
    if (!jobId) return;
    const missing = missingEndpointField();
    if (missing) {
      toast({ title: "Inference settings required", description: missing, variant: "destructive" });
      return;
    }

    startedAtRef.current = Date.now();
    setAppState("processing");
    setStatusMsg("Retrying failed pages...");
    setErrorMsg("");

    try {
      const retryRes = await fetch(`./api/retry/${jobId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          inferencePayload({ baseUrl, apiKey, model, temperature, maxTokens, fieldFilter }),
        ),
      });
      if (!retryRes.ok) {
        const err = await retryRes.json().catch(() => ({ error: "Retry failed" }));
        throw new Error(err.error || "Retry failed");
      }
      setPageErrors([]);
      await listenForJob(jobId);
      await loadResults(jobId);
    } catch (err: unknown) {
      closeSse();
      try {
        await loadResults(jobId);
        toast({
          title: "Retry failed",
          description: err instanceof Error ? err.message : "Retry failed",
          variant: "destructive",
        });
      } catch {
        setAppState("error");
        setErrorMsg(err instanceof Error ? err.message : "Retry failed");
      }
    }
  }

  const filteredResults = results.filter((job) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return [
      job.organizationName,
      job.postName,
      job.advertisementNo,
      job.enReference,
      job.applicationDeadline,
      job.payScale,
    ]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });

  const failedPageCount = pageErrors.reduce((sum, item) => sum + item.pages.length, 0);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-50">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-teal-600 rounded-md flex items-center justify-center text-white shadow-sm">
              <FileText className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-slate-900 leading-tight">Employment News Parser</h1>
              <p className="text-[10px] text-slate-500 leading-tight">Government Job Notification Extractor</p>
            </div>
          </div>
          <div className="hidden sm:flex items-center rounded-md bg-teal-50 border border-teal-200 px-2.5 py-1 text-[10px] font-semibold text-teal-700">
            OpenAI-compatible endpoint
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1600px] w-full mx-auto p-4 md:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-3 space-y-5 lg:sticky lg:top-20">
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/50 flex items-center gap-2">
              <FileUp className="w-4 h-4 text-slate-400" />
              <h2 className="text-sm font-semibold text-slate-800">Source Document</h2>
            </div>
            <div className="p-4">
              <div
                data-testid="dropzone-pdf"
                onDrop={handleDrop}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onClick={() => !pdfFile && fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-lg p-5 text-center cursor-pointer transition-colors ${
                  isDragging
                    ? "border-teal-400 bg-teal-50/50"
                    : pdfFile
                      ? "border-teal-300 bg-teal-50/40 cursor-default"
                      : "border-slate-200 hover:border-teal-400 hover:bg-teal-50/50"
                }`}
              >
                {pdfFile ? (
                  <div className="flex items-center justify-between gap-3 text-left">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-800 truncate">{pdfFile.name}</p>
                      <p className="text-xs text-slate-500 mt-1">{(pdfFile.size / 1024 / 1024).toFixed(1)} MB</p>
                    </div>
                    <button
                      type="button"
                      data-testid="button-remove-pdf"
                      className="text-slate-400 hover:text-slate-700"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPdfFile(null);
                        if (fileInputRef.current) fileInputRef.current.value = "";
                      }}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <>
                    <FileText className="w-8 h-8 mx-auto text-slate-400 mb-2" />
                    <p className="text-sm font-medium text-slate-700">
                      Drop PDF here or <span className="text-teal-600">browse</span>
                    </p>
                    <p className="text-xs text-slate-500 mt-1">Max 50MB</p>
                  </>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  data-testid="input-pdf-file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFileSelect(file);
                  }}
                />
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/50 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-slate-400" />
              <h2 className="text-sm font-semibold text-slate-800">Inference Settings</h2>
            </div>
            <div className="p-4 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="base-url" className="text-xs font-medium text-slate-700">
                  Base URL
                </Label>
                <Input
                  id="base-url"
                  data-testid="input-base-url"
                  type="url"
                  placeholder="https://your-endpoint.example/v1"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  className="h-8 text-xs"
                  autoComplete="off"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="api-key" className="text-xs font-medium text-slate-700">
                  API Key
                </Label>
                <div className="relative">
                  <Input
                    id="api-key"
                    data-testid="input-api-key"
                    type={showKey ? "text" : "password"}
                    placeholder="API key"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    className="h-8 pr-8 text-xs font-mono"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    data-testid="button-toggle-key-visibility"
                    onClick={() => setShowKey((value) => !value)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="model-name" className="text-xs font-medium text-slate-700">
                  Model Name
                </Label>
                <Input
                  id="model-name"
                  data-testid="input-model"
                  placeholder="model-name"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="h-8 text-xs"
                  autoComplete="off"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="temperature" className="text-xs font-medium text-slate-700">
                    Temperature
                  </Label>
                  <Input
                    id="temperature"
                    data-testid="input-temperature"
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    value={temperature}
                    onChange={(e) => setTemperature(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="max-tokens" className="text-xs font-medium text-slate-700">
                    Max Tokens
                  </Label>
                  <Input
                    id="max-tokens"
                    data-testid="input-max-tokens"
                    type="number"
                    min="1"
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-1.5">
                <Label htmlFor="field-filter" className="text-xs font-medium text-slate-700 flex items-center justify-between">
                  Field Filter <span className="text-[10px] text-slate-400 font-normal">Optional</span>
                </Label>
                <Input
                  id="field-filter"
                  data-testid="input-field-filter"
                  placeholder="e.g., Engineering, Medical"
                  value={fieldFilter}
                  onChange={(e) => setFieldFilter(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <p className="text-[10px] text-slate-500 leading-relaxed">
                The key stays in this browser session and is sent only for the current job. It is not saved afterward.
              </p>
            </div>
          </div>

          <Button
            data-testid="button-process"
            onClick={() => startProcess(appState === "error" && jobId ? jobId : undefined)}
            disabled={busy || (!pdfFile && !(appState === "error" && jobId))}
            className="w-full h-10 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-sm font-semibold"
          >
            {busy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {appState === "uploading" ? "Uploading..." : "Extracting..."}
              </>
            ) : (
              <>
                <Play className="w-4 h-4" />
                {appState === "error" && jobId ? "Retry Extraction" : "Extract Job Notifications"}
              </>
            )}
          </Button>
        </aside>

        <section className="lg:col-span-9 flex flex-col min-h-[calc(100vh-8rem)]">
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className={`w-10 h-10 rounded-full flex items-center justify-center ${
                  appState === "completed"
                    ? "bg-teal-50 text-teal-600"
                    : appState === "error"
                      ? "bg-red-50 text-red-600"
                      : "bg-slate-100 text-slate-500"
                }`}
              >
                {busy ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : appState === "error" ? (
                  <AlertCircle className="w-5 h-5" />
                ) : appState === "completed" ? (
                  <CheckCircle2 className="w-5 h-5" />
                ) : (
                  <FileText className="w-5 h-5" />
                )}
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {appState === "completed"
                    ? results.length > 0
                      ? "Extraction Complete"
                      : "No job notifications found"
                    : appState === "error"
                      ? "Processing failed"
                      : busy
                        ? "Extracting Job Notifications"
                        : "Results"}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5" data-testid="text-status-msg">
                  {appState === "completed"
                    ? `Processed ${totalPages || "—"} page${totalPages === 1 ? "" : "s"}${elapsedLabel ? ` in ${elapsedLabel}` : ""} · Found ${results.length} job notification${results.length === 1 ? "" : "s"}`
                    : appState === "error"
                      ? errorMsg
                      : busy
                        ? statusMsg || "Working through the PDF..."
                        : "Upload a PDF and enter an OpenAI-compatible endpoint to extract jobs."}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(appState === "completed" || appState === "error") && (
                <Button
                  variant="outline"
                  data-testid="button-new-upload"
                  onClick={resetJob}
                  className="h-9 px-4 text-sm"
                >
                  <RefreshCw className="w-4 h-4" />
                  New Job
                </Button>
              )}
              {appState === "error" && jobId && (
                <Button
                  data-testid="button-reset-error"
                  onClick={() => startProcess(jobId)}
                  className="h-9 px-4 bg-teal-600 hover:bg-teal-700 text-white text-sm"
                >
                  Retry
                </Button>
              )}
              <Button
                data-testid="button-download-excel"
                disabled={appState !== "completed" || !jobId || results.length === 0}
                className="h-9 px-4 bg-teal-600 hover:bg-teal-700 text-white text-sm"
                onClick={() => {
                  if (!jobId) return;
                  const a = document.createElement("a");
                  a.href = `./api/download/${jobId}`;
                  a.download = `employment-news-jobs-${Date.now()}.xlsx`;
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                }}
              >
                <Download className="w-4 h-4" />
                Download Excel
              </Button>
            </div>
          </div>

          {busy && (
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 mb-4" data-testid="panel-progress">
              <div className="flex justify-between text-xs text-slate-500 mb-2">
                <span>{statusMsg}</span>
                <span data-testid="text-progress-pct">{progress}%</span>
              </div>
              <Progress value={progress} className="h-2" data-testid="progress-bar" />
              {totalPages > 0 && (
                <p className="text-[11px] text-slate-500 mt-2">
                  Page {currentPage} / {totalPages}
                  {jobsFound > 0 ? ` · ${jobsFound} found so far` : ""}
                </p>
              )}
            </div>
          )}

          {pageErrors.length > 0 && (
            <div
              className="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-4 flex items-start gap-3"
              data-testid="panel-page-errors"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5" />
              <div className="flex-1">
                <h3 className="text-sm font-medium text-amber-800">
                  {failedPageCount} page{failedPageCount === 1 ? "" : "s"} failed to parse
                </h3>
                {pageErrors.map((item, index) => (
                  <p key={index} className="text-xs text-amber-700/80 mt-0.5">
                    Pages {item.pages.join(", ") || "?"}: {item.message}
                  </p>
                ))}
              </div>
              {appState === "completed" && jobId && (
                <button
                  type="button"
                  data-testid="button-retry-pages"
                  onClick={retryFailedPages}
                  className="text-xs font-medium text-amber-700 hover:text-amber-900 bg-amber-100/50 hover:bg-amber-100 px-2.5 py-1.5 rounded"
                >
                  Retry Failed Pages
                </button>
              )}
            </div>
          )}

          <div
            className="bg-white rounded-xl shadow-sm border border-slate-200 flex-1 flex flex-col overflow-hidden min-h-[420px]"
            data-testid={appState === "completed" ? "panel-results" : "panel-results-empty"}
          >
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/50 flex justify-between items-center gap-3">
              <h3 className="text-sm font-semibold text-slate-800">Extracted Data Preview</h3>
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 w-3.5 h-3.5" />
                <input
                  type="text"
                  data-testid="input-search-results"
                  placeholder="Search results..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 w-48"
                />
              </div>
            </div>

            {results.length === 0 ? (
              <div className="flex-1 flex items-center justify-center p-8 text-center">
                <div>
                  <FileText className="w-8 h-8 mx-auto text-slate-300 mb-2" />
                  <p className="text-sm font-medium text-slate-700">
                    {appState === "completed" ? "No job notifications found" : "No results yet"}
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-sm">
                    {appState === "completed"
                      ? "The PDF may not be an Employment News issue, or the model could not parse the page text."
                      : "Extracted recruitment ads will appear in this table."}
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex-1 overflow-auto">
                <table className="w-full text-left border-collapse min-w-[800px]">
                  <thead className="bg-slate-50 sticky top-0 z-10 shadow-sm">
                    <tr>
                      <th className="py-2.5 px-4 text-xs font-semibold text-slate-600 border-b border-slate-200 w-12">#</th>
                      <th className="py-2.5 px-4 text-xs font-semibold text-slate-600 border-b border-slate-200">Organization</th>
                      <th className="py-2.5 px-4 text-xs font-semibold text-slate-600 border-b border-slate-200">Post(s)</th>
                      <th className="py-2.5 px-4 text-xs font-semibold text-slate-600 border-b border-slate-200 w-20">Posts</th>
                      <th className="py-2.5 px-4 text-xs font-semibold text-slate-600 border-b border-slate-200 w-32">Deadline</th>
                      <th className="py-2.5 px-4 text-xs font-semibold text-slate-600 border-b border-slate-200 w-40">Pay Scale</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredResults.map((job, idx) => (
                      <tr key={`${job.sno}-${idx}`} data-testid={`row-job-${idx}`} className="hover:bg-slate-50/80">
                        <td className="py-2 px-4 text-xs text-slate-500 font-mono">{job.sno}</td>
                        <td className="py-2 px-4 text-xs">
                          <div className="font-medium text-slate-900">{job.organizationName}</div>
                          {job.enReference && job.enReference !== "Not specified" && (
                            <div className="text-[10px] text-slate-500 mt-0.5">{job.enReference}</div>
                          )}
                        </td>
                        <td className="py-2 px-4 text-xs">
                          <div className="text-slate-800">{job.postName}</div>
                          {job.advertisementNo && job.advertisementNo !== "Not specified" && (
                            <div className="text-[10px] text-slate-500 mt-0.5">{job.advertisementNo}</div>
                          )}
                        </td>
                        <td className="py-2 px-4 text-xs">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700">
                            {job.numberOfPosts}
                          </span>
                        </td>
                        <td className="py-2 px-4 text-xs text-slate-600">{job.applicationDeadline}</td>
                        <td className="py-2 px-4 text-xs text-slate-600 truncate max-w-[160px]">{job.payScale}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50/50">
              <p className="text-[11px] text-slate-500">
                {results.length > 0
                  ? `Showing ${filteredResults.length} of ${results.length} rows. Download Excel for full columns.`
                  : "Download Excel after extraction for qualifications, eligibility, how to apply, and the status tracker."}
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white py-4">
        <p className="text-center text-[11px] text-slate-500 px-4">
          Employment News Parser · Not affiliated with the Government of India · API keys are used for the current job only
        </p>
      </footer>
    </div>
  );
}
