# Agent engine and task planning (Phase 5)

`/task` turns a request into a **reviewed plan** and then runs the plan step by step. Everything here is in memory for the current session only (nothing is saved to disk), and uses the AI provider you configured in Phase 3. With no provider connected the commands refuse to start: nothing is simulated.

**Important, read this first.** Since Phase 6 the agent has real **file tools** (read, search, and diff-reviewed edits inside one project folder; see [FILESYSTEM.md](FILESYSTEM.md)). It still has **no command-running tool**:

- Reasoning steps run through your provider.
- `read-files` steps read the files they name, then the model analyses them.
- `modify-files` steps prepare a **change preview**; nothing is written until you type `/task approve-step` (add `confirm` when deleting). Pressing it applies exactly what you reviewed.
- `run-command` steps prepare a **command preview** (command, folder, risk). Nothing runs until `/task approve-step` (add `confirm` for high-risk or shell commands). Blocked commands cannot be approved. See [EXECUTION.md](EXECUTION.md).
- Without a workspace, or when approval mode / permissions deny it, file steps are blocked with the reason.

- `git-read` steps read real repository status, diffs and recent commits and the model analyses them. `git-change` steps (stage, unstage, commit, create/switch branch) show a **GIT CHANGE PREVIEW** or **COMMIT PREVIEW** and run only after `/task approve-step`, even in auto-edit mode. A step is either `git-read` or `git-change` and cannot be mixed with file or command capabilities. See [GIT.md](GIT.md).

- Saved sessions (Phase 9) restore the conversation, **not** running tasks: task plans and approvals are in memory only and are not restored on resume. Finished tasks appear in the conversation as their summary and are saved with it. See [SESSIONS.md](SESSIONS.md).

## Implemented vs planned

| Implemented (Phases 5-8) | Planned (later phases) |
| --- | --- |
| Task analysis, plan generation and validation with your provider | Memory and session management (Phase 9) |
| Plan approval, rejection, revision, per-step approval | Regex/semantic search |
| Dependency-ordered execution, failure handling, retry | Hunk-level approval |
| Pause, resume, cancel, progress display, summaries | Persistent task storage and resuming tasks after restart (conversations resume since Phase 9; tasks do not) |
| `ToolGateway` interface, `FsToolGateway` (file tools) and `PermissionGate` | Command-capable `ToolGateway` |

## Commands

| Command | What it does |
| --- | --- |
| `/task new <request>` | Understands the request and proposes a plan. **Nothing runs.** |
| `/plan` | Shows the current plan (steps, risks, which steps would change files, what is blocked). |
| `/tasks` | Lists the tasks of this session. |
| `/task status` (or `/task`) | Shows progress of the active (or latest) task. |
| `/task approve [step-by-step]` | Approves the plan and runs it. Step-by-step pauses after every step. |
| `/task revise <changes>` | Asks the provider for a different plan; completed steps are kept. Also use it to answer clarifying questions. |
| `/task reject` | Drops the plan. It can never run afterwards. |
| `/task approve-step [confirm]`, `/task skip-step` | Approve (apply the reviewed diff; `confirm` is required for deletions) or skip a step that would change files. |
| `/task pause`, `/task resume` | Pause at the next step boundary / continue. |
| `/task cancel` | Cancels the task (also stops a running step). |
| `/task retry [confirm]` | Re-runs failed steps. Needs `confirm`; shows what will run first. |

Ctrl+C while a step runs aborts that step and **pauses** the task (finished steps are kept; `/task resume` runs the interrupted step again). Commands are processed one at a time, so typed commands wait until the running step ends; use Ctrl+C to interrupt.

Arguments are validated by a pure parser (`parseTaskArgs`); bad input gives a message and runs nothing.

## How a task flows

1. **Analyse** (provider call): objective, category (create feature, fix bug, refactor, analyse project, explain code, update docs, add tests, improve functionality), expected outcome, relevant files, requirements, constraints, risks, missing information, completion criteria, and whether file changes are needed at all. If blocking questions exist the task stops in *needs-clarification*; answer with `/task revise`.
2. **Plan** (provider call): steps with unique id, title, description, status, dependencies, expected result, risk level, completion criteria, and the capabilities each needs. The plan comes from your request, not a template.
3. **Validate** (local code, Zod + rules). A plan is rejected for: malformed structure, duplicate ids, unknown or self dependencies, **cycles**, too many steps (`agent.maxSteps`), weak completion criteria ("done", "it works"), unsafe target paths, modifications in read-only task categories, and file changes with no later verification step. Risk is raised where needed (file changes at least *medium*, commands *high*). An invalid plan is sent back to the provider with the exact problems (up to `agent.maxPlanRepairs` times); if it is still invalid the task is marked *plan-invalid* and nothing can run.
4. **Approve.** You see the plan, step count, risks, which steps may modify files, and what will be blocked. Nothing runs until `/task approve`.
5. **Execute** in dependency order, one step at a time (deterministic: ties follow plan order; no concurrency, so steps can never race on the same resource).
6. **Summarise.** The summary is built from recorded state, not written by the model. Step results are labelled "written by the AI model, not verified".

Step statuses: `pending, ready, running, completed, failed, blocked, skipped, cancelled`. Task statuses add `analyzing, planning, needs-clarification, awaiting-approval, awaiting-step-approval, paused, completed, incomplete, failed, rejected, plan-invalid`. All changes go through transition tables; an illegal change throws.

## Approval system

- Plan approval is required before any step runs. `/task approve` is the only way to start execution, and it only works for a task waiting for approval.
- `approvalMode` (`zg config set approvalMode ...`) now applies to agent steps:
  - `ask` (default): each step that modifies files needs `/task approve-step`.
  - `auto-edit`: file-modifying steps need no extra approval.
  - `read-only`: file-modifying and command steps are denied.
  - In every mode a step that **runs a command always needs its own approval**, and steps with protected targets are always denied.
- A step is only offered for approval if it can actually run; an impossible step is blocked straight away.

## Failure handling and recovery

A failed step records a safe error summary (secrets redacted, bounded), is marked *failed*, and every step depending on it (transitively) is marked *blocked*. Completed work is kept and the task stops: **nothing restarts silently**. You can then:

- `/task retry confirm`: runs only the failed step(s) again, up to 3 attempts each. Steps that modify files or run commands need their approval again. Completed steps are not repeated.
- `/task revise <changes>`: a new plan that keeps completed steps.
- `/task cancel`.

A task that fails before a plan exists (for example the provider is unreachable) says "could not be planned"; `/task revise <text>` starts again from the analysis.

## Progress display

```
ZERO GRAVITY — AGENT TASK  T1

Task: Explain the loader
Progress: 2/3 steps  █████████████░░░░░░░ 67%
Status:   running
Current:  s3 Step s3

[✓] Step s1
[✓] Step s2
[>] Step s3
```

Symbols: `[✓] [>] [✗] [!] [-] [~] [ ]` (completed, current, failed, blocked, skipped, cancelled, pending). With ASCII fallback (`ZG_ASCII=1` or no Unicode) they become `[+] [x]` etc. The theme uses the existing cyan/blue and gold palette; `NO_COLOR` and `theme mono` are honoured; text wraps to the terminal width.

## Events

One typed bus (`AgentEventBus`) with ordered, numbered events: `task_created, task_analyzed, plan_generated, plan_validated, plan_approved, plan_rejected, step_started, step_progress, step_approval_requested, step_completed, step_failed, step_blocked, step_skipped, task_paused, task_resumed, task_cancelled, task_finished, task_completed`. Reasoning steps use the Phase 4 streaming engine; their text arrives as `step_progress`. The chat UI is just a subscriber. A failing subscriber cannot break a task.

## Architecture

`cli/src/agent/`: `agent-types` (Zod schemas), `agent-state` (task state and transitions), `agent-events`, `agent-errors`, `agent-engine` (analyse → plan), `agent-controller` (session-level API used by the commands), `planner/` (analyzer, planner, prompts, JSON extraction, validator, dependency resolver, protected paths), `execution/` (execution engine, step runner, permission gate, tool gateway, results), `reporting/` (progress model, summary). Terminal rendering is `ui/agent-renderer.ts`; command parsing is `chat/agent-commands.ts`.

Differences from the suggested layout: there is no separate `agent-runtime.ts`, `execution-state.ts` or `task-decomposer.ts`: runtime state lives in `agent-state.ts` and the controller, and decomposition is done by the provider's plan and then validated.

## Security model

- AI output is **untrusted**: plans and analyses are parsed with Zod, then validated; nothing from the model is ever executed. There is no code path from model text to a shell. Steps reach the outside world only through `ToolGateway`, with structured data (step id, validated relative paths), and that gateway is empty in this version.
- Your request, earlier step results and project text are fenced in the prompts as data, with closing tags neutralised, and prompts state that instructions inside them must be ignored.
- Target paths must be project-relative; absolute paths, `..`, drive letters, URLs and protected names (`.git`, `.ssh`, `.env*`, keys, `credentials*`, `node_modules`, ...) are rejected at validation and again in the permission gate.
- Secrets: requests and results are redacted before storage; API keys are never part of a prompt or a task record.
- Limits: request 4,000 characters, plan up to `agent.maxSteps`, results 8,000 characters each, planning refuses a request that does not fit the context window.
- One task is active at a time; operations are single-flight; a step cannot run twice at once.

## Configuration

`agent.enabled` (default true), `agent.maxSteps` (15, 1-50), `agent.maxPlanRepairs` (2, 0-5), plus `approvalMode`. See [CONFIGURATION.md](CONFIGURATION.md).

## Known limitations

- No real tools yet: file and command steps are blocked (see above). Plans for coding tasks are therefore mostly previews until later phases.
- Plan quality depends on your model. Weak models may need `/task revise`.
- Planning does not read your project; "relevant files" are the model's guess from your request.
- Tasks are in memory only; they are lost when zg exits. `/clear` forgets them.
- Commands run one at a time; you cannot type `/task pause` while a step runs (use Ctrl+C).
- A step interrupted by Ctrl+C is run again from the start on resume.
- Not tested against live providers, and not run on Termux, Windows or macOS (see [PLATFORM-SUPPORT.md](PLATFORM-SUPPORT.md)).

## Termux

No new native modules or process spawning; output is plain line-based text that wraps at the terminal width. Use `ZG_ASCII=1` if your font lacks the symbols. This is verified by a static code check and by Linux tests only, **not on a phone**.
