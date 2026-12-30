# Changelog

Each release: version, date, what changed for a customer. Newest first. See [RELEASE.md](RELEASE.md) for what the version numbers mean.

## 1.1.0, 2026-12-30 (step 18)

- New: staging and production run as separate Workers, each with its own sign-in database, Neon branch, Hyperdrive, KV, queues and Workflow.
- New: `GET /healthz` says which environment answered and which version of the code it runs (no sign-in, no company data).
- New: the release pipeline (`ci/step-18.yml`): tests, staging deploy, live tenant-isolation check, 30 Claude evals as a gate, then production after a manual approval.
- Changed: queue handlers recognise their queue by the shape of its name, so staging and production queues can differ.
- Removed: the dedicated-company (enterprise) Hyperdrive binding. It pointed at step 10's database, which no environment may share.
- No change to any tool.

## 1.0.0 (steps 1 to 17)

First complete server: 28 tools, 4 screens, 2 skills, sign-in, companies and roles, row-level security, queues, workflows, tasks, events, hardening, tests and evals.
