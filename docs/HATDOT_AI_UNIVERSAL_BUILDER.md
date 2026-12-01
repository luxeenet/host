# HatDot — AI-Powered Universal Builder & Deployment Intelligence Engine

**Platform:** HatDot by Luxeenet  
**Architecture:** Deterministic Universal Builder + Pluggable Multi-Provider AI Intelligence

---

## 1. Existing Architecture & Preserved Capabilities

HatDot's existing Universal Builder (`packages/server/src/utils/builders/` and `packages/server/src/services/app-detector.ts`) already provides:
- Deterministic framework & runtime resolution (`runtime-catalog.ts`, `runtime-resolver.ts`)
- Declarative `hatdot.yaml` / `hatdot.yml` configuration (`hatdot-config.ts`)
- Deterministic `DeploymentPlan` (`deployment-plan.ts`)
- Multi-builder execution (`railpack.ts`, `nixpacks.ts`, `docker-file.ts`, `static.ts`, `compose.ts`, `paketo.ts`, `heroku.ts`)
- Host validation, Traefik routing, Docker Swarm deployment, live URL verification, and rollback (`application.ts`)

All existing customer applications, deployments, environment variables, domains, volumes, and rollback history are preserved 100%.

---

## 2. New AI Intelligence Components

### Multi-Provider AI Intelligence (`packages/server/src/services/ai-intelligence/`)
- **`types.ts`**: Provider types (`deepseek`, `openai`, `gemini`, `anthropic`, `openai_compatible`), 11 AI task keys (`project_discovery`, `framework_detection`, `deployment_planning`, `dependency_analysis`, `monorepo_analysis`, `build_failure_diagnosis`, `runtime_diagnosis`, `port_analysis`, `config_generation`, `recovery`, `documentation`), and intelligence levels (`off`, `assist`, `plan`, `recover`, `full`).
- **`adapters.ts`**: Official HTTP adapters for **DeepSeek** (`https://api.deepseek.com`), **OpenAI**, **Google Gemini**, **Anthropic Claude**, and **OpenAI-Compatible** endpoints, with timeouts, token usage tracking, and cost estimation.
- **`secret-redactor.ts`**: Redacts API keys, database URLs, JWTs, private keys, and sensitive `KEY=VALUE` lines before any prompt leaves HatDot or is logged.
- **`manager.ts`**: AES-256-GCM encrypted API key storage (`ai_provider`), task-to-model routing (`ai_task_route`), monthly budget & token caps, in-memory request deduplication cache, bounded retries, automatic fallback across enabled providers, and `ai_request_log` auditing.

### Deep Project Discovery, Planning & Recovery
- **`project-discovery.ts`** (`discoverRepositoryArchitecture`): Scans root & subdirectories, lockfiles, manifests (`package.json`, `pyproject.toml`, `requirements.txt`, `composer.json`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `*.csproj`, `Dockerfile`, `docker-compose.yml`), bots (`telegraf`, `grammy`, `discord.js`, `python-telegram-bot`, `baileys`), workers (`bullmq`, `celery`), cron jobs (`node-cron`), env references, and lockfile conflicts. Distinguishes `confirmed`, `strong_inference`, and `uncertain` findings.
- **`ai-planner.ts`** (`generateValidatedAiDeploymentPlan`): Produces Zod-validated `AiDeploymentPlan` with dependency-ordered `deploymentOrder` (shared → backend → worker/bot → frontend) and rejects unsafe shell patterns (`rm -rf /`, `curl | sh`, `docker.sock`, path traversal `..`).
- **`recovery-engine.ts`** (`diagnoseAndPlanRecovery`): Diagnoses failed build/runtime logs and emits policy-bounded overrides (`isRecoveryActionPolicyAllowed`) enforcing `maxRecoveryAttempts` and forbidding shell metacharacters (`;`, `&&`, `|`, `` ` ``, `$`).
- **`orchestrator.ts`**: Non-blocking hooks integrated into `application.ts` (`deployApplication`) + `builder_analysis_run` persistence.

---

## 3. Admin & Customer Interfaces

- **Admin Dashboard → AI Intelligence** (`/admin/ai`, `pages/admin/ai.tsx`): Manage DeepSeek/OpenAI/Gemini/Claude providers, encrypted API keys, connectivity tests, task-to-model routing, global AI mode, monthly USD budget, max recovery attempts, and usage/cost audit logs.
- **Customer Deployment Intelligence Card** (`components/dashboard/application/ai-deployment-intelligence.tsx`): On-demand repository analysis, component breakdown, and failure diagnosis.

---

## 4. Security & Isolation Guarantees

1. AI provider API keys are encrypted at rest via `encryptValue` (AES-256-GCM) and never returned to frontend or customer endpoints.
2. All prompts and logs pass through `redactSecretsFromText`.
3. AI never executes arbitrary commands on the host; recovery actions are strictly schema-validated and policy-checked.
4. Deterministic builder & deployment execution never fail if AI is disabled, over budget, or unreachable.

---

## 5. Implementation & Verification Checklist

- [x] Audit existing HatDot Universal Builder (`app-detector.ts`, `deployment-plan.ts`, `application.ts`)
- [x] Additive DB migration (`0210_hatdot_ai_universal_builder.sql`: `ai_provider`, `ai_task_route`, `ai_request_log`, `builder_analysis_run`)
- [x] Multi-provider AI adapters (DeepSeek default, OpenAI, Gemini, Anthropic Claude, OpenAI-Compatible)
- [x] Task routing, bounded retry, fallback chain, budget & token limits, secret redaction
- [x] Deep Project Discovery Engine (24+ project types including monorepos, workers, bots, cron)
- [x] Strict Zod-validated AI Deployment Planner & Policy-Bounded Failure Recovery Engine
- [x] Non-blocking integration in `application.ts` + `aiIntelligenceRouter`
- [x] Admin UI (`/admin/ai`) & Customer UI (`AiDeploymentIntelligenceCard`)
- [x] 24-fixture automated test suite (`__test__/builders/ai-universal-builder.test.ts`)
- [x] TypeScript typecheck (`tsc --noEmit`) & `@dokploy/server` build verification

