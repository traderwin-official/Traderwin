# Young Tiger FX

Young Tiger FX is the rebranded continuation of the existing Traderwin project. It retains the same GitHub repository, Supabase project, Vercel project connection and existing user database. No new project or database is created.

## Current integration checkpoint

The current branch/PR stack, product boundaries, duplicate-branch disposition, verified CI evidence and release blockers are maintained in [Repository Consolidation](docs/REPOSITORY_CONSOLIDATION.md).

The active MT5 development stack is a draft integration sequence: the root MT5 bridge/runner branch, followed by PR #85 and PR #86. The website paper DEMO remains a separate member experience; broker-connected MT5 DEMO does not replace it. No production release is implied by branch or CI status.

See [Platform Integration Status](docs/PLATFORM_INTEGRATION_STATUS.md) for historical checkpoints and [Production Readiness](docs/PRODUCTION_READINESS.md) for release safeguards.

## Platform architecture

Young Tiger FX is the platform; strategies are optional modules inside it. Quantum Scalping is one strategy and must not replace manual trading, other strategies, portfolio/account management, market intelligence, education, membership, payments or administration.

See [Strategy and Platform Architecture](docs/STRATEGY_ARCHITECTURE.md) for platform-wide product boundaries and the Quantum Scalping strategy contract.
