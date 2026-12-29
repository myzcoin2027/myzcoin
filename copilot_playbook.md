# COPILOT_PLAYBOOK.md — Mincoin (`MIN`) Protocol (`1M = 1C`)

## 0. Context & Invariants (Strict Rules for Copilot)
You are implementing and deploying **Mincoin (`MIN`)** (`1M = 1C`, formerly Chrono-Minute Protocol) targeting a **2027-01-01T00:00:00+07:00** release. Do **not** violate any of the following invariants:

1. **Token Identity & Decimals:**
   - Token Name: **`Mincoin`** | Symbol: **`MIN`** (18 decimals, `1 MIN = 10n ** 18n`).
   - Settlement Token: `USDT` / `MockUSDT` (**6 decimals**, `1 USDT = 1_000_000n`).
2. **Economic Rules:**
   - Wallet activation fee: `1 USDT` (`1_000_000`), split **70% (`7000 bps`) to LP receiver** and **30% (`3000 bps`) to Treasury receiver**.
   - Initial mint cap (`hasMintedFirst == false`): **60 MIN**.
   - Subsequent mint cap: **1 MIN per 1 minute (60s)**, non-rollover (`lastMintTimestamp` resets to `block.timestamp` on every mint).
   - `Deposit` to pool: governed by the **1 MIN per 1 minute** ceiling; `Withdraw` / `Transfer`: zero time cooldown.
3. **Signature Digest Matching (`SignatureVitalHumanVerifier.sol`):**
   - Must use `abi.encode(...)` (NOT `abi.encodePacked`):
     `keccak256(abi.encode(user, humanId, nonce, deadline, block.chainid, protocolContract))`
   - Must apply EIP-191 prefix via `MessageHashUtils.toEthSignedMessageHash(structHash)` (in `ethers` v6: `wallet.signMessage(ethers.getBytes(structHash))`).
   - Encoded `proof`: `abi.encode(bytes32 humanId, uint256 nonce, uint256 deadline, bytes signature)`.
4. **Verifier Safety:**
   - `MockVitalHumanVerifier` is strictly for local/unit tests. Live release **must** use `SignatureVitalHumanVerifier` backed by an isolated `attestationSigner` (KMS/HSM in production).
   - `SignatureVitalHumanVerifier.verifyHuman(...)` returns `bytes32(0)` on expired deadline, nonce reuse, wrong `chainId`, or invalid signer **without** setting `usedUserNonces[user][nonce] = true`.
5. **Test Harness Isolation:**
   - Never deploy `contracts/test/ChronoMinuteTokenHarness.sol` to Testnet or Mainnet.

---

## 1. Repository Structure
Create or verify this layout before writing code:

```text
mincoin/
├── contracts/
│   ├── MockUSDT.sol
│   ├── ChronoMinuteToken.sol        # ERC20("Mincoin", "MIN")
│   ├── ChronoMinuteProtocol.sol
│   ├── SignatureVitalHumanVerifier.sol
│   ├── MockVitalHumanVerifier.sol
│   └── test/
│       └── ChronoMinuteTokenHarness.sol
├── scripts/
│   ├── deploy.ts
│   └── release-check.ts
├── test/
│   ├── ChronoMinuteProtocol.test.ts
│   ├── ChronoMinuteTokenMaxSupply.test.ts
│   ├── ChronoMinuteTokenDirectCap.test.ts
│   └── SignatureVitalHumanVerifier.test.ts
├── backend/
│   └── src/
│       ├── config.ts
│       ├── types.ts
│       ├── challengeStore.ts
│       ├── vitalSignalEngine.ts
│       ├── proofSigner.ts
│       └── server.ts
├── frontend/
│   └── src/hooks/
│       ├── useChronoActivation.ts
│       └── useChronoMint.ts
├── deployments/
├── hardhat.config.ts
├── .env.release.example
└── COPILOT_PLAYBOOK.md
```

---

## 2. Phase-by-Phase Execution Plan

### Phase 1: Smart Contracts & Compilation
**Goal:** Ensure all Solidity `0.8.24` contracts compile cleanly with zero warnings/errors.
- Verify `ChronoMinuteToken.sol` initializes `ERC20("Mincoin", "MIN")`, enforces `MAX_SUPPLY` in `mintByProtocol`, and restricts minting to `protocolContract`.
- Verify `MockUSDT.sol` returns `decimals() == 6` and includes `faucet()`.
- Verify `SignatureVitalHumanVerifier.sol` enforces:
  - `msg.sender == protocolContract`
  - `block.timestamp <= deadline`
  - `!usedUserNonces[user][nonce]`
  - `recovered == attestationSigner`
  - `Ownable` access control and non-zero address check on `setAttestationSigner`.
- **Gate Command:**
  ```bash
  npx hardhat compile
  ```

### Phase 2: Automated Test Suite
**Goal:** Pass 100% of unit and boundary tests before any deployment.
Execute and verify every test file covers:
- `ChronoMinuteProtocol.test.ts`: 1 USDT fee split (70/30), bot rejection, Sybil duplicate `humanId` revert, 60 MIN initial mint cap, 1 MIN/min non-rollover rule, time-capped deposits, cooldown-free withdrawals.
- `ChronoMinuteTokenMaxSupply.test.ts`: `ChronoMinuteTokenHarness` aligns `totalMinted` and `ERC20.totalSupply()`, fills `MAX_SUPPLY`, and reverts `mintFromTime` with `"Exceeds protocol MAX_SUPPLY"`.
- `ChronoMinuteTokenDirectCap.test.ts`: `impersonateAccount` verifies `mintByProtocol` reverts with `"Max supply reached"`.
- `SignatureVitalHumanVerifier.test.ts`: valid attestation event, expired deadline, nonce reuse, cross-wallet replay, wrong `chainId`, unauthorized signer, `setAttestationSigner` rotation, non-owner `OwnableUnauthorizedAccount` revert, and `address(0)` revert.
- **Gate Command:**
  ```bash
  npx hardhat test
  ```

### Phase 3: Backend Attestation Service (`backend/`)
**Goal:** Run the challenge-response and ECDSA proof signer with `ethers` v6.
- Implement `POST /auth/challenge` (single-use 128-bit `nonce`, short TTL `deadline`, bound to `walletAddress`, `chainId`, `protocolContract`).
- Implement `POST /auth/attest` (atomic challenge consumption, vital-signal sample timing/variance checks, deterministic `humanId`, EIP-191 proof generation).
- For production/multi-instance deployment, swap the in-memory `Map` in `ChallengeStore` to Redis (`SET` with TTL + atomic `GETDEL`) and enforce IP/wallet rate limits.
- **Gate Check:** Start the server and confirm `/auth/challenge` returns valid JSON matching `CHAIN_ID` and `PROTOCOL_CONTRACT`.

### Phase 4: Frontend Hooks (`frontend/`)
**Goal:** Wire user wallet activation and time-capped minting via `ethers` v6 using **`MIN`** display labels.
- `useChronoActivation`: calls `/auth/challenge` -> `/auth/attest` -> checks/requests exact `1 USDT` ERC-20 `approve` -> calls `activateWallet(proof)`.
- `useChronoMint`: polls `users(account)` and `getMaxMintable(account)`, runs a 1-second MM:SS countdown until the next 60s accrual tick, validates against `remainingSupply`, and calls `mintFromTime(amount)`.
- Ensure UI displays **`MIN`** (e.g., `60 MIN`, `MIN Balance`) and warns users before partial mints because unminted minutes do not roll over.

### Phase 5: Deployment & Release Wiring
**Goal:** Deploy contracts cleanly and archive a verified deployment snapshot.
1. Populate `.env.release` (never commit to git):
   - `CHAIN_ID`, `RPC_URL`, `DEPLOYER_PRIVATE_KEY`
   - `LP_RECEIVER_ADDRESS`, `TREASURY_RECEIVER_ADDRESS`
   - `ATTESTATION_SIGNER_ADDRESS`, `HUMAN_ID_SALT`
   - `RELEASE_TARGET_ISO=2027-01-01T00:00:00+07:00`
2. Deploy contracts via `scripts/deploy.ts`:
   ```bash
   npx hardhat run scripts/deploy.ts --network sepolia
   ```
   - Confirm deployment order: `USDT` (or `MockUSDT` on testnet) -> `ChronoMinuteToken` (`Mincoin` / `MIN`) -> `SignatureVitalHumanVerifier` (or wire via `setHumanVerifier` after `ChronoMinuteProtocol` deployment) -> `ChronoMinuteProtocol` -> `chronoCoin.setProtocolContract(protocolAddr)`.
3. Run the release verification script and archive output in `deployments/<network>-2027-release.json`:
   ```bash
   npx hardhat run scripts/release-check.ts --network sepolia
   ```
4. **Abort Criteria:** Stop immediately if any of `tokenWiredToProtocol`, `protocolTokenMatch`, `protocolUsdtMatch`, or `protocolVerifierMatch` is `false`, or if `humanVerifier` points to `MockVitalHumanVerifier` on a live release.

### Phase 6: Final Pre-Launch Dry Run
- Perform 1 full end-to-end user cycle on the target network: `faucet` (testnet only) -> `approve(1 USDT)` -> `/auth/challenge` -> `/auth/attest` -> `activateWallet(proof)` -> `mintFromTime(60 MIN)`.
- Seed initial **`MIN/USDT`** Liquidity Pool depth and confirm slippage.
- Confirm owner wallet/multisig gas balance and emergency pause/rollback runbook.
- Freeze contract code prior to `2027-01-01T00:00:00+07:00` and monitor `WalletActivated` / `TimeMinted` events plus `/auth/attest` failure rates.

---

## 3. Copy-Paste Kickoff Prompt for Copilot
> "Read `COPILOT_PLAYBOOK.md` and execute Phase 1 and Phase 2 first. Update `ChronoMinuteToken.sol` to `ERC20(\"Mincoin\", \"MIN\")` and update UI labels from `CMC` to `MIN`. Check all contract invariants (USDT 6 decimals, MIN 18 decimals, abi.encode EIP-191 digest in SignatureVitalHumanVerifier, and zero mocks in live deploy scripts), run `npx hardhat compile` and `npx hardhat test`, and report any failing assertions before moving to Phase 3."