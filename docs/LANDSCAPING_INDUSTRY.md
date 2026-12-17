# Landscaping Website 1.0

## 2026-12-17 — 1.0.1 synchronization candidate

- Module: `cajunwebpro/landscaping` 1.0.1
- Core_Mods branch: `module/landscaping` at `149fd1ccc309bded49580979b227cbbaa782b224`
- Module release SHA-256:
  `04c0ce09b2e0d34d59a80c9bf68f43c529f787346270aaac9e8fed4b18b5ece4`
- Core compatibility: unchanged (`>=2.0.7,<3.0.0`); Module API 1.
- Module PR #4 exact-head CI: [run 50107057504](https://github.com/afterburn25/Core_Mods/actions/runs/50107057504).

The installed Core 2.6.2 browser gate exposed a mobile heading overflow
on both native databases. 1.0.1 adjusts heading scale and wrapping at
narrow widths without suppressing visible content or changing desktop
typography, schema, permissions, or the separately packaged theme versions.
The Core sync replaces only the two runtime files changed upstream, verifies
the entire snapshot and release ZIP digest against the
documented commit, and requires all exact-head Core/Catering/Landscaping
workflows to pass. Hosted installation and alternate-theme browser review
remain open.

## Historical 1.0.0 release source

- Module: `cajunwebpro/landscaping` 1.0.0
- Core_Mods branch: `module/landscaping`
- Core_Mods commit: `be009de567286b16ea60e4188b6e7eb34f482b83`
- Module release SHA-256:
  `05639d1c98002b33a0aeabfbb728802095c14cc3028280214c7e1572670d8627`
- Core compatibility: `>=2.0.7,<3.0.0`
- Final module CI:
  [run 40125724520](https://github.com/afterburn25/Core_Mods/actions/runs/40125724520)

The `examples/industry-landscaping` snapshot contains the exact deployable
runtime source from the verified Core_Mods release. Development history,
roadmap, and module release metadata remain authoritative in Core_Mods.

## Public and administration scope

The module supplies editable services, projects, maintenance plans, service
areas, seasonal services, about and contact pages, and a protected estimate
request workflow. Its administration surfaces manage services, projects,
plans, areas, seasonal offerings, estimates, and settings. The module declares
starting header/footer navigation and brand artwork; Core imports those once
and owns later administrator changes. The Core Dashboard receives the module's
new-estimates summary without a duplicate module dashboard.

## Themes

| Theme | Role | Release SHA-256 |
|---|---|---|
| Bold Outdoors | Default | `b13e851ee353f7eacb83bdaa5cb489dd4eea87860732d8942fe985c280f8ebb7` |
| Estate Green | Alternate | `d3cecbddfcb9594f3766b0efa91a931b74e29a5bf51645ebc9f91c64327f50f4` |
| Neighborhood Lawn | Alternate | `546c5d73f1b60779f7f25dc12d00c0f9903f8b9a104826f4c25583e65157f36c` |
| Earth & Stone | Alternate | `ff37722ef6269c91caae3521a611384c6597bbafcc25c66bba0cadfdd11b8b8f` |

Each theme is independently installable and uses the same Core-owned business
logo and content. Switching themes changes presentation without replacing
module data or administrator branding choices.

## Delivery gate

Every stable module release must be included in the current active Core line.
The release is considered shipped only after the module branch CI passes, the
verified runtime snapshot is copied into Core, and the complete Core CI matrix
passes. Core CI validates installation, public rendering, estimate storage,
theme installation, native MySQL/MariaDB migration behavior, package size,
and combined TEST-BUNDLE and REPAIR-UPLOAD artifacts.

Core commit `18bf6b9eb389702c62cc911a8b4cdfdc11fc18d5` extends that gate through
the actual package lifecycle on both MySQL 8.4 and MariaDB 11.4: install,
enable, replacement upgrade, deliberate failed-migration rollback, disable,
and data-preserving uninstall. The full matrix passed in
[run 40133429653](https://github.com/afterburn25/Website_Core/actions/runs/40133429653).
The active 2.0.15 Core line carries the same verified runtime and rebuilds its
directly usable landscaping TEST-BUNDLE and 2.0.15 REPAIR-UPLOAD artifacts.
