<p align="center"><img src="docs/brand/myzcoin-logo.svg" alt="Myzcoin logo" width="160"></p>

# Myzcoin (MYZ) — 1 minute = 1 coin

Myzcoin is a token on **Arbitrum One** whose issuance is tied to human time. Each activated wallet can mint
**1 MYZ per minute**, and no one can mint faster than time itself. There is no pre-mine and no team allocation.

- **App:** https://myzcoin-app.onrender.com/
- **White paper:** [docs/whitepaper.md](docs/whitepaper.md)
- **Release:** 1 January 2027, 00:00 (UTC+7)
- **Contact:** myzcoin2027@gmail.com

## Activation fee

> **1 USDT0 on Arbitrum One** — token contract [`0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9`](https://arbiscan.io/token/0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9)
>
> Only USDT0 at this address on Arbitrum One is accepted. USDT on Ethereum, BNB Chain, Tron or any other network
> will not work. Keep a little ETH on Arbitrum One for gas.

## How it works

1. Activate a wallet once: pass a camera pulse heuristic (video never leaves your device) and pay 1 USDT0.
2. Mint up to 60 MYZ immediately, then 1 MYZ per full minute since your last mint. Unclaimed time does not roll over.
3. Max supply: 83,000,000 × 31,536,000 minutes = 2,617,488,000,000,000 MYZ, fixed on-chain.

## Contracts (Arbitrum One, verified)

| Contract | Address |
|---|---|
| MyzcoinToken | [`0x0748B7c3b8C791C29CE3ac097F40D3f4ab9b6869`](https://arbiscan.io/address/0x0748B7c3b8C791C29CE3ac097F40D3f4ab9b6869#code) |
| MyzcoinProtocol | [`0x06950e694aB554eBa79Adb5c552C010f7237b5F1`](https://arbiscan.io/address/0x06950e694aB554eBa79Adb5c552C010f7237b5F1#code) |
| SignatureVitalHumanVerifier | [`0x1320a3374e69b531f19e55C007Bcb79103cF347e`](https://arbiscan.io/address/0x1320a3374e69b531f19e55C007Bcb79103cF347e#code) |
| MyzcoinTimelock | [`0x8375cc19F684FfE3dFF6b1Ee2F36df66664f76e3`](https://arbiscan.io/address/0x8375cc19F684FfE3dFF6b1Ee2F36df66664f76e3#code) |

Always check the token address before interacting. Any other "Myzcoin" or "MYZ" token is not this one.

## Limitations

- The camera pulse heuristic is **not** proof of a unique human, a face or liveness. One person can run many wallets.
- Attestation depends on a central signing service.
- The contracts are not upgradeable and have not been audited.

See the [risks section of the white paper](docs/whitepaper.md) for the full list.

## Repository

| Path | Contents |
|---|---|
| `contracts/`, `test/` | Solidity contracts and Hardhat tests |
| `backend/` | Attestation service (challenge, pulse-sample checks, attestation signing) |
| `frontend/` | Vite + React web app |
| `infra/aws/` | Deployment scripts |
| `docs/brand/` | Logo (SVG, PNG) and the script that generates it |

```bash
npm install && npx hardhat compile && npx hardhat test
```

## Disclaimer

Myzcoin is an experiment, not an investment. Nothing here is financial advice. Use at your own risk.
