# Myzcoin (MYZ) Launch Runbook — 1 ม.ค. 2027 00:00 (UTC+7)

กลยุทธ์คือ **deploy ล่วงหน้า แล้วให้ chain เปิดเองตอนเที่ยงคืน** ค่า `launchTime = 1798736400` ฝังอยู่ใน contract และแก้ไม่ได้
ก่อนถึงเวลานั้น `activateWallet` จะ revert ด้วย `"Not launched"` พอถึง 00:00:00 ระบบก็เปิดใช้งานเอง
ไม่ต้องมีใครกด deploy ตอนเที่ยงคืน

> ⚠️ protocol อยู่หลัง Timelock 48 ชม. และค่า `launchTime` แก้ไม่ได้ ถ้าพบปัญหาหลัง deploy mainnet
> ทางเดียวคือ **deploy ใหม่ทั้งชุดก่อนเที่ยงคืน** จึงต้อง deploy mainnet ให้เสร็จภายในเที่ยงวันที่ 31 ธ.ค.

## เปลี่ยนชื่อเป็น Myzcoin (MYZ) — deploy ชุดใหม่แทนชุดเดิม

ชุดที่ deploy เมื่อ 29 ธ.ค. ใช้ชื่อเดิม (token `0xd594…`, protocol `0x6FcE…`) ซึ่งชนกับเหรียญอื่น และชื่อ token แก้ไม่ได้
ใช้ Safe และ KMS signer ชุดเดิมได้เลย

- [x] เปลี่ยนชื่อในโค้ด, เทส, release-check, frontend, backend และเอกสาร
- [x] Dry run บน Sepolia ชุดใหม่ผ่าน 18/18 ขั้น (protocol `0x8ddfe0BA…`, token `0x752F37DB…`; ชื่อ contract MyzcoinToken/MyzcoinProtocol)
- [x] ย้ายบันทึก mainnet ชุดเดิมไป `deployments/archive-mincoin-mainnet/`
- [x] `CONFIRM_DEPLOY=arbitrumOne npx hardhat run scripts/deploy.ts --network arbitrumOne` แล้วรัน release-check และ verify บน Arbiscan — 38/38 ผ่าน, verified 4 contracts (token `0x0748B7c3…`, protocol `0x06950e69…`, verifier `0x1320a337…`, timelock `0x8375cc19…`)
- [x] ใส่ address ใหม่ใน `frontend/src/deployments.ts`, white paper §7 และ `PROTOCOL_CONTRACT` ใน `backend/.env`
- [x] Safe ทำ batch `deployments/arbitrumOne-safe-tx-pause-legacy.json` แล้ว (protocol ชุดเดิม `paused() == true`)
- [x] ~~World ID~~ เลิกใช้แล้ว (ต้องสแกนม่านตาด้วย Orb) — backend ผูก 1 การ activate ต่อ 1 wallet (`IDENTITY_PROVIDER=wallet`) + ตรวจชีพจรด้วยกล้อง

## Hosting บน Render — สถานะ (ย้ายจาก AWS 30 ธ.ค. 2026)

บัญชี AWS ถูก suspend (ขอเอกสารยืนยันตัวตน) จึงย้ายทั้งหมดมา Render ตาม `render.yaml`:

- เว็บ (static site `myzcoin-app`): **https://myzcoin-app.onrender.com/**
- API (`myzcoin-backend`, Docker, free, Singapore): **https://myzcoin-backend.onrender.com/health**
- Redis: Key Value `myzcoin-redis` (free)
- Secrets (`ATTESTATION_SIGNER_PRIVATE_KEY`, `HUMAN_ID_SALT`) ใส่ใน Render dashboard เท่านั้น
- Signer ใหม่เป็น private key `0xA48E057aCa1f128B3951cEAE415fdB0002907AB4` (`ALLOW_LOCAL_SIGNER=true`) แทน KMS เดิม
- [ ] Safe execute `deployments/arbitrumOne-safe-tx-rotate-attestation-signer.json` (on-chain ยังเป็น `0xD673…22b5` จนกว่าจะ execute)
- Free plan หลับเมื่อไม่มีคนใช้ 15 นาที หน้าเว็บจะ ping `/health` ตอนโหลดเพื่อปลุก backend
- Deploy ใหม่: Render ไม่ได้ต่อ GitHub App (ใช้ public repo URL) จึงไม่ deploy อัตโนมัติ — push `main` แล้วกด Manual Deploy → Deploy latest commit ใน dashboard ทั้ง `myzcoin-app` และ `myzcoin-backend`
- Keep-alive: GitHub Actions `keepalive.yml` ping `/health` ทุก ~10 นาที (GitHub อาจเลื่อนรอบ) และหน้าเว็บ retry ระหว่าง backend ตื่น (502 ~20–60 วินาที)

## Hosting บน AWS (ap-south-1) — เลิกใช้แล้ว (บัญชีถูก suspend)

เว็บและ API ใช้ CloudFront เดียวกัน: **https://d2zv3901x64rgv.cloudfront.net/**
(`/` = S3 เว็บ, `/auth/*` และ `/health` = EC2 `t4g.micro` `myzcoin-backend` พอร์ต 8787 ผ่าน Elastic IP)

- [x] `infra/aws/deploy.sh` (รันใน CloudShell; idempotent) สร้าง SSM `/myzcoin/*`, bucket artifacts ส่วนตัว, instance profile บน role
      `myzcoin-attestation-backend`, security group (รับเฉพาะ CloudFront origin-facing), Elastic IP, EC2 (AL2023 arm64, IMDSv2,
      gp3 เข้ารหัส, CPU credits แบบ standard), S3 + CloudFront
- [x] บน instance: `/usr/local/sbin/myzcoin-update` (จาก `infra/aws/instance/update.sh`) ติดตั้ง Node 22 + Valkey/Redis (127.0.0.1),
      ดึง release + secrets จาก SSM, ทำ KMS sign probe, แล้ว restart systemd `myzcoin-backend`
- [x] backend ปฏิเสธทุก request ที่ไม่มี header `X-Origin-Verify` ที่ถูกต้อง (`ORIGIN_VERIFY_SECRET` = SSM `/myzcoin/ORIGIN_SECRET`)
- [x] ย้ายจาก ALB + ECS Fargate (~$45/เดือน) มา EC2 (~$11/เดือน); `infra/aws/teardown-fargate.sh` ลบ ECS, ALB, ECR, log group และ execution role
- [x] เอา World ID ออก: deploy.sh ตั้ง `IDENTITY_PROVIDER=wallet`, ลบ `WORLD_ID_*` จาก public env และลบ SSM `/myzcoin/WORLD_ID_RP_SIGNING_KEY`
- [x] ทดสอบกล้องจริง (ปุ่ม "Test camera pulse heuristic") บน https://myzcoin-app.onrender.com/ ผ่านทั้ง MacBook และ S25+ (31 ธ.ค. 2026)
- Deploy ใหม่หลังแก้โค้ด: `bash infra/aws/bundle.sh` → อัปโหลด `~/Downloads/myzcoin-deploy.tgz` ขึ้น CloudShell → `tar xzf myzcoin-deploy.tgz && bash myzcoin-deploy/deploy.sh`
- ดู log / เข้าเครื่อง (ไม่มี SSH): `aws ssm start-session --target <INSTANCE_ID>` แล้ว `sudo journalctl -u myzcoin-backend -n 100`

## ภาพรวม timeline

| เวลา (UTC+7) | งาน |
|---|---|
| 28–29 ธ.ค. | เตรียม wallet, Safe, KMS (ขั้น 1) |
| 29–30 ธ.ค. | Dry run บน Arbitrum Sepolia (ขั้น 2) |
| 30 ธ.ค. | ปรึกษากฎหมาย, ทำ white paper และ frontend ให้เสร็จ (ขั้น 3) |
| **31 ธ.ค. ก่อน 12:00** | **Deploy Arbitrum One** และรัน release-check (ขั้น 4) |
| 31 ธ.ค. 12:00–23:00 | Deploy backend และ frontend, freeze code (ขั้น 5) |
| 31 ธ.ค. 23:30 | Final release-check, เปิด monitoring (ขั้น 6) |
| **1 ม.ค. 00:00** | **ระบบเปิดเองบน chain**, ประกาศ white paper, เปิดหน้าเว็บ (ขั้น 7) |

## ขั้น 1 — เตรียม wallet และ key

- [ ] **Safe 2-of-3 บน Arbitrum One** (และสร้างอีกชุดบน Arbitrum Sepolia ไว้ทดสอบ) ผ่าน Safe{Wallet}
      ใช้ hardware wallet 3 เครื่อง เก็บแยกสถานที่ และเก็บ seed บนแผ่นโลหะแยกจากตัวเครื่อง
- [ ] **Attestation signer** สร้าง key ใน KMS/HSM แล้วจด address ไว้ใส่ `ATTESTATION_SIGNER_ADDRESS`
      address นี้ต้องไม่ใช่ owner ของ Safe และไม่ใช่ deployer
- [ ] **Deployer wallet** สร้างใหม่ ใช้กับงานนี้งานเดียว และเติม ETH บน Arbitrum ไว้จ่าย gas
      หลัง deploy เสร็จ wallet นี้จะไม่ถือสิทธิ์ใดๆ เหลืออยู่
- [ ] **LP receiver / Treasury receiver** แนะนำให้เป็น Safe ด้วย หรือจะใช้ Safe ตัวเดียวกันก็ได้
- [x] **`HUMAN_ID_SALT`** สุ่มยาวอย่างน้อย 32 ตัวอักษร เก็บเป็นความลับ และห้ามเปลี่ยนตลอดอายุ protocol

## ขั้น 2 — Dry run บน Arbitrum Sepolia

```bash
cp .env.release.example .env.release      # กรอกค่า Sepolia; เว้น USDT_ADDRESS ว่างเพื่อ deploy MockUSDT
# เพื่อทดสอบ ให้ตั้ง LAUNCH_TIME เป็นเวลาปัจจุบัน + 15 นาที และ TIMELOCK_MIN_DELAY_SECONDS=300
npx hardhat compile && npx hardhat test
CONFIRM_DEPLOY=arbitrumSepolia npx hardhat run scripts/deploy.ts --network arbitrumSepolia
npx hardhat run scripts/release-check.ts --network arbitrumSepolia   # ต้องจบด้วย "All release checks passed"
```

- [ ] รัน backend ด้วย `CHAIN_ID=421614` และ `PROTOCOL_CONTRACT=<protocol บน Sepolia>`
- [ ] ทำ user flow ครบ 1 รอบ: `faucet()` → challenge → attest → approve 1 USDT → `activateWallet` → mint 60 MYZ
- [ ] ทดสอบว่าก่อน `LAUNCH_TIME` ระบบ revert ด้วย "Not launched" และพอถึงเวลาก็ activate ได้
- [ ] ทดสอบ Safe: ลองหมุน attestation signer ผ่าน `verifier.setAttestationSigner` แล้วหมุนกลับ
- [ ] ทดสอบ pause: ให้ Safe เรียก `protocol.pause()` ยืนยันว่า mint และ activate ไม่ได้ แต่ withdraw และ transfer ยังได้
      จากนั้นเรียก `protocol.unpause()` และยืนยันว่า `getMaxMintable` ไม่เพิ่มระหว่าง pause (ไม่นับนาทีที่ pause)
- [ ] ทดสอบ Timelock: ให้ Safe ส่ง `schedule` แล้ว `execute` คำสั่ง `setReceivers` ด้วยค่าเดิม

## ขั้น 3 — ก่อนวัน deploy

- [x] ปรึกษาทนายเรื่อง พ.ร.ก. สินทรัพย์ดิจิทัล 2561 (ก.ล.ต.) และ PDPA เพราะ vital signal เป็นข้อมูลสุขภาพ
- [ ] ตรวจทาน white paper ฉบับสุดท้าย (`docs/whitepaper.md`)
- [ ] ตรวจว่า code, white paper และ metadata ไม่มีข้อมูลระบุตัวตน

## ขั้น 4 — Deploy Arbitrum One (31 ธ.ค. ก่อน 12:00)

```bash
# .env.release: CHAIN_ID=42161, USDT_ADDRESS=USDT0, LAUNCH_TIME=1798736400, TIMELOCK_MIN_DELAY_SECONDS=172800
CONFIRM_DEPLOY=arbitrumOne npx hardhat run scripts/deploy.ts --network arbitrumOne
npx hardhat run scripts/release-check.ts --network arbitrumOne
for c in <token> <verifier> <protocol> <timelock>; do npx hardhat verify --network arbitrumOne $c <args>; done
# Timelock: add --contract contracts/MyzcoinTimelock.sol:MyzcoinTimelock --constructor-args <file> (Sourcify is disabled: API v1 removed)
```

**เงื่อนไขหยุดทันที (Abort):** ถ้า `release-check` ขึ้น ✖ ตัวใดตัวหนึ่ง ให้หยุดและห้ามประกาศเปิดตัว โดยเฉพาะ
`tokenWiredToProtocol`, `protocolTokenMatch`, `protocolUsdtMatch`, `protocolVerifierMatch` และ
`humanVerifierIsSignatureVerifier` ถ้ามีเวลาเหลือให้ deploy ใหม่ทั้งชุด
เก็บไฟล์ `deployments/arbitrumOne-2027-release.json` ไว้เป็นหลักฐาน

## ขั้น 5 — Backend และ Frontend

**5.1 Identity**
- [x] ไม่ใช้ World ID / Orb / passport / KYC: `IDENTITY_PROVIDER=wallet` → `humanId` = salted hash ของ wallet address
      (1 wallet activate ได้ครั้งเดียว) + ตรวจชีพจรด้วยกล้อง 20 วินาที
- ข้อจำกัด: ไม่กัน Sybil คนเดียวเปิดหลาย wallet ได้ (wallet ละ 1 USDT) ตรวจชีพจรฝั่ง client ปลอมได้ (ดู white paper §8)

**5.2 Attestation signer ใน AWS KMS**
- [ ] สร้าง KMS key แบบ Asymmetric, KeySpec `ECC_SECG_P256K1`, KeyUsage `SIGN_VERIFY`
- [ ] IAM role ของ backend (`myzcoin-attestation-backend`) ให้สิทธิ์แค่ `kms:Sign` และ `kms:GetPublicKey` บน key นี้
- [ ] `cd backend && KMS_KEY_ID=... AWS_REGION=... npx tsx scripts/kms-address.ts` แล้วจด address ที่ได้
- [ ] `NEW_ATTESTATION_SIGNER=<address> npx hardhat run scripts/rotate-attestation-signer.ts --network arbitrumOne`
      แล้วอัปโหลดไฟล์ `deployments/arbitrumOne-safe-tx-rotate-attestation-signer.json` ใน Safe → Transaction Builder
      ให้ owner 2 คนเซ็นและ execute (มีผลทันที ไม่ผ่าน Timelock)
- [ ] เปลี่ยน backend ไปใช้ `KMS_KEY_ID` หลังจาก Safe tx execute แล้วเท่านั้น

**5.3 Backend** (`backend/`, Docker image + Redis)
- [ ] คัดลอก `backend/.env.example` เป็น `backend/.env` ใน secret manager ของ host แล้วกรอก:
      `HUMAN_ID_SALT` (ค่าเดียวกับ `.env.release`), `KMS_KEY_ID`, `AWS_REGION`, `IDENTITY_PROVIDER=wallet`, `REDIS_URL`,
      `CORS_ORIGINS=<โดเมนเว็บ>`, `TRUST_PROXY=1`
- [ ] Deploy: `docker compose up -d` (หรือ build `backend/Dockerfile` บน host ที่ใช้)
- [ ] `curl https://<api>/health` ต้องได้ `ok:true`, `chainId:42161`, `identityProvider:"wallet"`,
      และ `attestationSigner` ตรงกับ on-chain
- [ ] backend จะไม่ยอมเริ่มบน Arbitrum One ถ้าไม่มี Redis, CORS, ใช้ `IDENTITY_PROVIDER=dev` หรือใช้ private key แทน KMS
      (ยกเว้นตั้ง `ALLOW_LOCAL_SIGNER=true` ชั่วคราว)

**5.4 Frontend** (`frontend/`, static site)
- [ ] `VITE_NETWORK=arbitrumOne VITE_BACKEND_URL=https://<api> npm run build` แล้วอัปโหลด `frontend/dist/`
      ขึ้น static hosting (Cloudflare Pages / Vercel / Netlify) ที่มี HTTPS (กล้องใช้ได้เฉพาะ HTTPS)
- [ ] ทดสอบด้วยกระเป๋าจริง 1 ใบหลัง 00:00: ตรวจชีพจร → approve 1 USDT → activate → mint 60 MYZ

- [ ] ใส่ address จริงในตารางของ white paper (§7)
- [ ] Freeze code ตั้งแต่ตอนนี้ ห้ามแก้อะไรอีก

## ขั้น 6 — 31 ธ.ค. 23:30

```bash
npx hardhat run scripts/release-check.ts --network arbitrumOne   # ตรวจซ้ำ รวม sequencerClockDrift
curl -s https://<backend>/health
```

- [ ] เปิด monitoring: event `WalletActivated` และ `TimeMinted`, อัตรา error ของ `/auth/attest`, ส่วนต่างเวลา sequencer
- [ ] เตรียมผู้ถือ key ของ Safe อย่างน้อย 2 คนให้พร้อมตอบสนอง

## ขั้น 7 — 1 ม.ค. 00:00

- [ ] ยืนยันว่า `isLaunched() == true`
- [ ] ประกาศ white paper และเปิดหน้าเว็บ
- [ ] activate wallet ของ treasury เอง แล้ว mint 60 MYZ เพื่อใช้วางสภาพคล่องคู่ MYZ/USDT ครั้งแรก
      USDT มาจาก LP receiver (70% ของค่า activation) ตรวจ slippage ก่อนประกาศลิงก์ pool

## เหตุฉุกเฉิน

| เหตุการณ์ | สิ่งที่ต้องทำ | ใช้เวลา |
|---|---|---|
| พบ bug หรือมีพฤติกรรมผิดปกติ | Safe (2/3) เรียก `protocol.pause()` เพื่อหยุด activate, mint และ deposit ส่วน withdraw และ transfer ยังทำงานตามปกติ นาทีระหว่าง pause จะไม่ถูกนับเป็นสิทธิ์ mint หรือ deposit | ทันที |
| attestation signer key รั่ว | verifier เป็นของ Timelock แล้ว (1 ม.ค. 2027) 1) Safe เรียก `protocol.pause()` ทันที 2) `NEW_ATTESTATION_SIGNER=0x… npx hardhat run scripts/rotate-attestation-signer.ts --network arbitrumOne` แล้ว Safe เซ็นไฟล์ `…-1-schedule.json` 3) รอ 48 ชม. แล้วเซ็น `…-2-execute.json` 4) เปลี่ยน key ใน backend แล้ว `unpause()` ระหว่าง pause ผู้ใช้ยัง withdraw และ transfer ได้ | 48 ชม. |
| backend มีปัญหา | ปิด `/auth/attest` ชั่วคราว ระบบจะ activate wallet ใหม่ไม่ได้ แต่ mint, transfer และ withdraw ยังทำงานตามปกติ | ทันที |
| ต้องเปลี่ยน verifier หรือ receiver | Safe ส่ง `schedule` ผ่าน Timelock แล้วรอ 48 ชม. จึง `execute` | 48 ชม. |
| พบ bug ที่ต้องแก้ code | สั่ง `pause()` ก่อน แล้ว deploy ชุดใหม่และย้ายผู้ใช้ (contract upgrade ไม่ได้) | หลายวัน |

## ย้ายเจ้าของ verifier จาก Safe ไปให้ Timelock (48 ชม.)

**ทำแล้ว** 1 ม.ค. 2027 01:07 (UTC+7) Safe nonce 4, tx `0x8c0191fca0804fc373a744fd27c8734524d3af4db043f1f6ef74316afd5e2b5d`
`verifier.owner()` = Timelock และ release-check ผ่านทุกข้อ (`verifierOwner: timelock`)

**ข้อควรระวังตอน execute:** owner ที่กด Execute ต้องมี ETH บน Arbitrum One ถ้าไม่มี ธุรกรรมจะค้างและลายเซ็นของคนที่สองจะไม่ถูกบันทึก
ให้เซ็นอย่างเดียวก่อน แล้วให้ owner ที่มี ETH เป็นคนกด Execute

ทำให้การเปลี่ยน attestation signer ต้องประกาศล่วงหน้า 48 ชม. ถ้า Safe ถูกยึด คนร้ายจะเปลี่ยน signer ทันทีไม่ได้

1. `npx hardhat run scripts/transfer-verifier-to-timelock.ts --network arbitrumOne` สคริปต์ตรวจ Timelock บน chain
   (delay, role ของ Safe, เป็น owner ของ protocol) แล้วเขียน `deployments/arbitrumOne-safe-tx-verifier-to-timelock.json`
2. Safe{Wallet} → Transaction Builder → ลากไฟล์เข้าไป ตรวจว่า `to` = verifier `0x1320…347e`,
   method `transferOwnership`, `newOwner` = Timelock `0x8375…76e3` และ calldata
   `0xf2fde38b0000000000000000000000008375cc19f684ffe3dff6b1ee2f36df66664f76e3`
   (verifier ใช้ `Ownable` แบบขั้นเดียว ถ้า address ผิดจะเอาคืนไม่ได้)
3. owner 2 ใน 3 เซ็นและ execute แล้วตรวจ `verifier.owner()` = Timelock
4. รัน `scripts/release-check.ts` อีกครั้ง `verifierOwnedByGovernance` ต้องผ่านและ `verifierOwner: timelock`
