# Myzcoin (MYZ) — 1 Minute = 1 Coin

**White paper v1.0 · Release: 1 January 2027, 00:00 (UTC+7) · Network: Arbitrum One**

---

## Abstract

Myzcoin (`MYZ`) is a token whose issuance is tied to the passage of human time. Each verified human can mint
**1 MYZ for every minute** that passes, and no one can mint faster than time itself. The total supply is fixed at
the number of minutes in a 60-year human lifespan, multiplied by 1% of the world's population:

$$
\text{MAX\_SUPPLY} = \underbrace{83{,}000{,}000}_{\text{1\% of }\sim8.3\text{B humans}} \times \underbrace{(60 \times 365 \times 24 \times 60)}_{31{,}536{,}000\text{ minutes}} = 2{,}617{,}488{,}000{,}000{,}000\ \text{MYZ}
$$

That is approximately $2.62 \times 10^{15}$ MYZ, enforced on-chain and impossible to change.

## 1. Motivation

Time is the only resource distributed perfectly equally: every person receives exactly 60 seconds every minute.
Myzcoin turns that equality into a monetary rule. Capital, hardware and early access give no advantage in
issuance speed. A participant who joins later mints at exactly the same rate as one who joined first.

## 2. Token

| Property | Value |
|---|---|
| Name / Symbol | Myzcoin / `MYZ` |
| Decimals | 18 (`1 MYZ = 10^18` base units) |
| Max supply | 2,617,488,000,000,000 MYZ (hard-coded constant) |
| Pre-mine / team allocation | **None.** Every MYZ in existence is minted from time by a verified human |
| Minting authority | Only the `MyzcoinProtocol` contract, wired once and permanently |
| Token ownership | **Renounced** at deployment. No one can change the token after launch |

**About the name.** *Myz* is a play on *min* (minute). *My* stands for ownership: every minute belongs to the human
who lives it. The *z* is an *N* rotated 90° clockwise, like the hand of a clock moving forward.

## 3. Issuance rules

1. **Activation.** A wallet is activated once by proving it belongs to a unique living human (§4) and paying
   **1 USDT**.
2. **First mint.** After activation, the wallet may mint up to **60 MYZ** immediately: one hour of time.
3. **Ongoing mint.** After the first mint, **1 MYZ accrues per full minute** since the wallet's last mint.
4. **No rollover.** Every mint resets the clock. If you mint less than the amount accrued, the remainder is
   forfeited. Time that is not claimed is gone, just like real time.
5. **Hard cap.** Minting stops permanently when total supply reaches `MAX_SUPPLY`.

### Pool deposits and withdrawals

MYZ can be deposited into the protocol pool at most **1 MYZ per minute** (the same time ceiling, non-rollover).
Withdrawals and ordinary transfers have **no cooldown**.

## 4. Proof of living human

To stop bots and Sybil attacks (one person running many wallets), activation requires a signed attestation from
the Myzcoin attestation service:

1. **Challenge:** The wallet requests a single-use 128-bit challenge bound to the wallet address, the chain ID and
   the protocol contract.
2. **Unique human (World ID):** The user proves they are a unique human with a World ID 4.0 uniqueness proof,
   with a user-presence check in World App. No Orb is required: any one of an Orb-verified *proof of human*, an
   NFC passport scan or a selfie check is accepted. The proof is bound to the wallet address (the proof signal), and only
   4.0 proofs are accepted, so one person always yields the same identifier for Myzcoin. The service never learns
   who the person is, only a zero-knowledge nullifier that is unique per person and per app action.
3. **Vital-signal capture:** The browser reads the user's pulse for 20 seconds from tiny skin-colour changes in the
   front camera (remote photoplethysmography). Video never leaves the device; only a heart-rate series is sent.
   The service checks timing and physiological variance to reject synthetic or replayed data. This is a liveness
   layer on top of World ID, not the source of uniqueness.
4. **Attestation:** The service derives a salted, deterministic `humanId` from the World ID nullifier and signs:
   `keccak256(abi.encode(user, humanId, nonce, deadline, chainId, protocolContract))` with the EIP-191 prefix.
   The signing key is held in a hardware-backed key management service.
5. **On-chain verification:** `SignatureVitalHumanVerifier` accepts the proof only if the signature is from the
   published attestation signer, the deadline has not passed, the nonce is unused, and the proof was issued for
   this wallet, this chain and this protocol.
6. **Sybil resistance:** Each `humanId` can activate **one wallet only, ever**.

**Privacy.** Raw vital signals and camera frames are not stored, and nothing about them goes on-chain. Only the
salted `humanId` hash is recorded. It cannot be linked to a World ID or a person without the secret salt.

## 5. Activation fee

| Recipient | Share | Amount |
|---|---|---|
| Liquidity (MYZ/USDT pool) | 70% | 0.70 USDT |
| Treasury (operations: attestation infrastructure, audits) | 30% | 0.30 USDT |

The fee is fixed in the contract and cannot be changed.

## 6. Governance and trust model

Myzcoin is released by an anonymous team. Trust is therefore placed in code and on-chain delays, not in people.

| Component | Controlled by | Powers |
|---|---|---|
| `MyzcoinToken` | **No one** (ownership renounced) | None |
| `MyzcoinProtocol` | `MyzcoinTimelock`, **48-hour delay**, proposed by the Safe | Change the human verifier or the fee receivers. Every change is public for 48 h before it can execute |
| `SignatureVitalHumanVerifier` | Safe multisig (**2-of-3**, hardware wallets) | Rotate the attestation signer. This is immediate so that a compromised key can be stopped quickly |
| Emergency pause (`pauseGuardian`) | Safe multisig (**2-of-3**); the Timelock can also pause | Immediately halt activation, minting and deposits. **Withdrawals and MYZ transfers can never be paused.** Only the Timelock (48 h) can appoint or remove the guardian |
| Attestation signer | KMS/HSM key | Signs human attestations only. It holds no funds and no admin rights |

No party can mint MYZ outside the time rules, change the supply, seize balances, block withdrawals or transfers,
or alter the fee.

**Emergency pause.** If a bug or an attestation compromise is discovered, the Safe can pause activation, minting
and pool deposits at once. A pause never freezes user funds: MYZ already minted can always be transferred, and
pooled MYZ can always be withdrawn. **Paused minutes are not counted:** accrual for minting and deposits stops
while the protocol is paused and resumes from where it stopped after unpausing, so no wallet gains or loses
relative to others. The contract tracks the cumulative paused time on-chain (`pausedDurationTotal()`).

## 7. Launch

- **Network:** Arbitrum One (chain ID 42161). It offers low fees for minute-scale minting, EVM security
  inherited from Ethereum, and native 6-decimal USDT (USDT0).
- **Launch time:** `launchTime = 1798736400` = **1 January 2027, 00:00:00 UTC+7**. This value is immutable in the
  contract. Activation is impossible before this instant and opens automatically at it.
- Contracts were deployed on 29 December 2026 and source-verified on Arbiscan **before** launch so anyone can audit
  them in advance. The attestation signer can be rotated by the Safe at any time.

| Contract | Address (Arbitrum One) |
|---|---|
| MyzcoinToken (MYZ) | [`0x0748B7c3b8C791C29CE3ac097F40D3f4ab9b6869`](https://arbiscan.io/address/0x0748B7c3b8C791C29CE3ac097F40D3f4ab9b6869#code) |
| MyzcoinProtocol | [`0x06950e694aB554eBa79Adb5c552C010f7237b5F1`](https://arbiscan.io/address/0x06950e694aB554eBa79Adb5c552C010f7237b5F1#code) |
| SignatureVitalHumanVerifier | [`0x1320a3374e69b531f19e55C007Bcb79103cF347e`](https://arbiscan.io/address/0x1320a3374e69b531f19e55C007Bcb79103cF347e#code) |
| MyzcoinTimelock | [`0x8375cc19F684FfE3dFF6b1Ee2F36df66664f76e3`](https://arbiscan.io/address/0x8375cc19F684FfE3dFF6b1Ee2F36df66664f76e3#code) |
| Governance Safe (2-of-3) | [`0xf814ae654B2D755404883bFFC100ff727f5dA615`](https://arbiscan.io/address/0xf814ae654B2D755404883bFFC100ff727f5dA615) |
| Attestation signer (AWS KMS) | [`0xD67327932587eC5261627EaC1fc962f6cb2D22b5`](https://arbiscan.io/address/0xD67327932587eC5261627EaC1fc962f6cb2D22b5) |
| USDT0 | [`0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9`](https://arbiscan.io/address/0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9) |

**Deprecated pre-rename set (do not use).** An earlier deployment under a previous name, token
`0xd594A0c4004358dcb579C54d020735D303B1790d` and protocol `0x6FcE94dB100E72d3BC2C6837447780009B298b62`, is
superseded and will be paused by the Safe before launch. Only the addresses in the table above are official.

## 8. Known limitations

- **Attestation is centralized.** Human verification depends on the attestation service and its signing key.
  A compromised or misbehaving service could admit fake humans. The impact is bounded because each fake identity
  still pays 1 USDT and mints at 1 MYZ per minute. The Safe can rotate the signer immediately.
- **Uniqueness depends on World ID.** One-human-one-wallet is only as strong as the World ID credential used. A
  passport scan or selfie check is weaker than an Orb verification, and a person holding several credentials (for
  example Orb and passport, or two passports) may be able to activate more than one wallet. Users without any World ID
  credential cannot activate.
- **Liveness heuristics are not identity proofs.** The camera pulse check raises the cost of automation, but it
  cannot guarantee that a determined attacker is stopped.
- **Sequencer time.** On Arbitrum, `block.timestamp` is set by the sequencer within protocol bounds. Small
  deviations shift accrual by seconds. A large deviation could let wallets mint early by up to the deviation.
- **No upgradeability.** The contracts cannot be upgraded. The emergency pause can stop further activation and
  minting, but bugs cannot be patched in place. A fix would require a new deployment.
- **Pause power.** The Safe can halt activation and minting at any time, and minutes spent paused never accrue. It
  cannot touch balances, withdrawals or transfers, and every pause or unpause is a public on-chain event.
- **No audit guarantee.** The code is open-source and tested. Users should review it and assume all risk.

## 9. Disclaimer

Myzcoin is an experimental, open-source protocol. MYZ is not an investment product and carries no promise of
value, return, liquidity or redemption. Nothing in this document is financial, legal or tax advice. Participation
may be restricted or unlawful in some jurisdictions; you are responsible for complying with the laws that apply
to you. Interacting with smart contracts carries the risk of total loss.
