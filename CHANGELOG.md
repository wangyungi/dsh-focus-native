# Changelog

## 1.1.0 — 2026-12-20

- Added four editable task templates: documentation, code, bug fix, and research.
- Added `/focus new` with native multi-select cards for constraints, acceptance criteria, and out-of-scope items. Recommended options start checked and can be unchecked; custom lines are accepted.
- Added `/focus docs|code|bugfix|research <task>` shortcuts using all recommended items.
- Extended `focus_propose` with `preset` + `task`; the approval dialog can use all suggestions or switch to per-item checklists.
- Included 22 dependency-free Node tests covering templates, contract checks, tool restriction/guard behavior, approvals, evidence gating, and cleanup.

## 1.0.0 — 2026-12-20

- Initial native DSH focus plugin.
- Added user-approved task contracts, dynamic system-prompt injection, phase-specific `tools.restrict()` masks, synchronous `tools.guard()` checks, and evidence-gated transition to `answer`.
- Added `/focus status`, `/focus step`, `/focus off`, `/focus refresh`, and `/focus start`.
