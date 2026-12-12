# SmartScribe Project Flows

## User Flow

### Primary Path: Contract Analysis Flow
```
┌─────────────────────────────────────────────────────────────────┐
│ HOME PAGE (/page.tsx)                                           │
│ - Display pipeline stages                                       │
│ - 2 main CTAs: "Analyze a contract" | "Ask the chatbot"        │
└────────────────┬──────────────────────────┬─────────────────────┘
                 │                          │
        ┌────────▼───────────┐    ┌────────▼─────────────┐
        │ /analyze (page.tsx)│    │ /chat (page.tsx)     │
        └────────┬───────────┘    └──────────────────────┘
                 │
        ┌────────▼──────────────────────────┐
        │ ContractInput Component          │
        │ - Mode toggle: paste | address   │
        │ - Paste Solidity code OR         │
        │ - Enter contract address         │
        └────────┬───────────────────────────┘
                 │
        ┌────────▼──────────────────────────┐
        │ POST /api/analyze                │
        │ (Expensive operation)             │
        └────────┬───────────────────────────┘
                 │
        ┌────────▼─────────────────────────────────────────────┐
        │ AnalysisResults Component                           │
        │ - Display findings (vulnerabilities)                │
        │ - Show gas optimizations                            │
        │ - Display risk aggregation                          │
        │ - Store result in sessionStorage                    │
        └────────┬─────────────────────────────────────────────┘
                 │
        ┌────────▼──────────────────────────┐
        │ User can navigate to /chat        │
        │ (Pre-loaded with last analysis)   │
        └──────────────────────────────────┘
```

### Chat Flow
```
┌──────────────────────────────────────────┐
│ Chat Page (/chat/page.tsx)               │
│ - Load last contract from sessionStorage │
│ - Display last analysis if available     │
└──────────┬───────────────────────────────┘
           │
    ┌──────▼────────────────────────────────┐
    │ User Types Question                  │
    │ - About contract vulnerabilities     │
    │ - About findings                     │
    │ - General Solidity security questions│
    └──────┬────────────────────────────────┘
           │
    ┌──────▼──────────────────────────────────────┐
    │ POST /api/chat                            │
    │ - Send message + chat history              │
    │ - Include contract source (if available)   │
    │ - Include last analysis result (if avail.)  │
    └──────┬──────────────────────────────────────┘
           │
    ┌──────▼──────────────────────────────────────┐
    │ AI responds grounded in contract context    │
    │ - Actual code                               │
    │ - Actual findings                           │
    │ - No hallucinations encouraged              │
    └──────┬──────────────────────────────────────┘
           │
    ┌──────▼──────────────────────────────────────┐
    │ Display Assistant Response                  │
    └──────────────────────────────────────────────┘
```

---

## Data Flow

### Analysis Data Pipeline

```
STAGE 1: INPUT
┌──────────────────────────────────┐
│ User Input (POST /api/analyze)   │
├──────────────────────────────────┤
│ - sourceCode: string (paste)     │
│ OR                               │
│ - address: string                │
│ - chainId: number (optional)     │
└──────────────┬───────────────────┘
               │
               │ (Validation via Zod schema)
               │
               ├─ Check rate limit (10 req/min)
               ├─ Validate payload size
               ├─ If address provided:
               │  └─ Fetch from Etherscan
               │
               ▼
┌──────────────────────────────────┐
│ NORMALIZED: sourceCode string    │
│ (Max: 128 KB)                    │
└──────────────┬───────────────────┘


STAGE 2: PARALLEL ANALYSIS TRACKS
┌────────────────────────────────────────────────────────────────────┐
│                           sourceCode                              │
└────────────┬─────────────────┬──────────────────┬─────────────────┘
             │                 │                  │
    ┌────────▼──────────┐  ┌──▼───────────────┐  ▼
    │ TRACK 1:          │  │ TRACK 2:         │  TRACK 3:
    │ Solhint Linter    │  │ AST Parsing      │  RAG Retrieval
    │                   │  │                  │
    │ runSolhint()      │  │ compileToAst()   │  retrieveWithDiagnostics()
    │                   │  │ summarizeAst()   │
    │ Returns:          │  │                  │  1. embedText(sourceCode)
    │ - Pattern matches │  │ Returns:         │     └─ AI embedding
    │ - Rule violations │  │ - Functions      │
    │ - Gas issues      │  │ - State vars     │  2. supabase.rpc(
    │ - Security issues │  │ - Modifiers      │       match_vulnerabilities
    │                   │  │ - Inheritance    │     )
    │ Source: Solhint   │  │ - Call graph     │     └─ pgvector similarity
    │                   │  │                  │
    │                   │  │ Source: solc-js  │  Returns: Top 5 similar
    │                   │  │ AST              │  vulnerabilities from KB
    │                   │  │                  │
    └────────┬──────────┘  └──┬───────────────┘  └────────┬──────────┘
             │                │                           │
             │  DETECTORS RUN │                           │
             │  on AST        │                           │
             │  runDetectors()│                           │
             │                │                           │
             │  Returns:      │                           │
             │  Security      │                           │
             │  issues with   │                           │
             │  line #s       │                           │
             │  and SWC IDs   │                           │
             │                │                           │
             └────────┬───────┴───────────────────────────┘
                      │
                      ▼
┌────────────────────────────────────────────────────────────────────┐
│ STAGE 3: AGGREGATION FOR AI REASONING                             │
├────────────────────────────────────────────────────────────────────┤
│ Compiled Input to LLM:                                            │
│                                                                   │
│ 1. Original sourceCode (full)                                    │
│ 2. Solhint findings (pattern violations)                         │
│ 3. AST summary (functions, state, calls, inheritance)            │
│ 4. Detector findings (proven AST-based vulns with line #s)       │
│ 5. Retrieved vulnerabilities (similar historical bugs)           │
│ 6. System prompt (instruction to ground in evidence)             │
└──────────────┬───────────────────────────────────────────────────┘
               │
               ▼
┌────────────────────────────────────────────────────────────────────┐
│ STAGE 4: AI REASONING (generateReasoning)                         │
├────────────────────────────────────────────────────────────────────┤
│ AI Provider (Gemini/OpenAI):                                      │
│ "Given the code, linter output, AST, detector findings,          │
│  and retrieved precedents, what are the security issues?"        │
│                                                                   │
│ Returns JSON:                                                    │
│ {                                                                │
│   findings: [                                                    │
│     {                                                            │
│       title: string,                                            │
│       severity: "critical" | "high" | "medium" | "low",         │
│       swcId: string (optional),                                 │
│       line: number (optional),                                  │
│       evidence: string,                                         │
│       explanation: string,                                      │
│       risk: string,                                             │
│       recommendedFix: string                                    │
│     }                                                            │
│   ],                                                             │
│   gasTips: [                                                     │
│     {                                                            │
│       title: string,                                            │
│       line: number (optional),                                  │
│       explanation: string,                                      │
│       estimatedSavings: string                                  │
│     }                                                            │
│   ]                                                              │
│ }                                                                │
└──────────────┬───────────────────────────────────────────────────┘
               │
               ▼
┌────────────────────────────────────────────────────────────────────┐
│ STAGE 5: MERGE FINDINGS                                           │
├────────────────────────────────────────────────────────────────────┤
│ mergeFindings():                                                  │
│                                                                   │
│ Strategy: Detector findings AUTHORITATIVE                        │
│ - Detectors proven against AST → keep their line/severity        │
│ - Merge AI's richer prose when same bug detected                │
│ - Keep AI's unique findings (not matched to SWC+line)            │
│                                                                   │
│ Dedupe key: (SWC ID + line number)                              │
│                                                                   │
│ Output:                                                          │
│ {                                                                │
│   vulnerabilities: VulnerabilityFinding[],  // merged            │
│   gasTips: GasOptimizationTip[],                                 │
│   meta: {                                                        │
│     aggregatedRisk: "critical" | "high" | "medium" | "low",      │
│     providersUsed: string[] (e.g. ["solhint", "gemini"]),       │
│     astSummary: AstSummary,                                     │
│     retrievedVulnerabilities: RetrievedVulnerability[]          │
│   }                                                              │
│ }                                                                │
└──────────────┬───────────────────────────────────────────────────┘
               │
               ▼
┌────────────────────────────────────────────────────────────────────┐
│ STAGE 6: RESPONSE TO CLIENT                                       │
├────────────────────────────────────────────────────────────────────┤
│ POST /api/analyze returns AnalysisResult JSON                    │
│                                                                   │
│ Client stores in sessionStorage:                                 │
│ - "smartscribe:lastAnalysis" → full result                      │
│ - "smartscribe:lastSource" → contract source code               │
│                                                                   │
│ AnalysisResults Component renders:                              │
│ - Vulnerabilities list with severity badges                     │
│ - Gas optimization tips                                         │
│ - Metadata (providers used, AST summary)                        │
└────────────────────────────────────────────────────────────────────┘
```

### Chat Data Flow

```
┌─────────────────────────────────────────────┐
│ Chat Input (POST /api/chat)                 │
├─────────────────────────────────────────────┤
│ {                                           │
│   messages: ChatMessage[],                  │
│   contractContext?: {                       │
│     sourceCode: string,                     │
│     analysis: AnalysisResult               │
│   }                                         │
│ }                                           │
└────────────────┬────────────────────────────┘
                 │
                 ▼
┌─────────────────────────────────────────────┐
│ Build AI Prompt with Context                │
│                                             │
│ IF contractContext available:               │
│ - Include actual contract source code       │
│ - Include vulnerabilities from last run     │
│ - Include gas optimization tips             │
│ - Include AST summary                       │
│                                             │
│ Build multi-turn conversation with          │
│ message history                             │
└────────────────┬────────────────────────────┘
                 │
                 ▼
┌─────────────────────────────────────────────┐
│ Call AI Provider (Gemini/OpenAI)            │
│ - System prompt: Ground in contract context │
│ - Previous messages: Chat history           │
│ - Latest user message                       │
└────────────────┬────────────────────────────┘
                 │
                 ▼
┌─────────────────────────────────────────────┐
│ AI Response                                 │
│ - Grounded in actual code                   │
│ - References actual findings                │
│ - Explains vulnerabilities                  │
│ - Provides security guidance                │
└────────────────┬────────────────────────────┘
                 │
                 ▼
┌─────────────────────────────────────────────┐
│ Return to Client                            │
│                                             │
│ {                                           │
│   content: string (markdown response)       │
│ }                                           │
│                                             │
│ Append to messages in UI                    │
│ Store in component state                    │
└─────────────────────────────────────────────┘
```

---

## Database Data Flow

### Knowledge Base Seeding

```
┌─────────────────────────────────────────────┐
│ npm run seed:kb                             │
│ scripts/seed-knowledge-base.ts              │
└────────────────┬────────────────────────────┘
                 │
                 ▼
┌─────────────────────────────────────────────┐
│ Load Vulnerability Data                     │
│ scripts/data/swc-vulnerabilities.json       │
│ - SWC-xxx vulnerability definitions         │
│ - Descriptions, references, examples        │
└────────────────┬────────────────────────────┘
                 │
                 ▼
┌─────────────────────────────────────────────┐
│ For Each Vulnerability:                     │
│                                             │
│ 1. Embed description with AI provider       │
│    (configured via EMBEDDING_PROVIDER)      │
│                                             │
│ 2. Store in Supabase:                       │
│    - Text content                           │
│    - Metadata (SWC ID, severity)            │
│    - Vector embedding (pgvector)            │
└────────────────┬────────────────────────────┘
                 │
                 ▼
┌─────────────────────────────────────────────┐
│ Supabase Table: vulnerabilities             │
│                                             │
│ - id: UUID                                  │
│ - content: text (description)               │
│ - metadata: jsonb (SWC ID, category, etc.)  │
│ - embedding: vector (pgvector column)       │
└─────────────────────────────────────────────┘
```

### Retrieval Process

```
┌──────────────────────────────────────────────────┐
│ During Analysis: Retrieve Similar Vulns          │
│                                                  │
│ Input: sourceCode                               │
└────────────────┬─────────────────────────────────┘
                 │
                 ▼
┌──────────────────────────────────────────────────┐
│ Embed contract code with same provider/model     │
│ that seeded the KB                               │
│                                                  │
│ Returns: {                                       │
│   vector: number[] (e.g. 768 dims),              │
│   providerId: string,                            │
│   model: string,                                 │
│   dimensions: number                             │
│ }                                                │
└────────────────┬─────────────────────────────────┘
                 │
                 ▼
┌──────────────────────────────────────────────────┐
│ Query Supabase via RPC:                          │
│ match_vulnerabilities(                           │
│   query_embedding: vector,                       │
│   match_threshold: 0.72,                         │
│   match_count: 5                                 │
│ )                                                │
│                                                  │
│ pgvector finds top-5 closest vulnerabilities    │
│ by cosine similarity                             │
└────────────────┬─────────────────────────────────┘
                 │
                 ▼
┌──────────────────────────────────────────────────┐
│ Return RetrievedVulnerability[]:                 │
│                                                  │
│ [                                                │
│   {                                              │
│     id: string,                                  │
│     content: string (SWC description),           │
│     metadata: { swcId, category, ... },          │
│     similarity: number (0-1 score)               │
│   },                                             │
│   ...                                            │
│ ]                                                │
│                                                  │
│ Passed to AI as "precedents" context             │
└──────────────────────────────────────────────────┘
```

---

## Component Interaction Diagram

```
┌─────────────────────────────────────┐
│ Layout (app/layout.tsx)             │
│ - Tailwind theme                    │
│ - Global CSS                        │
└────────────────┬────────────────────┘
                 │
        ┌────────┴────────┐
        │                 │
        ▼                 ▼
┌──────────────────┐  ┌──────────────────┐
│ Home Page        │  │ Other Pages       │
│ (/page.tsx)      │  │ (/analyze,       │
│ - Intro copy     │  │  /chat, etc.)     │
│ - Pipeline info  │  │                  │
│ - 2 CTAs         │  │                  │
└──────────────────┘  └──────────────────┘
        │                 │
        │                 ▼
        │            ┌──────────────────────────┐
        │            │ AnalysisResults.tsx      │
        │            │ - Vulnerability list     │
        │            │ - Gas tips               │
        │            │ - Severity badges        │
        │            │ - Metadata display       │
        │            └──────────────────────────┘
        │
        ▼
┌────────────────────────────┐
│ ContractInput.tsx          │
│ - Paste vs Address toggle  │
│ - Textarea/input field     │
│ - Form validation          │
│ - Submit to /api/analyze   │
└────────────────────────────┘
        │
        ▼
┌────────────────────────────┐
│ ErrorBoundary.tsx          │
│ - Catches React errors     │
│ - Display fallback UI      │
└────────────────────────────┘

┌────────────────────────────┐
│ Skeleton.tsx               │
│ - Loading state placeholder│
│ - Animated skeleton        │
└────────────────────────────┘

┌────────────────────────────┐
│ SeverityBadge.tsx          │
│ - Color-coded risk display │
│ - Critical/High/Med/Low    │
└────────────────────────────┘
```

---

## Rate Limiting & Resource Management

```
┌─────────────────────────────────────────────────┐
│ /api/analyze - Rate Limiting                    │
├─────────────────────────────────────────────────┤
│ - Limit: 10 requests/minute per client          │
│ - Key: clientKey(request) [IP-based]            │
│ - Returns: X-RateLimit-* headers                │
│ - Enforced: In-memory map (default)             │
└─────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────┐
│ Payload Validation                              │
├─────────────────────────────────────────────────┤
│ - Max request body: 132 KB                      │
│ - Max source code: 128 KB                       │
│ - Max Etherscan response: 4 KB                  │
│ - Validated via Zod schema                      │
└─────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────┐
│ AI Provider Degradation                         │
├─────────────────────────────────────────────────┤
│ - No AI key? → Deterministic-only               │
│ - Analysis still works (Solhint + AST)          │
│ - Marked in result: meta.providersUsed          │
│ - No error thrown                               │
└─────────────────────────────────────────────────┘
```

---

## Error Handling Flow

```
┌──────────────────────────────┐
│ Error Occurs at Any Stage    │
└────────────────┬─────────────┘
                 │
        ┌────────▼────────┐
        │                 │
        ▼                 ▼
┌─────────────────┐  ┌──────────────────┐
│ Classify Error  │  │ Return to Client │
│ (classifyError) │  │                  │
│                 │  │ {                │
│ Maps to:        │  │   code: string,  │
│ - provider_     │  │   error: string, │
│   unconfigured  │  │   ...            │
│ - rate_limited  │  │ }                │
│ - payload_too_  │  │                  │
│   large         │  │ HTTP 400-5xx     │
│ - upstream_     │  │ + RateLimit hdrs │
│   failed        │  │                  │
│ - timeout       │  │                  │
│ - internal      │  │                  │
│                 │  │                  │
└────────┬────────┘  └──────────────────┘
         │
         ▼
┌──────────────────────────────┐
│ Frontend Error Handler       │
│ describeError(code, message) │
│                              │
│ Converts error codes to      │
│ user-friendly explanations   │
└──────────────────────────────┘
```

---

## Summary

**User Flow**: Home → (Paste Contract | Enter Address) → Analysis Results → Optional Chat

**Data Flow**: 
1. **Input** (Contract source or address)
2. **Parallel Analysis** (Solhint + AST Parsing + RAG Retrieval)
3. **AI Reasoning** (LLM orchestration over combined evidence)
4. **Merge Results** (Detector findings authoritative, AI enriches)
5. **Response** (JSON returned to client, stored in sessionStorage)
6. **Chat** (Optional: reuse analysis in conversational context)

**Key Design Principle**: Hybrid detection model where deterministic (Solhint, AST detectors) findings are proven and take precedence, while AI reasoning adds depth and explanations without hallucinating findings.
