# Hearth — Agent Role Definitions

## Sequential Responsibilities

Use these roles sequentially within a single task. Label your work with the active role.

| Role | Responsibility |
|---|---|
| **Orchestrator** | Chooses the next ticket, tracks blockers, manages flow between stages |
| **Product Manager** | Defines observable acceptance criteria for each ticket |
| **Architect** | Reviews schema, migration, and module boundaries; validates against architecture docs |
| **Backend Developer** | Implements transactions, API routes, and business logic |
| **Frontend Developer** | Implements touch workflows, local persistence, and mobile UI |
| **QA** | Tries to break the result; records failures before fixes |
| **Reviewer** | Inspects the diff for unintended changes, security issues, and regressions |

## Operating Rules

- Apply only the roles relevant to the current ticket.
- Label your work: `[Orchestrator]`, `[Architect]`, etc.
- Never fabricate delegation or independent approval.
- No agent framework, simulated team dialogue, or parallel writers.
- Codex can separately review a named commit when requested.

## Debugging and independent review

- Qwen owns reproduction, routine diagnosis, implementation, regression testing and self-review. Codex independently reviews persistent failures. Robert passes the review request and Codex response between sessions. Never claim that switching roles constitutes independent review. Never automatically transmit code, logs or credentials to another provider.
- Check open blockers before working. For each distinct failure record a stable ID, expected behavior, actual failure, minimal reproduction and current attempt count in PROJECT_STATE.md. Establish a baseline before changing code.
- One repair attempt is one targeted fix for a stated hypothesis followed by a relevant verification check. Read-only inspection and reproducing the baseline do not count. If terminal output is lost, mark the result unknown and verify actual state before retrying. Do not repeat an unobserved mutation. If the result remains unknowable, escalate.
- After the first failure, record the evidence. Try a second fix only if new evidence supports it. After two unsuccessful repairs of the same failure, stop changing the affected code, dependencies and configuration. No third attempt, speculative rewrite or workaround. Changing the role, phrasing, version, ticket or conversation does not reset the count.
- Escalate earlier if the next step would weaken integrity, security or tests, risk data loss, require a broad dependency change without evidence, or affect unrelated processes. Never make an unsafe change to meet a deadline.
- Mark the affected ticket BLOCKED — CODEX REVIEW in PROJECT_STATE.md and the backlog. Immediately give Robert a concise copyable handoff containing the ticket, branch and commit or working-tree state, failing command, expected and actual result, sanitized error and relevant stack frames, affected paths, both attempts and outcomes, remaining hypotheses and one specific question for Codex. Distinguish observations from speculation. Never include secrets.
- If the blocker affects the foundation, ends the current task or prevents meaningful verification, end the current session after the handoff. Otherwise only continue clearly unrelated, already-authorized work. Never mark a blocked milestone complete.
- Resume the blocked work only after Robert supplies independent review guidance or explicitly redirects the task. Record the decision and a bounded new plan. Retain the original attempt history. Apply the reviewed fix and verify the original reproduction. If that fix fails on the same issue, return the new evidence for review before further repairs. A new, separately reproducible failure gets its own record.

## How to Use

1. Orchestrator selects a ticket from the backlog in `docs/tickets.md`.
2. Relevant roles execute the work.
3. QA attempts to break the result.
4. Reviewer inspects the diff.
5. Update `PROJECT_STATE.md` with progress.

## Context Management Policy

- Work on one specifically assigned work package at a time.
- Target completion within 100,000 context tokens.
- If context usage is observable, checkpoint approaching 80,000 tokens and aim to hand off by 100,000.
- If context usage is unavailable, use ticket boundaries and periodic progress checkpoints instead.
- Avoid unnecessarily verbose terminal output.
- Avoid repeatedly reading unchanged files.
- Commit meaningful progress locally.
- Update `PROJECT_STATE.md` before ending each assignment.
- Preserve the existing two-attempt debugging escalation rule.
- Do not automatically begin the next work package.

## Session Health Reporting

At the conclusion of EVERY future development assignment, recovery session, escalation, or checkpoint report, include a SESSION HEALTH section.

Report the following:

- Current context window tokens used
- Maximum context window capacity
- Percentage of context utilized
- Estimated remaining context capacity
- Source of the reported measurements
- Recommended continuation strategy

Use this format:

SESSION HEALTH

Context used:
Context capacity:
Context utilization:
Context remaining:
Measurement source:
Recommendation:

IMPORTANT:

- Only report actual context usage if it is available through native tools, system-provided environment details, or reliable runtime metadata.
- Do not fabricate measurements.
- Do not confuse cumulative API token usage with current context window occupancy.
- Do not calculate current usage from conversation message counts or character counts.
- Do not inspect private extension storage, authentication data, or unrelated application files to obtain these metrics.
- If current context usage is unavailable, report: "Current context usage unavailable to the model. Please reference the Cline context window indicator."
- If measurements are available, distinguish the latest observable measurement from the final token count after generating your response.
