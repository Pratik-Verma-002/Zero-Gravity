# Dependency security audit (Stage 1)

Input: `npm audit` run by the maintainer on 0.1.1 (Termux/Ubuntu), plus a review of what ships.

| Package | Severity | Ships to users? | Action |
| --- | --- | --- | --- |
| zod < 4.6.6 (GHSA-mrhx-c7xc-m3w5) | high | yes (runtime) | migrated to zod 4.6.7 |
| tinypool <= 2.1.1 (GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr) | critical | no (test runner) | vitest 5.x |
| @vitest/mocker <= 4.1.11 (GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8) | moderate | no (test runner) | vitest 5.x |
| esbuild 0.27.3 - 0.28.0 (GHSA-g7r4-m6w7-qqqr) | low/moderate | no (build tool, dev server on Windows only) | `npm audit fix` |

Runtime dependencies are four pure-JavaScript packages. Everything flagged except zod is a development tool that is not installed when a user runs `npm i -g @zero-gravity/zero-gravity`.

## zod 4 migration notes

- `.default({})` on object schemas became `.prefault({})` (zod 4 no longer parses the default, so nested defaults were skipped).
- `z.record(valueSchema)` became `z.record(z.string(), valueSchema)`.
- `errorMap` became `error`; `z.ZodIssueCode.custom` became `"custom"`.

## Socket.dev

The roughly 100 items on the Socket page were not available to review. Socket also reports capability alerts (network, shell, filesystem access) that describe what a coding CLI legitimately does. They are not hidden; send the list and each item gets a fix or a written explanation.
