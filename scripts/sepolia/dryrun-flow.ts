/**
 * TESTNET ONLY. End-to-end dry run on Arbitrum Sepolia against a running backend:
 * pre-launch revert -> launch -> challenge/attest -> approve 1 USDT -> activate -> mint 60 MIN
 * -> Safe pause/unpause -> Safe signer rotation -> Safe+Timelock admin change -> final state.
 */
import hre from "hardhat";
import fs from "node:fs";
import { ethers } from "ethers";
import { execSafeTx } from "./safe";
import type { Deployment } from "../lib/release";

const MIN = 10n ** 18n;
const USDT = 1_000_000n;
const BACKEND = process.env.BACKEND_URL ?? "http://127.0.0.1:8788";
const results: Array<[string, boolean, string?]> = [];
const record = (name: string, ok: boolean, detail?: string) => {
  results.push([name, ok, detail]);
  console.log(`${ok ? "✔" : "✖"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`Dry run step failed: ${name}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(path: string, body: unknown) {
  const res = await fetch(BACKEND + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(`${path} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

/** Simulates a ~13s heart-rate capture that starts after the challenge was issued. */
async function attest(wallet: string, subjectId: string) {
  const ch = await post("/auth/challenge", { walletAddress: wallet, chainId: 421614 });
  const samples: { t: number; bpm: number }[] = [];
  for (let i = 0; i < 26; i++) {
    await sleep(480 + ((i * 37) % 23));
    samples.push({ t: Date.now(), bpm: 72 + 3 * Math.sin(i / 3) + (i % 2 ? 0.4 : -0.4) });
  }
  return post("/auth/attest", { challengeId: ch.challengeId, walletAddress: wallet, subjectId, samples });
}

async function expectRevert(p: Promise<unknown>, iface: ethers.Interface, expected: string): Promise<string> {
  try {
    await p;
  } catch (e: any) {
    const data = e?.data ?? e?.info?.error?.data ?? e?.error?.data;
    let reason = e?.reason ?? "";
    if (!reason && typeof data === "string" && data.length >= 10) {
      try {
        reason = iface.parseError(data)?.name ?? "";
      } catch {
        /* unknown */
      }
    }
    const text = `${reason} ${e?.shortMessage ?? ""} ${e?.message ?? ""}`;
    if (text.includes(expected)) return expected;
    throw new Error(`Expected revert "${expected}", got: ${text.slice(0, 300)}`);
  }
  throw new Error(`Expected revert "${expected}" but call succeeded`);
}

async function main() {
  const provider = hre.ethers.provider;
  if ((await provider.getNetwork()).chainId !== 421614n) throw new Error("Arbitrum Sepolia only");
  const env = process.env;
  const dep = JSON.parse(fs.readFileSync("deployments/arbitrumSepolia-2027-release-deploy.json", "utf8")) as Deployment;
  const [deployer] = await hre.ethers.getSigners();
  const owners = [1, 2, 3].map((i) => new ethers.Wallet(env[`TEST_SAFE_OWNER_${i}_PRIVATE_KEY`]!, provider));
  const user = new ethers.Wallet(env.TEST_USER_PRIVATE_KEY!, provider);

  const protocol = await hre.ethers.getContractAt("ChronoMinuteProtocol", dep.contracts.protocol);
  const token = await hre.ethers.getContractAt("ChronoMinuteToken", dep.contracts.token);
  const usdt = await hre.ethers.getContractAt("MockUSDT", dep.contracts.usdt);
  const verifier = await hre.ethers.getContractAt("SignatureVitalHumanVerifier", dep.contracts.verifier);
  const timelock = await hre.ethers.getContractAt("MincoinTimelock", dep.contracts.timelock);
  const iface = protocol.interface;

  // Gas for the test user and the Safe executor (owner 1).
  for (const [w, amt] of [[user.address, "0.003"], [owners[0].address, "0.002"]] as const) {
    if ((await provider.getBalance(w)) < ethers.parseEther(amt) / 2n) {
      await (await deployer.sendTransaction({ to: w, value: ethers.parseEther(amt) })).wait();
    }
  }
  record("fund test user + Safe executor", true);

  const u = (c: any) => c.connect(user);
  if ((await usdt.balanceOf(user.address)) < USDT) await (await u(usdt).faucet()).wait();
  await (await u(usdt).approve(dep.contracts.protocol, USDT)).wait();
  record("MockUSDT faucet + approve exactly 1 USDT", (await usdt.allowance(user.address, dep.contracts.protocol)) === USDT);

  const subject = `dryrun-${user.address}`;
  if (!(await protocol.isLaunched())) {
    const early = await attest(user.address, subject);
    await expectRevert(u(protocol).activateWallet.staticCall(early.proof), iface, "Not launched");
    record("activation blocked before launchTime", true, "reverted: Not launched");
    const launch = Number(await protocol.launchTime());
    for (;;) {
      const now = (await provider.getBlock("latest"))!.timestamp;
      if (now >= launch) break;
      console.log(`  waiting for launch: ${launch - now}s`);
      await sleep(Math.min(30, launch - now + 2) * 1000);
    }
  }
  record("protocol launched on schedule", await protocol.isLaunched());

  if ((await protocol.users(user.address)).activated) {
    record("activation + 60 MIN mint (already completed in an earlier run)", (await token.balanceOf(user.address)) >= 59n * MIN);
  } else {
    const lpBefore = await usdt.balanceOf(await protocol.lpReceiver());
    const trBefore = await usdt.balanceOf(await protocol.treasuryReceiver());
    const proof = await attest(user.address, subject);
    record("backend challenge -> attest", ethers.isHexString(proof.proof), `humanId ${proof.humanId.slice(0, 10)}…`);
    const actRcpt = await (await u(protocol).activateWallet(proof.proof)).wait();
    const lpGain = (await usdt.balanceOf(await protocol.lpReceiver())) - lpBefore;
    const trGain = (await usdt.balanceOf(await protocol.treasuryReceiver())) - trBefore;
    record("activateWallet with backend proof", actRcpt!.status === 1, `tx ${actRcpt!.hash}`);
    record("fee split 0.7 LP / 0.3 treasury", lpGain === 700_000n && trGain === 300_000n);
    await expectRevert(u(protocol).activateWallet.staticCall(proof.proof), iface, "Already activated");
    record("proof replay rejected", true);

    const mintRcpt = await (await u(protocol).mintFromTime(60n * MIN)).wait();
    record("mint 60 MIN", (await token.balanceOf(user.address)) === 60n * MIN, `tx ${mintRcpt!.hash}`);
    await expectRevert(u(protocol).mintFromTime.staticCall(MIN), iface, "Exceeds time-based mint cap");
    record("no extra mint before next minute", true);
  }

  const executor = owners[0];
  if (!(await protocol.paused())) {
    await execSafeTx(dep.safe, dep.contracts.protocol, iface.encodeFunctionData("pause"), [owners[0], owners[1]], executor);
  }
  record("Safe 2/3 pause()", await protocol.paused());
  await expectRevert(u(protocol).mintFromTime.staticCall(MIN), iface, "EnforcedPause");
  const before = await token.balanceOf(owners[2].address);
  await (await u(token).transfer(owners[2].address, MIN)).wait();
  record("paused: mint blocked, MIN transfer still works", (await token.balanceOf(owners[2].address)) === before + MIN);
  const frozenMintable = await protocol.getMaxMintable(user.address);
  const pausedBefore = await protocol.totalPausedDuration();
  await sleep(70_000);
  record("paused: accrual frozen (>60s paused)", (await protocol.getMaxMintable(user.address)) === frozenMintable,
    `${ethers.formatEther(frozenMintable)} MIN`);
  await execSafeTx(dep.safe, dep.contracts.protocol, iface.encodeFunctionData("unpause"), [owners[1], owners[2]], executor);
  record("Safe 2/3 unpause()", !(await protocol.paused()));
  const pausedAfter = await protocol.totalPausedDuration();
  const ui = await protocol.users(user.address);
  const now = BigInt((await provider.getBlock("latest"))!.timestamp);
  const expected = ((now - ui.lastMintTimestamp - (pausedAfter - ui.pausedSnapshotAtMint)) / 60n) * MIN;
  record("unpause: paused seconds excluded from accrual",
    pausedAfter - pausedBefore >= 70n && (await protocol.pausedAt()) === 0n && (await protocol.getMaxMintable(user.address)) === expected,
    `paused +${pausedAfter - pausedBefore}s, mintable ${ethers.formatEther(expected)} MIN`);

  const vIface = verifier.interface;
  const tempSigner = ethers.Wallet.createRandom().address;
  await execSafeTx(dep.safe, dep.contracts.verifier, vIface.encodeFunctionData("setAttestationSigner", [tempSigner]), [owners[0], owners[2]], executor);
  const rotated = (await verifier.attestationSigner()) === tempSigner;
  await execSafeTx(dep.safe, dep.contracts.verifier, vIface.encodeFunctionData("setAttestationSigner", [dep.attestationSigner]), [owners[0], owners[1]], executor);
  record("Safe signer rotation (immediate) and restore", rotated && (await verifier.attestationSigner()) === dep.attestationSigner);

  const lp = await protocol.lpReceiver();
  const tr = await protocol.treasuryReceiver();
  const call = iface.encodeFunctionData("setReceivers", [lp, tr]);
  const salt = ethers.id(`dryrun-${Date.now()}`);
  const delay = await timelock.getMinDelay();
  const tIface = timelock.interface;
  await execSafeTx(dep.safe, dep.contracts.timelock, tIface.encodeFunctionData("schedule", [dep.contracts.protocol, 0, call, ethers.ZeroHash, salt, delay]), [owners[0], owners[1]], executor);
  const opId = await timelock.hashOperation(dep.contracts.protocol, 0, call, ethers.ZeroHash, salt);
  await expectRevert(
    timelock.connect(executor).execute.staticCall(dep.contracts.protocol, 0, call, ethers.ZeroHash, salt),
    tIface,
    "AccessControlUnauthorizedAccount",
  );
  record("Timelock schedule via Safe; direct execute by an EOA refused", await timelock.isOperationPending(opId));
  const readyAt = Number(await timelock.getTimestamp(opId));
  for (;;) {
    const now = (await provider.getBlock("latest"))!.timestamp;
    if (now >= readyAt) break;
    console.log(`  timelock delay: ${readyAt - now}s remaining`);
    await sleep(Math.min(60, readyAt - now + 2) * 1000);
  }
  await execSafeTx(dep.safe, dep.contracts.timelock, tIface.encodeFunctionData("execute", [dep.contracts.protocol, 0, call, ethers.ZeroHash, salt]), [owners[1], owners[2]], executor);
  record("Timelock execute via Safe after delay", await timelock.isOperationDone(opId), `delay ${delay}s`);

  fs.writeFileSync(
    "deployments/arbitrumSepolia-dryrun.json",
    JSON.stringify({ at: new Date().toISOString(), testUser: user.address, results }, null, 2) + "\n",
  );
  console.log(`\n✔ Dry run complete: ${results.length} steps passed`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
