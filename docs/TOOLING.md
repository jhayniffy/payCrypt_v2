# Toolchain versions

payCrypt_v2 spans several toolchains. To get reproducible builds across machines
and CI, every supported tool version is pinned in machine-readable files at the
repository root:

| Tool        | Version file      | Pinned version | Install helper                         |
|-------------|-------------------|----------------|----------------------------------------|
| Node.js     | `.nvmrc`          | `20` (20.18.0) | `nvm install` / `asdf install`        |
| npm         | (implied by node) | bundled w/ 20  | —                                      |
| Foundry     | `.tool-versions`  | `1.0.0`        | `foundryup -v 1.0.0`                   |
| Scarb       | `.tool-versions`  | `2.11.4`       | `asdf install scarb 2.11.4`            |
| Cairo       | `.tool-versions`  | `2.11.4`       | `asdf install cairo 2.11.4`            |

The Cairo contract also pins its dependencies in `contracts/starknet_contract/Scarb.lock`,
which is committed so `scarb build` resolves identical dependencies offline.

## Using asdf (recommended)

```bash
asdf install            # reads .tool-versions
```

## Using nvm

```bash
nvm install              # reads .nvmrc
nvm use
```

## Verifying versions

`scripts/check-versions.sh` compares the installed toolchain against the pinned
values and fails with the expected vs. actual version on any mismatch:

```bash
bash scripts/check-versions.sh
```

## Stellar / Soroban SDK compatibility matrix

Soroban SDK versions must stay aligned across the contracts, the backend, and
the JS SDK. Mismatches produce subtle runtime bugs that are hard to trace, so
the compatible range is declared and enforced in CI.

| Component                | Version source                          | Compatible range |
|--------------------------|-----------------------------------------|------------------|
| Soroban contracts        | `contracts/*/Cargo.toml` (`soroban-sdk`) | `21.x`           |
| Backend (Stellar SDK)    | `backend/package.json` (`@stellar/stellar-sdk`) | `>=12.0.0 <13.0.0` |
| JS SDK / frontend        | `package.json` (`@stellar/stellar-sdk`) | `>=12.0.0 <13.0.0` |
| Wallet interface         | `scripts/check-wallet-interface.sh`     | must pass        |

`scripts/check-soroban-sdk.js` validates the Soroban SDK version against the
declared compatible range and exits non-zero on any mismatch:

```bash
node scripts/check-soroban-sdk.js
```

`scripts/check-wallet-interface.sh` verifies the wallet interface contract and
reports its result:

```bash
bash scripts/check-wallet-interface.sh
```

## CI

CI runs `bash scripts/check-versions.sh`, `node scripts/check-soroban-sdk.js`,
and `bash scripts/check-wallet-interface.sh` before building so an outdated
runner or an out-of-range SDK version fails fast with a clear message instead
of producing a subtly different build.

SDK versions are kept up to date automatically via the Dependabot/Renovate
configuration at the repository root.
