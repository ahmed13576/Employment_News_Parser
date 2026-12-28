import { useState, useRef, useCallback, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import {
  FileText,
  Upload,
  Download,
  Sun,
  Moon,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Info,
  ChevronRight,
  Briefcase,
  Building2,
  Calendar,
  Star,
  X,
} from "lucide-react";
import type { JobNotification } from "@shared/schema";

// ---- Theme ----
function useTheme() {
  const [dark, setDark] = useState(() => {
    if (typeof window !== "undefined") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return false;
  });

  useEffect(() => {
    if (dark) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  }, [dark]);

  return { dark, toggle: () => setDark((d) => !d) };
}

// ---- Provider config ----
const PROVIDERS = [
  {
    id: "anthropic",
    label: "Claude",
    sublabel: "Anthropic",
    description: "Best accuracy for PDFs. Recommended.",
    color: "bg-orange-500",
    keyPlaceholder: "sk-ant-api03-...",
    keyHint: "Get your key at console.anthropic.com",
  },
  {
    id: "google",
    label: "Gemini",
    sublabel: "Google",
    description: "Fast and cost-effective.",
    color: "bg-blue-500",
    keyPlaceholder: "AIzaSy...",
    keyHint: "Get your key at aistudio.google.com",
  },
  {
    id: "openai",
    label: "GPT-4o",
    sublabel: "OpenAI",
    description: "Uses OpenAI file upload + responses API.",
    color: "bg-emerald-500",
    keyPlaceholder: "sk-proj-...",
    keyHint: "Get your key at platform.openai.com",
  },
] as const;

type Provider = "anthropic" | "google" | "openai";

const GEMINI_MODELS = [
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", desc: "Best balance of speed and quality" },
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", desc: "Highest quality, slower" },
  { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash", desc: "Fast, lower output limit" },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite", desc: "Lightweight and fast" },
];

// ---- Status types ----
type AppState =
  | "idle"
  | "uploading"
  | "processing"
  | "completed"
  | "error";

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

// ---- Logo ----
function Logo() {
  return (
    <svg
      width="36"
      height="36"
      viewBox="0 0 36 36"
      fill="none"
      aria-label="Employment News Parser logo"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect width="36" height="36" rx="8" fill="hsl(var(--primary))" />
      <path
        d="M8 11h20M8 18h14M8 25h16"
        stroke="hsl(var(--accent))"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <circle cx="27" cy="25" r="5" fill="hsl(var(--accent))" />
      <path
        d="M25 25l1.5 1.5L29 23"
        stroke="hsl(var(--primary))"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ---- Relevance stars ----
function RelevanceStars({ score }: { score?: number }) {
  if (!score) return null;
  return (
    <div className="flex gap-0.5">
      {[1, 2, 3, 4, 5].map((s) => (
        <Star
          key={s}
          className={`w-3 h-3 ${
            s <= score
              ? "fill-amber-400 text-amber-400"
              : "text-muted-foreground/30"
          }`}
        />
      ))}
    </div>
  );
}

export default function Home() {
  const { dark, toggle: toggleTheme } = useTheme();
  const { toast } = useToast();

  // Form state
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [provider, setProvider] = useState<Provider>("anthropic");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [fieldFilter, setFieldFilter] = useState("");
  const [geminiModel, setGeminiModel] = useState("gemini-2.5-flash");

  // App state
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
  const [liveJobs, setLiveJobs] = useState<
    Array<{ org: string; post: string; deadline: string; relevance?: number }>
  >([]);

  // Drag state
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const sseRef = useRef<EventSource | null>(null);
  const progressPanelRef = useRef<HTMLDivElement>(null);

  function reset() {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
    setAppState("idle");
    setJobId(null);
    setProgress(0);
    setStatusMsg("");
    setCurrentPage(0);
    setTotalPages(0);
    setJobsFound(0);
    setErrorMsg("");
    setResults([]);
    setLiveJobs([]);
    setPageErrors([]);
    setPdfFile(null);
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

  async function handleProcess() {
    if (!pdfFile) {
      toast({ title: "No PDF selected", description: "Please upload an Employment News PDF.", variant: "destructive" });
      return;
    }
    if (!apiKey.trim()) {
      toast({ title: "API key required", description: "Enter your API key to proceed.", variant: "destructive" });
      return;
    }

    setAppState("uploading");
    setStatusMsg("Uploading PDF...");
    setProgress(2);
    setLiveJobs([]);
    setPageErrors([]);
    setResults([]);
    setJobsFound(0);
    setErrorMsg("");

    // Scroll to progress panel
    setTimeout(() => {
      progressPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);

    try {
      // 1. Upload PDF
      const formData = new FormData();
      formData.append("pdf", pdfFile);

      const uploadRes = await fetch("./api/upload", {
        method: "POST",
        body: formData,
      });

      if (!uploadRes.ok) {
        const err = await uploadRes.json().catch(() => ({ error: "Upload failed" }));
        throw new Error(err.error || "Upload failed");
      }

      const { jobId: newJobId } = await uploadRes.json();
      setJobId(newJobId);
      setProgress(5);
      setStatusMsg("PDF uploaded. Starting AI analysis...");

      // 2. Connect to SSE progress stream BEFORE starting processing
      await new Promise<void>((resolve, reject) => {
        const sse = new EventSource(`./api/progress/${newJobId}`);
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
          if (data.newJobs) {
            setLiveJobs((prev) => [
              ...prev,
              ...data.newJobs!.map((j) => ({
                org: j.organizationName,
                post: j.postName,
                deadline: j.applicationDeadline,
                relevance: j.relevanceScore,
              })),
            ]);
          }
        });

        sse.addEventListener("pageError", (e) => {
          const data = JSON.parse(e.data) as { pages?: number[]; message?: string };
          setPageErrors((prev) => [
            ...prev,
            { pages: data.pages ?? [], message: data.message || "A page batch failed" },
          ]);
        });

        sse.addEventListener("complete", (e) => {
          sse.close();
          const data = JSON.parse(e.data);
          setProgress(100);
          setStatusMsg(`Done! Extracted ${data.totalJobs} job notifications.`);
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

        // 3. Start processing
        fetch(`./api/process/${newJobId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            apiKey: apiKey.trim(),
            provider,
            fieldFilter: fieldFilter.trim() || undefined,
            geminiModel: provider === "google" ? geminiModel : undefined,
          }),
        }).then(async (res) => {
          if (!res.ok) {
            const err = await res.json().catch(() => ({ error: "Processing failed" }));
            sse.close();
            reject(new Error(err.error || "Processing failed"));
          }
        }).catch(reject);
      });

      // 4. Fetch results
      const resultsRes = await fetch(`./api/results/${newJobId}`);
      if (!resultsRes.ok) {
        const err = await resultsRes.json().catch(() => ({ error: "Could not load results" }));
        throw new Error(err.error || "Could not load results");
      }
      const resultsData = await resultsRes.json();
      if (resultsData.status === "error") {
        throw new Error(resultsData.error || "Processing failed");
      }
      setResults(resultsData.results ?? []);
      setPageErrors(resultsData.pageErrors ?? []);
      setAppState("completed");

      toast({
        title: "Extraction complete!",
        description: `Found ${resultsData.results?.length ?? 0} job notifications.`,
      });
    } catch (err: any) {
      setAppState("error");
      setErrorMsg(err.message || "An unexpected error occurred");
      setStatusMsg("");
    }
  }

  const providerConfig = PROVIDERS.find((p) => p.id === provider)!;

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="sticky top-0 z-50 border-b bg-card/95 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Logo />
            <div>
              <h1 className="text-sm font-bold text-foreground leading-tight">
                Employment News Parser
              </h1>
              <p className="text-[10px] text-muted-foreground leading-tight">
                Government Job Notification Extractor
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge
              variant="outline"
              className="text-[10px] hidden sm:flex border-primary/30 text-primary"
            >
              AI-Powered OCR
            </Badge>
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              data-testid="button-toggle-theme"
              className="h-8 w-8"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
        {/* Hero */}
        <div className="text-center space-y-3 py-4">
          <div className="inline-flex items-center gap-2 bg-primary/10 text-primary text-xs font-medium px-3 py-1.5 rounded-full">
            <FileText className="w-3.5 h-3.5" />
            India's Employment News PDF → Excel
          </div>
          <h2 className="text-xl sm:text-2xl font-bold text-foreground">
            Extract Job Notifications in Seconds
          </h2>
          <p className="text-muted-foreground text-sm max-w-xl mx-auto">
            Upload any issue of the weekly Employment News PDF. AI reads every page and exports
            all recruitment ads into a structured, filterable Excel spreadsheet.
          </p>
        </div>

        {/* Main grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left: Configuration */}
          <div className="lg:col-span-2 space-y-5">
            {/* PDF Upload */}
            <Card className="border-card-border shadow-sm">
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Upload className="w-4 h-4 text-primary" />
                  Upload PDF
                </CardTitle>
                <CardDescription className="text-xs">
                  Employment News weekly issue (PDF format, max 50MB)
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div
                  data-testid="dropzone-pdf"
                  onDrop={handleDrop}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onClick={() => !pdfFile && fileInputRef.current?.click()}
                  className={`
                    relative border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-all duration-200
                    ${isDragging
                      ? "border-primary bg-primary/5 scale-[1.01]"
                      : pdfFile
                      ? "border-emerald-500/60 bg-emerald-500/5 cursor-default"
                      : "border-border hover:border-primary/50 hover:bg-primary/3"
                    }
                  `}
                >
                  {pdfFile ? (
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-12 bg-primary/10 rounded flex items-center justify-center flex-shrink-0">
                          <FileText className="w-5 h-5 text-primary" />
                        </div>
                        <div className="text-left">
                          <p className="text-sm font-medium text-foreground truncate max-w-[260px]">
                            {pdfFile.name}
                          </p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {(pdfFile.size / 1024 / 1024).toFixed(1)} MB
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPdfFile(null);
                          if (fileInputRef.current) fileInputRef.current.value = "";
                        }}
                        data-testid="button-remove-pdf"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  ) : (
                    <>
                      <Upload className="w-8 h-8 mx-auto text-muted-foreground mb-2" />
                      <p className="text-sm font-medium text-foreground">
                        Drop PDF here or{" "}
                        <span className="text-primary underline underline-offset-2">browse</span>
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Employment News weekly issue PDF
                      </p>
                    </>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/pdf"
                    className="hidden"
                    data-testid="input-pdf-file"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleFileSelect(f);
                    }}
                  />
                </div>
              </CardContent>
            </Card>

            {/* API Configuration */}
            <Card className="border-card-border shadow-sm">
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-primary" />
                  AI Provider & API Key
                </CardTitle>
                <CardDescription className="text-xs">
                  Your key is sent to this server for the current job only and is not saved after processing
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {/* Provider selector */}
                <div>
                  <Label className="text-xs font-medium mb-2 block">Provider</Label>
                  <div className="grid grid-cols-3 gap-2">
                    {PROVIDERS.map((p) => (
                      <button
                        key={p.id}
                        data-testid={`button-provider-${p.id}`}
                        onClick={() => setProvider(p.id as Provider)}
                        className={`
                          relative rounded-lg border-2 p-3 text-left transition-all duration-150
                          ${provider === p.id
                            ? "border-primary bg-primary/8 shadow-sm"
                            : "border-border hover:border-primary/40 bg-card"
                          }
                        `}
                      >
                        <div className="flex items-center gap-2 mb-1">
                          <div className={`w-2 h-2 rounded-full ${p.color}`} />
                          <span className="text-xs font-semibold text-foreground">{p.label}</span>
                        </div>
                        <p className="text-[10px] text-muted-foreground leading-tight">{p.sublabel}</p>
                        {provider === p.id && (
                          <div className="absolute top-1.5 right-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-primary" />
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-2">
                    {providerConfig.description}
                  </p>
                </div>

                {/* Gemini model selector — only show when Gemini is selected */}
                {provider === "google" && (
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium">Gemini Model</Label>
                    <div className="grid grid-cols-2 gap-2">
                      {GEMINI_MODELS.map((m) => (
                        <button
                          key={m.id}
                          data-testid={`button-gemini-model-${m.id}`}
                          onClick={() => setGeminiModel(m.id)}
                          className={`
                            rounded-md border px-3 py-2 text-left transition-all duration-150
                            ${geminiModel === m.id
                              ? "border-primary bg-primary/8 shadow-sm"
                              : "border-border hover:border-primary/40 bg-card"
                            }
                          `}
                        >
                          <span className="text-xs font-medium text-foreground">{m.label}</span>
                          <p className="text-[10px] text-muted-foreground mt-0.5">{m.desc}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* API Key input */}
                <div className="space-y-1.5">
                  <Label htmlFor="api-key" className="text-xs font-medium">
                    API Key
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info className="w-3 h-3 inline ml-1 text-muted-foreground cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs max-w-[200px]">
                        {providerConfig.keyHint}
                      </TooltipContent>
                    </Tooltip>
                  </Label>
                  <div className="relative">
                    <Input
                      id="api-key"
                      data-testid="input-api-key"
                      type={showKey ? "text" : "password"}
                      placeholder={providerConfig.keyPlaceholder}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      className="pr-10 font-mono text-sm"
                    />
                    <button
                      type="button"
                      data-testid="button-toggle-key-visibility"
                      onClick={() => setShowKey((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <p className="text-[10px] text-muted-foreground">{providerConfig.keyHint}</p>
                </div>

                {/* Field filter */}
                <div className="space-y-1.5">
                  <Label htmlFor="field-filter" className="text-xs font-medium">
                    Field Filter{" "}
                    <span className="text-muted-foreground font-normal">(optional)</span>
                  </Label>
                  <Input
                    id="field-filter"
                    data-testid="input-field-filter"
                    placeholder="e.g., Engineering, Medical, Banking, Teaching"
                    value={fieldFilter}
                    onChange={(e) => setFieldFilter(e.target.value)}
                    className="text-sm"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    When set, jobs are ranked by relevance to your field. All jobs are still extracted.
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* Process button */}
            <Button
              data-testid="button-process"
              onClick={handleProcess}
              disabled={
                appState === "uploading" ||
                appState === "processing" ||
                !pdfFile
              }
              className="w-full h-11 text-sm font-semibold"
              style={{ background: "hsl(var(--primary))" }}
            >
              {appState === "uploading" || appState === "processing" ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  {appState === "uploading" ? "Uploading..." : "Processing..."}
                </>
              ) : (
                <>
                  <ChevronRight className="w-4 h-4 mr-2" />
                  Extract Job Notifications
                </>
              )}
            </Button>

            {/* Error state */}
            {appState === "error" && (
              <Card className="border-destructive/40 bg-destructive/5">
                <CardContent className="py-4 flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-destructive flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-medium text-destructive">Processing failed</p>
                    <p className="text-xs text-muted-foreground mt-1">{errorMsg}</p>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="mt-2 h-7 text-xs text-primary"
                      onClick={reset}
                      data-testid="button-reset-error"
                    >
                      Try again
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>

          {/* Right: Info sidebar */}
          <div className="space-y-4">
            {/* How it works */}
            <Card className="border-card-border shadow-sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">How it works</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {[
                  { n: "1", label: "Upload", desc: "Upload any Employment News PDF issue" },
                  { n: "2", label: "Configure", desc: "Add your AI API key and optional field filter" },
                  { n: "3", label: "Extract", desc: "AI reads every page and identifies job ads" },
                  { n: "4", label: "Download", desc: "Get a structured Excel with all vacancies" },
                ].map((step) => (
                  <div key={step.n} className="flex gap-3 items-start">
                    <div className="w-5 h-5 rounded-full bg-primary/15 text-primary text-[10px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5">
                      {step.n}
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-foreground">{step.label}</p>
                      <p className="text-[11px] text-muted-foreground">{step.desc}</p>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Excel columns */}
            <Card className="border-card-border shadow-sm">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Excel columns</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-1">
                  {[
                    "Organization",
                    "Advertisement No.",
                    "Post Name(s)",
                    "No. of Posts",
                    "Qualifications",
                    "Eligibility",
                    "Age Limit",
                    "Pay Scale",
                    "Application Deadline",
                    "How to Apply",
                    "Selection Process",
                    "Website URL",
                    "EN Reference",
                    "Application Status ✓",
                    "Notes",
                  ].map((col) => (
                    <div key={col} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <div className="w-1 h-1 rounded-full bg-primary/50 flex-shrink-0" />
                      {col}
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-primary mt-2.5 font-medium">
                  + Application Status dropdown with validation
                </p>
              </CardContent>
            </Card>

            {/* Note */}
            <Card className="border-amber-400/30 bg-amber-50/50 dark:bg-amber-900/10 shadow-sm">
              <CardContent className="py-3 flex gap-2">
                <Info className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                  Processing a 36-page PDF takes ~2–4 minutes. Claude and Gemini
                  give the best results with PDF inputs.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>

        {/* Progress Panel */}
        {(appState === "uploading" || appState === "processing") && (
          <div ref={progressPanelRef}>
            <Card className="border-primary/30 shadow-md" data-testid="panel-progress">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Loader2 className="w-4 h-4 text-primary animate-spin" />
                    Extracting Job Notifications
                  </CardTitle>
                  {totalPages > 0 && (
                    <Badge variant="secondary" className="text-xs">
                      Page {currentPage} / {totalPages}
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span data-testid="text-status-msg">{statusMsg}</span>
                    <span data-testid="text-progress-pct">{progress}%</span>
                  </div>
                  <Progress value={progress} className="h-2" data-testid="progress-bar" />
                </div>

                {jobsFound > 0 && (
                  <div className="flex items-center gap-2 text-sm">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    <span className="font-medium text-foreground" data-testid="text-jobs-found">
                      {jobsFound} job notification{jobsFound !== 1 ? "s" : ""} found so far
                    </span>
                  </div>
                )}

                {pageErrors.length > 0 && (
                  <div className="rounded-md border border-amber-400/40 bg-amber-50/60 dark:bg-amber-900/10 p-3 space-y-1">
                    <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                      Some pages could not be read. Extraction continued with the rest.
                    </p>
                    {pageErrors.map((item, index) => (
                      <p key={index} className="text-[11px] text-muted-foreground">
                        Pages {item.pages.join(", ") || "?"}: {item.message}
                      </p>
                    ))}
                  </div>
                )}

                {liveJobs.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Recently extracted:</p>
                    <ScrollArea className="h-40 rounded-md border border-border">
                      <div className="p-2 space-y-1.5">
                        {[...liveJobs].reverse().slice(0, 20).map((j, i) => (
                          <div
                            key={i}
                            className="flex items-start gap-2 text-xs py-1.5 px-2 bg-muted/50 rounded"
                          >
                            <Building2 className="w-3 h-3 text-muted-foreground flex-shrink-0 mt-0.5" />
                            <div className="min-w-0 flex-1">
                              <p className="font-medium text-foreground truncate">{j.org}</p>
                              <p className="text-muted-foreground truncate">{j.post}</p>
                            </div>
                            {j.relevance && <RelevanceStars score={j.relevance} />}
                          </div>
                        ))}
                      </div>
                    </ScrollArea>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* Results Panel */}
        {appState === "completed" && results.length > 0 && (
          <div ref={progressPanelRef}>
            <Card className="border-emerald-500/30 shadow-md" data-testid="panel-results">
              <CardHeader className="pb-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <CardTitle className="text-base flex items-center gap-2">
                      <CheckCircle2 className="w-5 h-5 text-emerald-500" />
                      Extraction Complete
                    </CardTitle>
                    <CardDescription className="text-xs mt-1">
                      <span data-testid="text-total-results" className="font-medium text-foreground">
                        {results.length}
                      </span>{" "}
                      job notifications extracted
                      {fieldFilter && (
                        <> · filtered for <span className="text-primary font-medium">"{fieldFilter}"</span></>
                      )}
                    </CardDescription>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={reset}
                      data-testid="button-new-upload"
                      className="text-xs"
                    >
                      New Upload
                    </Button>
                    <Button
                      size="sm"
                      data-testid="button-download-excel"
                      className="text-xs font-semibold"
                      style={{ background: "hsl(var(--primary))" }}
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
                      <Download className="w-3.5 h-3.5 mr-1.5" />
                      Download Excel
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <Separator className="mb-4" />

                {/* Summary stats */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
                  {[
                    { label: "Total Jobs", value: results.length, icon: Briefcase },
                    {
                      label: "Organizations",
                      value: new Set(results.map((r) => r.organizationName)).size,
                      icon: Building2,
                    },
                    {
                      label: "With Deadline",
                      value: results.filter(
                        (r) => r.applicationDeadline && r.applicationDeadline !== "Not specified"
                      ).length,
                      icon: Calendar,
                    },
                    {
                      label: "Online Apply",
                      value: results.filter(
                        (r) =>
                          r.applicationMethod.toLowerCase().includes("online") ||
                          r.applicationMethod.toLowerCase().includes("www.")
                      ).length,
                      icon: CheckCircle2,
                    },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      className="bg-muted/50 rounded-lg p-3 text-center"
                    >
                      <stat.icon className="w-4 h-4 mx-auto text-primary mb-1" />
                      <p className="text-lg font-bold text-foreground">{stat.value}</p>
                      <p className="text-[11px] text-muted-foreground">{stat.label}</p>
                    </div>
                  ))}
                </div>

                {/* Preview table */}
                <div className="rounded-lg border border-border overflow-hidden">
                  <ScrollArea className="h-[480px]">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-primary hover:bg-primary">
                          <TableHead className="text-white font-semibold text-xs w-10">#</TableHead>
                          <TableHead className="text-white font-semibold text-xs min-w-[180px]">Organization</TableHead>
                          <TableHead className="text-white font-semibold text-xs min-w-[200px]">Post(s)</TableHead>
                          <TableHead className="text-white font-semibold text-xs min-w-[90px]">Posts</TableHead>
                          <TableHead className="text-white font-semibold text-xs min-w-[120px]">Deadline</TableHead>
                          <TableHead className="text-white font-semibold text-xs min-w-[120px]">Pay Scale</TableHead>
                          {fieldFilter && (
                            <TableHead className="text-white font-semibold text-xs w-24">Relevance</TableHead>
                          )}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {results.map((job, idx) => (
                          <TableRow
                            key={idx}
                            data-testid={`row-job-${idx}`}
                            className={idx % 2 === 0 ? "bg-background" : "bg-muted/30"}
                          >
                            <TableCell className="text-xs text-muted-foreground font-mono">{job.sno}</TableCell>
                            <TableCell className="text-xs">
                              <div className="font-medium text-foreground leading-tight">
                                {job.organizationName}
                              </div>
                              {job.enReference && job.enReference !== "Not specified" && (
                                <div className="text-[10px] text-muted-foreground mt-0.5">{job.enReference}</div>
                              )}
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="text-foreground leading-tight">{job.postName}</div>
                              {job.advertisementNo && job.advertisementNo !== "Not specified" && (
                                <div className="text-[10px] text-muted-foreground mt-0.5">{job.advertisementNo}</div>
                              )}
                            </TableCell>
                            <TableCell className="text-xs">
                              <Badge variant="secondary" className="text-[10px] font-mono">
                                {job.numberOfPosts}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              <div className="flex items-center gap-1">
                                <Calendar className="w-3 h-3 flex-shrink-0" />
                                <span className="leading-tight">{job.applicationDeadline}</span>
                              </div>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground max-w-[140px] truncate">
                              {job.payScale}
                            </TableCell>
                            {fieldFilter && (
                              <TableCell>
                                <RelevanceStars score={job.relevanceScore} />
                              </TableCell>
                            )}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </ScrollArea>
                </div>
                {pageErrors.length > 0 && (
                  <div className="rounded-md border border-amber-400/40 bg-amber-50/60 dark:bg-amber-900/10 p-3 mt-4 space-y-1">
                    <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                      {pageErrors.length} page batch{pageErrors.length === 1 ? "" : "es"} failed. Review the Excel file against the original PDF.
                    </p>
                    {pageErrors.map((item, index) => (
                      <p key={index} className="text-[11px] text-muted-foreground">
                        Pages {item.pages.join(", ") || "?"}: {item.message}
                      </p>
                    ))}
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground mt-2 text-right">
                  Download the Excel file for full details including qualifications, eligibility, application method, and status tracker.
                </p>
              </CardContent>
            </Card>
          </div>
        )}

        {appState === "completed" && results.length === 0 && (
          <Card className="border-amber-400/40 bg-amber-50/50 dark:bg-amber-900/10">
            <CardContent className="py-6 text-center">
              <AlertCircle className="w-8 h-8 mx-auto text-amber-500 mb-2" />
              <p className="text-sm font-medium text-foreground">No job notifications found</p>
              <p className="text-xs text-muted-foreground mt-1">
                The PDF may not be an Employment News issue, or the AI couldn't parse the content.
                Try a different provider.
              </p>
              <Button variant="ghost" size="sm" className="mt-3 text-xs" onClick={reset}>
                Try again
              </Button>
            </CardContent>
          </Card>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t mt-16 py-6">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 text-center">
          <p className="text-[11px] text-muted-foreground">
            Employment News Parser · Not affiliated with the Government of India ·
            Your API key is sent to this server for the current job and is not stored afterward
          </p>
        </div>
      </footer>
    </div>
  );
}
