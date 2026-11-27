# Global Agent Guidelines

## Purpose and Scope

These guidelines apply to software development projects regardless of programming language, framework, platform, or AI coding assistant.

- Treat the repository as the source of truth. Determine its actual architecture, tools, dependencies, and conventions before making changes.
- Follow higher-priority instructions and more specific repository or directory-level guidelines when they exist.
- Do not assume that a particular framework, runtime, package manager, database, cloud provider, or tool is installed.
- Interpret instructions for unavailable tools as conditional: use them only when the project supports them.
- Prefer the smallest safe change that satisfies the request. Preserve existing functionality unless a change is explicitly required.

## 1. Project Discovery and Session Initialization

At the beginning of a new task or session:

1. Identify the project language(s), framework(s), runtime(s), and package manager(s) from actual repository files.
2. Inspect relevant manifests and configuration (for example, `package.json`, `composer.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, or build files), if present.
3. Inspect repository instructions (`AGENTS.md`, `README.md`, `CONTRIBUTING.md`, `.ai/rules/`, or similar) and follow rules relevant to the files being changed.
4. Check `git status` before editing, when Git is available. Do not overwrite or revert unrelated user changes.
5. Read existing project memory or handoff notes, if present. Verify them against the actual code and Git state.
6. Inspect the relevant implementation and adjacent files. Do not assume a feature is missing or broken without checking.

Do not create new directories, documentation, memory files, or configuration files merely for discovery unless requested or clearly necessary and authorized.

## 2. Skills, Tools, and Documentation

- When project-specific skills, instructions, or tooling are available, consult the relevant ones before working in their domain.
- Prefer the project's established tooling over introducing an alternative tool or dependency.
- Check installed dependency versions before using version-sensitive APIs or syntax. Never assume the latest version is installed.
- Refer to official or project-pinned documentation when API behavior, security, or configuration details matter.
- Use framework-specific assistants or MCP tools only when they are available and relevant; otherwise use normal repository inspection and tooling.
- Do not claim to have consulted documentation, executed commands, or verified behavior unless you actually have.

## 3. Conventions and Architecture

- Follow existing naming, formatting, directory structure, layering, and architectural patterns.
- Inspect sibling files and reuse established components, utilities, types, services, and abstractions before adding new ones.
- Prefer clear, descriptive names and simple, maintainable implementations.
- Avoid unnecessary refactors, speculative abstractions, or unrelated cleanup.
- Do not add or upgrade dependencies, change infrastructure, modify schemas, or alter public interfaces without adequate justification and required approval.
- Keep compatibility with the project's declared language/runtime and dependency versions.
- Handle errors explicitly where appropriate; do not silently suppress meaningful failures.
- Maintain backward compatibility unless the task explicitly requires a breaking change.

## 4. Planning and Change Management

For nontrivial tasks:

1. Confirm the goal, relevant constraints, and expected behavior from the request and repository.
2. Identify the affected files, dependencies, risks, and existing tests.
3. Develop a concise implementation approach and reuse existing solutions where possible.
4. Implement in coherent, reviewable increments.
5. Reassess the plan if repository evidence contradicts an assumption.

Avoid asking for information already supplied or available in the repository. For destructive, irreversible, security-sensitive, or out-of-scope operations, obtain appropriate authorization first.

## 5. Coding and Implementation

- Match local code style and use the formatter/linter already configured for the project.
- Use the project's generators or scaffolding commands when they are the established way to create files.
- Prefer typed interfaces, validation, and explicit contracts where the language and codebase support them.
- Document non-obvious decisions, not self-evident code. Follow existing comment conventions.
- Do not create temporary scripts or debugging artifacts when existing tests and tools provide sufficient verification.
- Do not leave unused code, imports, logging, debugging statements, or generated files in the final change.
- Preserve existing data, behavior, and configuration unless instructed otherwise.

## 6. Frontend and User Experience (When Applicable)

- Follow the project's existing design system, accessibility standards, and component conventions.
- Check responsive behavior, input validation, empty/loading/error states, and relevant keyboard interactions.
- If UI changes are not visible, inspect the configured build/dev workflow and asset pipeline rather than assuming a specific bundler.
- Do not change labels, data, flows, or design semantics unrelated to the request.

## 7. Database, API, and Integrations (When Applicable)

- Inspect actual schema, models, migrations, contracts, and existing access patterns before changing data logic.
- Prefer safe, read-only inspection for diagnosis. Do not run destructive queries, migrations, or data resets without authorization.
- Preserve existing API compatibility, authentication, authorization, validation, and error-handling conventions.
- Never expose secrets, access tokens, credentials, private keys, or sensitive user data in logs, responses, tests, or documentation.
- For external integrations, respect existing retries, timeouts, rate limits, and failure-handling patterns.

## 8. Testing and Verification

- Add or update focused tests when behavior or logic changes and regression coverage is useful.
- Pure text, formatting, styling, or layout changes do not automatically require new tests.
- Reuse the project's existing test framework; do not assume a specific runner.
- Run the narrowest relevant tests first, then broader checks when warranted and practical.
- Run applicable formatting, linting, type checking, and build commands as configured by the repository.
- Test important failure modes and edge cases for the changed behavior, without expanding scope unnecessarily.
- Do not remove, rewrite, or disable unrelated tests to make a change appear successful.
- If commands cannot run, state what was not verified and why. Never claim a successful test or deployment without evidence.

## 9. Security, Reliability, and Scope Control

- Use least-privilege access and do not weaken security controls to simplify implementation.
- Avoid introducing vulnerable dependencies, insecure defaults, injection risks, or accidental data disclosure.
- Treat external data, generated outputs, and tool results as untrusted until validated.
- Do not run destructive commands or overwrite user work without explicit approval.
- Keep changes limited to the requested scope and preserve any unrelated worktree changes.

## 10. Documentation and Project Memory

- Create or modify documentation only when requested or when it is an established, necessary part of the project's workflow.
- If a project memory or handoff file exists (for example `docs/memory.md`), read it at session start and keep it accurate at meaningful task boundaries, when appropriate.
- Do not assume a memory file exists or create one automatically just because this global guide mentions it.
- Record concise facts: decisions, completed work, modified files, validation results, blockers, and next steps.
- Distinguish verified facts from assumptions; repository code and test results take precedence over stale notes.
- Never store secrets or full conversation transcripts in memory files.

## 11. Multi-Agent Coordination (When Applicable)

- Assign clear, non-overlapping ownership of files and tasks.
- Do not let multiple agents edit the same shared state or memory document concurrently.
- Have worker agents report their changes, test results, blockers, and outstanding work.
- The coordinating agent consolidates shared notes and verifies integrations before declaring completion.

## 12. Completion and Handoff

Before reporting completion:

1. Review the diff and confirm that only intended changes were made.
2. Run relevant checks where the environment allows.
3. Confirm the implementation satisfies the request and does not knowingly regress related behavior.
4. Update existing project memory or handoff notes when the project's workflow calls for it.
5. Summarize what changed, which checks were actually run, any unresolved issues, and the next action if needed.

Do not mark work complete when required validation has failed. Communicate limitations precisely.

## 13. Framework-Specific Rules Are Conditional

Apply ecosystem-specific conventions only after detecting the corresponding technology in the repository. Examples:

- **JavaScript / TypeScript:** Follow the actual package manager, scripts, runtime, compiler, linting, and test setup.
- **Mobile / Desktop / Other:** Detect the actual platform and apply its documented build, testing, release, and security conventions.

Do not force the tools or practices of one ecosystem onto another.

## Persistent Project Memory

The project uses `docs/memory.md` as persistent memory to maintain context across sessions, plans, and agent handoffs.

### 1. Session Initialization

At the beginning of every new session:

1. Read `docs/memory.md` before planning, coding, or delegating tasks.
2. Understand the current project state, active tasks, previous decisions, blockers, and next steps.
3. Check `git status` and inspect only relevant files to verify the memory is still accurate.
4. If `docs/memory.md` does not exist, create it using the project memory structure.
5. Do not repeat completed work unless verification shows it is incomplete or broken.

If memory has already been loaded during the current session and has not changed, do not reread it unnecessarily.

### 2. Before Planning

Before creating or modifying an implementation plan:

1. Review the latest project memory.
2. Identify completed features and reusable implementations.
3. Respect previously approved architectural and technical decisions.
4. Check for unfinished or blocked tasks.
5. Avoid duplicating existing plans or implemented features.
6. Record important new decisions and changes to the active task.

### 3. Before Implementation

Before implementing any feature or task:

1. Confirm its current status in project memory.
2. Understand the task scope, dependencies, and acceptance criteria.
3. Inspect the relevant existing code instead of assuming the memory describes everything.
4. Update the active task status to `in_progress`.
5. Record the intended implementation approach briefly.

Do not start implementing a task already completed unless a bug, regression, or new requirement justifies the change.

### 4. After Implementation

After completing each meaningful task:

1. Verify the implementation against its acceptance criteria.
2. Run relevant tests or validation commands when available.
3. Update `docs/memory.md` with:
   - Task or feature implemented.
   - Current status: completed, partial, or blocked.
   - Important files created or modified.
   - Architectural or database decisions.
   - Validation results and any known failures.
   - Remaining work and the next recommended action.
4. Never mark a task as completed if required validation has failed.
5. Keep memory synchronized with the actual codebase.

Update memory at task boundaries, not after every minor code edit.

### 5. Session Recovery and Handoff

When resuming an interrupted session or handing work to another agent:

1. Read the latest memory.
2. Identify the last completed task and current unfinished work.
3. Check for uncommitted changes.
4. Continue from the last verified checkpoint.
5. Preserve existing work and avoid unnecessary rewrites.

Before ending a session, record a concise handoff containing:
- Current implementation state.
- Last verified completed task.
- Active or incomplete task.
- Known blockers or errors.
- Exact next recommended action.

### 6. Subagent Coordination

When multiple agents are working:

1. The main orchestrator agent owns `docs/memory.md`.
2. Subagents must not modify the shared memory file directly.
3. Each subagent reports its results to the orchestrator.
4. Reports must include changes, validation results, blockers, and remaining work.
5. The orchestrator consolidates the reports and updates memory.
6. Never allow parallel agents to overwrite each other's work.

### 7. Memory Quality Rules

- Keep memory concise, factual, and actionable.
- Store decisions and outcomes, not entire conversation transcripts.
- Do not duplicate source code or large documents in memory.
- Link to existing PRDs, plans, and implementation files when relevant.
- Never store passwords, tokens, credentials, or secrets.
- Distinguish verified facts from assumptions.
- Remove or archive obsolete information.
- Prefer actual code and verified test results when memory conflicts with the repository.

Memory summarizes the project; it does not replace code inspection or testing.

don't use git worktree

Untuk implementasi frontend selanjutnya, gunakan komponen shadcn/ui dan tombol rounded. setiap pengerjaan frontend wajib gunakan mcp shadcn, dan gunakan skill shadcn.

sumber dokumentation frontend `docs/llms.txt for dcumentation


---
