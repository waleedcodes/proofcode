# Change Log

All notable changes to the "proofcode" extension will be documented in this file.

## [1.0.2] - 2026-12-07

### 🚀 Built for Vibe Coders & Redesigned Studio UI
- **Interactive AI Vibe Check Sidebar (`AI Guard`)**:
  - New Activity Bar webview panel showing live verification verdict, score ring, `● Live Guard` status, and Top 5 prioritized issues with 1-click **`⚡ Fix`**, **`✨ AI`**, and direct `file:line` navigation.
  - Scan any scope directly: **Verify Diff**, **Audit Active File**, **Audit Full Project**, or **Run Live Tests**.
- **One-Click "Copy AI Fix Prompt" Workflow**:
  - Generates surgical, context-rich fix prompts containing exact files/lines, compiler failures, failing tests, code snippets, and affected downstream callers ready to paste into Cursor, Antigravity, Claude Code, or Copilot Chat.
  - Added per-issue **`✨ Fix with AI`** buttons, CodeLens actions, and **`✨ Write Missing Tests (AI)`** prompts for untested callers.
- **Real Live Editor Compiler Diagnostics & Honest Status**:
  - Removed misleading `PASS ('Ready')` defaults when live checks haven't run (`SKIPPED` instead).
  - Reads live IDE TypeScript & ESLint diagnostics (`PC-TSC-001`) directly from `vscode.languages.getDiagnostics()` in real time.
- **Live Disk & Diagnostic Watchers**:
  - Added debounced file-system (`**/*.{ts,tsx,js,jsx,mjs,cjs}`) and diagnostic change watchers so ProofCode auto-refreshes when AI agents edit files directly on disk.
- **Redesigned Verification Studio UI**:
  - Uncluttered header, responsive split-pane hero card, transparent score deduction chips, inline Before/After auto-fix diff previews, triage filter pills, and 1-click **`🔕 Ignore`** rule suppression into `.proofcode/config.json`.
- **New AI Reliability & Vibe-Coding Detectors**:
  - **`PC-IMPORT-002`**: Detects broken local relative (`./`, `../`) and `tsconfig.json` alias (`@/`, `~/`) imports.
  - **`PC-STUB-001` / `PC-STUB-002`**: Detects AI omission markers (`// ... existing code ...`) and unwired empty JSX event handlers (`onClick={() => {}}`).
  - **`PC-QUAL-001`**: Detects and auto-removes leftover `debugger;` statements.
  - **`PC-ENV-002`**: Warns on hardcoded `http://localhost:...` / `127.0.0.1` URLs in `fetch` and `axios` calls.

## [1.0.1] - 2026-11-24
- Eliminated `PC-REL-006` false positives on properly `await`ed Prisma/async calls inside NestJS services; scoped `PC-REL-006` strictly to floating unawaited promises and unhandled event/timer callbacks.
- Fixed NestJS Dependency Injection & class method caller resolution across controllers and monorepo `tsconfig.json` path aliases.

## [1.1.0] - 2026-11-20

### 🖥️ Interactive Terminal TUI Dashboard (`proofcode ui`)
- **Live Terminal Dashboard (`proofcode ui` & `proofcode dashboard`)**:
  - Interactive multi-tab ANSI/Unicode terminal dashboard with zero heavy external dependencies.
  - Live Health Score Bar gauge and change impact breakdown.
  - Interactive navigation ([1-4 / Tab]) across Overview, Risk Findings, Blast Radius Call Graph, and Auto-Fix.
  - Interactive item selection ([↑/↓]) with real-time evidence trace and remediation preview.
  - Hotkey **`r`** for instant live workspace re-verification.
  - Hotkey **`f`** for 1-click live auto-fixing directly from the terminal.
  - Graceful fallback for non-TTY / piped terminal environments.
- **Unauthenticated Next.js Server Action (`PC-ACTION-001`)**:
  - Automatically identifies `'use server'` files and inline function directives.
  - Flags Server Actions performing sensitive database queries and state mutations without user authentication or session verification (`auth()`, `getServerSession()`, `currentUser()`).
  - Added 1-click QuickFix in VS Code to insert session validation.
- **Server Secret / Module Leak in Client Components (`PC-LEAK-001`)**:
  - Flags private environment variable access in `'use client'` files (`process.env.VAR` not prefixed with `NEXT_PUBLIC_`).
  - Blocks server-only and database package imports (`@prisma/client`, `server-only`, `bcrypt`, `jsonwebtoken`, `better-sqlite3`, `pg`, `mysql2`) in client bundles.
  - Added deterministic automated fix in `proofcode fix` and VS Code QuickFix.
- **Missing Cache Revalidation in Server Action (`PC-ACTION-002`)**:
  - Detects mutating Server Actions that omit `revalidatePath()` or `revalidateTag()`, preventing stale UI router cache desyncs.
  - Added automated healing in `proofcode fix` and VS Code QuickFix.
- **Unvalidated Input / Mass Assignment in Server Action (`PC-ACTION-003`)**:
  - Detects raw client parameters passed directly into database updates without schema validation (e.g. Zod `safeParse`).

## [1.0.0] - 2026-11-13

### 🚀 Official 1.0.0 Production Release
The complete AI code change verification platform for VS Code, CI/CD, and CLI. Proves every AI edit, prevents contract drift, flags hallucinations, blocks breaking PRs, and safeguards repository integrity.

### AI Reliability & Anti-Hallucination Engine
- **Breaking Contract & Signature Drift (`PC-BREAK-001`)**:
  - Detects parameter count shifts on exported functions traced to downstream callers across workspace.
  - Detects incompatible parameter type changes.
  - Detects nullable return type widening (`null | undefined`) lacking caller null guards.
- **Unawaited Promise Trap (`PC-REL-008`)**:
  - Detects async calls evaluated inside `if (...)` and boolean conditionals without `await` (which are always truthy in JS, causing silent logic and authorization bypasses).
  - Implemented local function AST classifier and synchronous method matrix (`Set.has`, `Array.isArray`, `ts.is*`) to ensure zero false positives.
- **Dangerous Type Assertion Bypass (`PC-TYPE-001`)**:
  - Detects `as any`, `<any>`, and `@ts-ignore` / `@ts-nocheck` suppression directives introduced by AI to silence compiler diagnostics.
- **Phantom / Hallucinated Package Imports (`PC-IMPORT-001`)**:
  - Validates all third-party imports against root `package.json` dependencies to prevent runtime module resolution crashes.
- **Direct State Mutation Guard (`PC-MUT-001`)**:
  - Flags direct array/object mutations (`.push()`, `.splice()`) on state variables or inside setter callbacks (`setTodos(prev => { prev.push() })`), preventing silent React reactivity bugs.
- **Unchecked Environment Variable Guard (`PC-ENV-001`)**:
  - Detects non-null asserted environment variables (`process.env.VAR!`) lacking runtime fallbacks or startup guards.
- **Silent Security Field Drop (`PC-DATA-002`)**:
  - Detects when an AI refactor accidentally omits critical payload fields (`tenantId`, `userId`, `updatedAt`).
- **Incomplete AI Stubs & Placeholders (`PC-STUB-001`)**:
  - Flags `throw new Error("TODO: implement")` and placeholder stubs in production code paths.
- **Silent Error Swallowing in Catch Blocks (`PC-REL-009`)**:
  - Flags empty catch clauses and bare returns concealing runtime errors from telemetry.
- **AI Test Weakening Guard (`PC-TEST-001`)**:
  - Flags Git diffs that delete or weaken assertions in test files.
- **Scope Creep & Sensitive File Guard (`PC-SCOPE-001`)**:
  - Alerts when changes touch sensitive root configs (`.env`, `package.json`, `tsconfig.json`).

### Git & CI/CD Automation
- **Automated Git Pre-Commit Hook**:
  - Added `proofcode install-hook` and `proofcode uninstall-hook` for instantaneous (<1s) staged diff verification before commits.
- **One-Command CI/CD Setup**:
  - Added `proofcode init-ci` to automatically drop a production-ready `.github/workflows/proofcode.yml` into any repository.
  - Posts and updates an idempotent PR comment with verification results and blocks merging if critical risks are detected.
- **PR Summary & Markdown Export**:
  - Added `proofcode pr-summary` and `-o, --output <file>` for CI workflows.

### Targeted Live Test Execution
- **Targeted Test Runner**:
  - Autodetects Vitest, Jest, and Mocha.
  - Slices test execution to only tests covering touched symbols in <1s.
  - ANSI-stripped error log sanitizer and expandable stack trace viewer in the dashboard.

### Dashboard & Quick-Fix Upgrades
- **In-Webview 1-Click Quick Fixes**:
  - Direct `⚡ Quick Fix` buttons inside the Webview Dashboard for `as any`, `@ts-ignore`, unhandled promises, and phantom imports.
- **Toolbar PR Summary Copy**:
  - One-click `📋 Copy PR Summary` button in dashboard header.

### Custom Project Configuration & Overrides
- **Multi-Source Config Loader**:
  - Supports `.proofcode/config.json`, `proofcode.config.json`, and `package.json#proofcode`.
  - Configurable `thresholds` (`minScore`, `blockOnHighRisk`), glob `ignore` patterns, and per-rule severity overrides (`"off"`, `"warn"`, `"error"`, `"HIGH"`, `"MEDIUM"`, `"LOW"`).
  - CLI scaffolding command `proofcode init-config` to quickly set up project configuration.

### Interactive Demo Suite Upgrades
- **Live AI Failure Showcase (`npm run demo`)**:
  - Next.js sample repository in `examples/demo-app/` upgraded with live realistic AI failure scenarios:
    - Breaking contract drift across API route and services (`PC-BREAK-001`).
    - Unawaited promise in conditional permission check (`PC-REL-008`).
    - Dangerous `as any` type suppression bypass (`PC-TYPE-001`).
    - Direct state mutation via `.push()` (`PC-MUT-001`).
    - Non-null asserted unvalidated environment variable `process.env.DATABASE_URL!` (`PC-ENV-001`).
    - Hallucinated NPM package import `ai-fast-crypto-utils` (`PC-IMPORT-001`).
    - Architectural rule violations in `.proofcode/rules.md`.

### One-Command Auto-Fix Engine (`proofcode fix`)
- **Automated Code Healing**:
  - Automatically heals safe AI coding mistakes across your Git diff without breaking index line shifts:
    - `PC-REL-008`: Inserts missing `await` before asynchronous calls inside conditional statements (`if`, `while`, ternary).
    - `PC-ENV-001`: Replaces unsafe non-null asserted environment variables (`process.env.VAR!`) with safe fallback defaults (`|| ''`).
    - `PC-TYPE-001`: Converts unsafe `as any` into `as unknown` and removes compiler suppression directives (`@ts-ignore`).
    - `PC-REL-009`: Adds proper error telemetry and logging inside empty or swallowed catch blocks.
    - `PC-REL-006`: Wraps unhandled asynchronous operations in safe try/catch blocks.
    - `PC-IMPORT-001`: Removes uninstalled / phantom dependency imports hallucinated by AI tools.
    - `PC-MUT-001`: Replaces direct array mutations (`.push()`) with immutable array spread assignments.
- **CLI & Webview Integration**:
  - Added CLI command `proofcode fix [dir]` with `--dry-run`, `--staged`, and `--rule <id>` options.
  - Added `🛠️ Auto-Fix All` button directly to the Webview Dashboard header toolbar.
  - Added VS Code command `proofcode.fixAll` to Command Palette.

### Core Engine & Architecture
- **Dependency Graph & Blast Radius Analysis**:
  - AST-based workspace symbol call graph tracking direct and transitive callers, untested callers, and API routes.
- **Architectural Policy Enforcement**:
  - Markdown-driven policy rules in `.proofcode/rules.md`.
- **Test Coverage**:
  - Expanded test suite to **86 passing tests across 19 test files** (100% passing).
- **Bundle Optimization**:
  - Production VS Code extension bundle maintained at **~68 KB**.
