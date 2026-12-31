# Myzcoin (MYZ) — 1 Minute = 1 Coin

**White paper v1.0 · Release: 1 January 2027, 00:00 (UTC+7) · Network: Arbitrum One**

---

## Abstract

Myzcoin (`MYZ`) is a token whose issuance is tied to the passage of human time. Each activated wallet can mint
**1 MYZ for every minute** that passes, and no one can mint faster than time itself. The total supply is fixed at
the number of minutes in a 60-year human work span (one working life), multiplied by 1% of the world's population:

$$
\text{Max supply} = \underbrace{83{,}000{,}000}_{\text{1 percent of the human population}} \times \underbrace{(60 \times 365 \times 24 \times 60)}_{31{,}536{,}000\text{ minutes in a 60-year work span}} = 2{,}617{,}488{,}000{,}000{,}000\ \text{MYZ}
$$

Here 83,000,000 is **1% of the human population** (about 8,300,000,000 people). The total is approximately $2.62 \times 10^{15}$ MYZ, enforced on-chain and impossible to change.
The deployed token contract names the 31,536,000-minute constant `LIFESPAN_MINUTES`; it is the same 60-year work span.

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
| Pre-mine / team allocation | **None.** Every MYZ in existence is minted from time by an activated wallet |
| Minting authority | Only the `MyzcoinProtocol` contract, wired once and permanently |
| Token ownership | **Renounced** at deployment. No one can change the token after launch |

**About the name.** *Myz* is a play on *min* (minute). *My* stands for ownership: every minute belongs to the human
who lives it. The *z* is an *N* rotated 90° clockwise, like the hand of a clock moving forward.

## 3. Issuance rules

1. **Activation.** A wallet is activated once by passing a camera pulse heuristic (§4) and paying **1 USDT0 on Arbitrum One**
   (token contract [`0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9`](https://arbiscan.io/token/0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9)). USDT on any other network or at any other address is not accepted.
2. **First mint.** After activation, the wallet may mint up to **60 MYZ** immediately: one hour of time.
3. **Ongoing mint.** After the first mint, **1 MYZ accrues per full minute** since the wallet's last mint.
4. **No rollover.** Every mint resets the clock. If you mint less than the amount accrued, the remainder is
   forfeited. Time that is not claimed is gone, just like real time.
5. **Hard cap.** Minting stops permanently when total supply reaches `MAX_SUPPLY`.

### Pool deposits and withdrawals

MYZ can be deposited into the protocol pool at most **1 MYZ per minute** (the same time ceiling, non-rollover).
Withdrawals and ordinary transfers have **no cooldown**.

## 4. Camera pulse heuristic and attestation

Myzcoin does not use any third-party identity (no World ID, no Orb, no passport, no KYC). Activation requires a
signed attestation from the Myzcoin attestation service:

1. **Challenge:** The wallet requests a single-use 128-bit challenge bound to the wallet address, the chain ID and
   the protocol contract.
2. **Vital-signal capture:** The browser reads the user's pulse for 20–60 seconds from tiny skin-colour changes in the
   front camera (remote photoplethysmography, POS method over the skin pixels of the face region). Video never
   leaves the device; only a heart-rate series is sent.
   A reading only counts when the face region is mostly skin-coloured and a clear, stable pulse peak stands out
   from the camera noise, so an empty scene produces no samples. The service re-checks these per-sample values
   and the timing and physiological variance to reject obviously synthetic or replayed data.
3. **Attestation:** The service derives a salted, deterministic `humanId` from the wallet address and signs:
   `keccak256(abi.encode(user, humanId, nonce, deadline, chainId, protocolContract))` with the EIP-191 prefix.
   The signing key is held in a hardware-backed key management service.
4. **On-chain verification:** `SignatureVitalHumanVerifier` accepts the proof only if the signature is from the
   published attestation signer, the deadline has not passed, the nonce is unused, and the proof was issued for
   this wallet, this chain and this protocol.
5. **One activation per wallet:** Each `humanId` can activate one wallet only, ever.

**This is not proof of a unique human.** Nothing stops one person from activating several wallets: each extra
wallet costs 1 USDT, a fresh pulse check and a new wallet, and then mints at the same 1 MYZ per minute. The pulse
check is a **camera pulse heuristic** computed in the browser. It is not face verification and not proof of
liveness: it does not detect a face, and in testing a stationary palm held in the box was accepted on one of two
phones. Other skin-coloured surfaces may pass too, and a determined attacker can spoof the data sent to the service.

**Privacy.** No name, document or biometric template is collected. Raw vital signals and camera frames are not
stored, and nothing about them goes on-chain. Only the salted `humanId` hash is recorded.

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
| `SignatureVitalHumanVerifier` | `MyzcoinTimelock`, **48-hour delay**, proposed by the Safe | Rotate the attestation signer. Every rotation is public for 48 h before it can execute. Ownership moved from the Safe to the Timelock on 1 January 2027 ([tx](https://arbiscan.io/tx/0x8c0191fca0804fc373a744fd27c8734524d3af4db043f1f6ef74316afd5e2b5d)) |
| Emergency pause (`pauseGuardian`) | Safe multisig (**2-of-3**); the Timelock can also pause | Immediately halt activation, minting and deposits. **Withdrawals and MYZ transfers can never be paused.** Only the Timelock (48 h) can appoint or remove the guardian |
| Attestation signer | Key held by the attestation server | Signs human attestations only. It holds no funds and no admin rights |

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
  them in advance. The attestation signer can be rotated only through the Timelock (48 h).

| Contract | Address (Arbitrum One) |
|---|---|
| MyzcoinToken (MYZ) | [`0x0748B7c3b8C791C29CE3ac097F40D3f4ab9b6869`](https://arbiscan.io/address/0x0748B7c3b8C791C29CE3ac097F40D3f4ab9b6869#code) |
| MyzcoinProtocol | [`0x06950e694aB554eBa79Adb5c552C010f7237b5F1`](https://arbiscan.io/address/0x06950e694aB554eBa79Adb5c552C010f7237b5F1#code) |
| SignatureVitalHumanVerifier | [`0x1320a3374e69b531f19e55C007Bcb79103cF347e`](https://arbiscan.io/address/0x1320a3374e69b531f19e55C007Bcb79103cF347e#code) |
| MyzcoinTimelock | [`0x8375cc19F684FfE3dFF6b1Ee2F36df66664f76e3`](https://arbiscan.io/address/0x8375cc19F684FfE3dFF6b1Ee2F36df66664f76e3#code) |
| Governance Safe (2-of-3) | [`0xf814ae654B2D755404883bFFC100ff727f5dA615`](https://arbiscan.io/address/0xf814ae654B2D755404883bFFC100ff727f5dA615) |
| Attestation signer | [`0xA48E057aCa1f128B3951cEAE415fdB0002907AB4`](https://arbiscan.io/address/0xA48E057aCa1f128B3951cEAE415fdB0002907AB4) |
| USDT0 | [`0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9`](https://arbiscan.io/address/0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9) |

**Deprecated pre-rename set (do not use).** An earlier deployment under a previous name, token
`0xd594A0c4004358dcb579C54d020735D303B1790d` and protocol `0x6FcE94dB100E72d3BC2C6837447780009B298b62`, is
superseded and will be paused by the Safe before launch. Only the addresses in the table above are official.

## 8. Known limitations

- **Attestation is centralized.** Human verification depends on the attestation service and its signing key.
  A compromised or misbehaving service could admit fake humans. The impact is bounded because each fake identity
  still pays 1 USDT and mints at 1 MYZ per minute. On a compromise the Safe pauses activation immediately, then
  rotates the signer through the Timelock after 48 h.
- **No Sybil resistance.** There is no proof of a unique human. One person can run many wallets, each paying
  1 USDT and minting 1 MYZ per minute, so supply growth is bounded by fees and time, not by population.
- **The camera pulse heuristic is not a liveness or identity proof.** It raises the cost of naive automation, but
  it does not detect a face, a palm has been observed to pass, and a determined attacker can spoof it.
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
