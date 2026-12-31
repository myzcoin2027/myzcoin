import type { HardhatRuntimeEnvironment } from "hardhat/types";

export const ARBITRUM_ONE_USDT0 = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9";
export const RELEASE_TARGET_ISO = "2027-01-01T00:00:00+07:00";
export const RELEASE_LAUNCH_TIME = BigInt(Date.parse(RELEASE_TARGET_ISO) / 1000); // 1798736400
export const EXPECTED_MAX_SUPPLY = 83_000_000n * 31_536_000n * 10n ** 18n;
export const MAINNET_MIN_TIMELOCK_DELAY = 48n * 3600n;

const NETWORKS: Record<string, { name: string; live: boolean; mainnet: boolean }> = {
  "42161": { name: "arbitrumOne", live: true, mainnet: true },
  "421614": { name: "arbitrumSepolia", live: true, mainnet: false },
  "31337": { name: "local", live: false, mainnet: false },
};

/** Contracts that must never reach a live network. MockUSDT is additionally banned on mainnet. */
const LIVE_FORBIDDEN = ["MockVitalHumanVerifier", "MyzcoinTokenHarness"];

export interface ReleaseConfig {
  chainId: bigint;
  networkName: string;
  isLive: boolean;
  isMainnet: boolean;
  usdtAddress?: string;
  lpReceiver: string;
  treasuryReceiver: string;
  safe: string;
  safeThreshold: number;
  safeOwnerCount: number;
  /** Expected Safe owners; verified on-chain by release-check when set. */
  safeOwners: string[];
  timelockMinDelay: bigint;
  attestationSigner: string;
  launchTime: bigint;
  maxClockDriftSeconds: number;
}

export interface Deployment {
  network: string;
  chainId: string;
  deployer: string;
  deployedAt: string;
  launchTime: string;
  safe: string;
  attestationSigner: string;
  usdtIsMock: boolean;
  contracts: {
    usdt: string;
    token: string;
    verifier: string;
    protocol: string;
    timelock: string;
  };
  txs: Record<string, string>;
}

export function assertDeployable(contractName: string, cfg: Pick<ReleaseConfig, "isLive" | "isMainnet">): void {
  if (cfg.isLive && LIVE_FORBIDDEN.includes(contractName)) {
    throw new Error(`${contractName} must never be deployed to a live network`);
  }
  if (cfg.isMainnet && contractName === "MockUSDT") throw new Error("MockUSDT must never be deployed to mainnet");
}

function address(env: NodeJS.ProcessEnv, key: string, isAddress: (v: string) => boolean): string {
  const v = env[key]?.trim();
  if (!v || !isAddress(v) || /^0x0{40}$/i.test(v)) throw new Error(`${key} must be a non-zero address`);
  return v;
}

export function loadReleaseConfig(
  hre: HardhatRuntimeEnvironment,
  chainId: bigint,
  env: NodeJS.ProcessEnv = process.env,
): ReleaseConfig {
  const { ethers } = hre;
  const known = NETWORKS[chainId.toString()];
  if (!known) throw new Error(`Unsupported chainId ${chainId}`);
  if (env.CHAIN_ID && BigInt(env.CHAIN_ID) !== chainId) {
    throw new Error(`CHAIN_ID=${env.CHAIN_ID} does not match connected chain ${chainId}`);
  }
  const isAddr = (v: string) => ethers.isAddress(v);
  const getAddr = (k: string) => ethers.getAddress(address(env, k, isAddr));

  const usdtRaw = env.USDT_ADDRESS?.trim();
  const usdtAddress = usdtRaw ? ethers.getAddress(address(env, "USDT_ADDRESS", isAddr)) : undefined;
  if (known.mainnet && usdtAddress !== ARBITRUM_ONE_USDT0) {
    throw new Error(`USDT_ADDRESS on Arbitrum One must be USDT0 ${ARBITRUM_ONE_USDT0}`);
  }

  if (!env.LAUNCH_TIME) throw new Error("LAUNCH_TIME is required");
  const launchTime = BigInt(env.LAUNCH_TIME);
  if (known.mainnet && launchTime !== RELEASE_LAUNCH_TIME) {
    throw new Error(`LAUNCH_TIME on mainnet must be ${RELEASE_LAUNCH_TIME} (${RELEASE_TARGET_ISO})`);
  }

  const timelockMinDelay = BigInt(env.TIMELOCK_MIN_DELAY_SECONDS ?? MAINNET_MIN_TIMELOCK_DELAY);
  if (known.mainnet && timelockMinDelay < MAINNET_MIN_TIMELOCK_DELAY) {
    throw new Error("TIMELOCK_MIN_DELAY_SECONDS must be >= 172800 (48h) on mainnet");
  }

  const cfg: ReleaseConfig = {
    chainId,
    networkName: known.name,
    isLive: known.live,
    isMainnet: known.mainnet,
    usdtAddress,
    lpReceiver: getAddr("LP_RECEIVER_ADDRESS"),
    treasuryReceiver: getAddr("TREASURY_RECEIVER_ADDRESS"),
    safe: getAddr("SAFE_ADDRESS"),
    safeThreshold: Number(env.SAFE_THRESHOLD ?? 2),
    safeOwnerCount: Number(env.SAFE_OWNER_COUNT ?? 3),
    safeOwners: (env.SAFE_OWNERS ?? "")
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean)
      .map((a) => ethers.getAddress(a)),
    timelockMinDelay,
    attestationSigner: getAddr("ATTESTATION_SIGNER_ADDRESS"),
    launchTime,
    maxClockDriftSeconds: Number(env.MAX_CLOCK_DRIFT_SECONDS ?? 120),
  };
  if (cfg.safe === cfg.attestationSigner) throw new Error("SAFE_ADDRESS and ATTESTATION_SIGNER_ADDRESS must differ");
  if (cfg.safeOwners.includes(cfg.safe)) throw new Error("SAFE_ADDRESS must be the Safe contract, not one of SAFE_OWNERS");
  if (known.mainnet && cfg.safeOwners.length !== cfg.safeOwnerCount) {
    throw new Error("SAFE_OWNERS must list every Safe owner on mainnet");
  }
  return cfg;
}

export async function deployRelease(
  hre: HardhatRuntimeEnvironment,
  cfg: ReleaseConfig,
  log: (msg: string) => void = console.log,
): Promise<Deployment> {
  const { ethers } = hre;
  const [deployer] = await ethers.getSigners();
  const txs: Record<string, string> = {};

  if (deployer.address === cfg.safe || deployer.address === cfg.attestationSigner) {
    throw new Error("Deployer must be a fresh wallet distinct from the Safe and the attestation signer");
  }
  const latest = await ethers.provider.getBlock("latest");
  if (cfg.isLive && BigInt(latest!.timestamp) >= cfg.launchTime) {
    throw new Error("LAUNCH_TIME has already passed; deploy must happen before launch");
  }
  if (cfg.isLive && (await ethers.provider.getCode(cfg.safe)) === "0x") {
    throw new Error(`SAFE_ADDRESS ${cfg.safe} has no code on this chain; create the Safe first`);
  }

  const deploy = async (name: string, args: unknown[]) => {
    assertDeployable(name, cfg);
    const c = await ethers.deployContract(name, args);
    await c.waitForDeployment();
    txs[`deploy${name}`] = c.deploymentTransaction()!.hash;
    log(`  ✔ ${name} -> ${await c.getAddress()}`);
    return c;
  };
  const send = async (label: string, p: Promise<{ hash: string; wait: () => Promise<unknown> }>) => {
    const tx = await p;
    await tx.wait();
    txs[label] = tx.hash;
    log(`  ✔ ${label}`);
  };

  log(`Deploying Myzcoin (MYZ) to ${cfg.networkName} (chainId ${cfg.chainId}) from ${deployer.address}`);

  let usdt = cfg.usdtAddress;
  const usdtIsMock = !usdt;
  if (usdt) {
    if ((await ethers.provider.getCode(usdt)) === "0x") throw new Error(`USDT_ADDRESS ${usdt} has no code`);
    const decimals = await (await ethers.getContractAt("MockUSDT", usdt)).decimals();
    if (decimals !== 6n) throw new Error(`USDT at ${usdt} has ${decimals} decimals; expected 6`);
  } else {
    usdt = await (await deploy("MockUSDT", [])).getAddress();
  }

  const token = await deploy("MyzcoinToken", [deployer.address]);
  const verifier = await deploy("SignatureVitalHumanVerifier", [
    deployer.address,
    cfg.attestationSigner,
    ethers.ZeroAddress,
  ]);
  const protocol = await deploy("MyzcoinProtocol", [
    deployer.address,
    usdt,
    await token.getAddress(),
    await verifier.getAddress(),
    cfg.lpReceiver,
    cfg.treasuryReceiver,
    cfg.launchTime,
  ]);
  const timelock = await deploy("MyzcoinTimelock", [cfg.timelockMinDelay, [cfg.safe], [cfg.safe]]);

  const protocolAddr = await protocol.getAddress();
  const tokenC = await ethers.getContractAt("MyzcoinToken", await token.getAddress());
  const verifierC = await ethers.getContractAt("SignatureVitalHumanVerifier", await verifier.getAddress());
  const protocolC = await ethers.getContractAt("MyzcoinProtocol", protocolAddr);

  await send("token.setProtocolContract", tokenC.setProtocolContract(protocolAddr));
  await send("verifier.setProtocolContract", verifierC.setProtocolContract(protocolAddr));
  await send("protocol.setPauseGuardian(safe)", protocolC.setPauseGuardian(cfg.safe));
  await send("token.renounceOwnership", tokenC.renounceOwnership());
  await send("protocol.transferOwnership(timelock)", protocolC.transferOwnership(await timelock.getAddress()));
  await send("verifier.transferOwnership(safe)", verifierC.transferOwnership(cfg.safe));

  return {
    network: cfg.networkName,
    chainId: cfg.chainId.toString(),
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    launchTime: cfg.launchTime.toString(),
    safe: cfg.safe,
    attestationSigner: cfg.attestationSigner,
    usdtIsMock,
    contracts: {
      usdt,
      token: await token.getAddress(),
      verifier: await verifier.getAddress(),
      protocol: protocolAddr,
      timelock: await timelock.getAddress(),
    },
    txs,
  };
}

export interface ReleaseCheckResult {
  network: string;
  chainId: string;
  checkedAt: string;
  releaseTarget: string;
  contracts: Deployment["contracts"];
  info: Record<string, string | number | boolean>;
  checks: Record<string, boolean>;
  skipped: string[];
  abortReasons: string[];
  ok: boolean;
}

/** Playbook abort criteria — any false here means STOP the release. */
export const CRITICAL_CHECKS = [
  "tokenWiredToProtocol",
  "protocolTokenMatch",
  "protocolUsdtMatch",
  "protocolVerifierMatch",
  "humanVerifierIsSignatureVerifier",
] as const;

export async function runReleaseCheck(
  hre: HardhatRuntimeEnvironment,
  dep: Deployment,
  cfg: ReleaseConfig,
): Promise<ReleaseCheckResult> {
  const { ethers, artifacts } = hre;
  const c = dep.contracts;
  const eq = (a: string, b: string) => ethers.getAddress(a) === ethers.getAddress(b);
  const checks: Record<string, boolean> = {};
  const info: Record<string, string | number | boolean> = {};
  const skipped: string[] = [];

  const token = await ethers.getContractAt("MyzcoinToken", c.token);
  const protocol = await ethers.getContractAt("MyzcoinProtocol", c.protocol);
  const verifier = await ethers.getContractAt("SignatureVitalHumanVerifier", c.verifier);
  const usdt = await ethers.getContractAt("MockUSDT", c.usdt);
  const timelock = await ethers.getContractAt("MyzcoinTimelock", c.timelock);

  // Network
  checks.chainIdMatch = (await ethers.provider.getNetwork()).chainId === cfg.chainId && dep.chainId === cfg.chainId.toString();

  // Token identity & supply
  checks.tokenName = (await token.name()) === "Myzcoin";
  checks.tokenSymbol = (await token.symbol()) === "MYZ";
  checks.tokenDecimals18 = (await token.decimals()) === 18n;
  checks.maxSupply = (await token.MAX_SUPPLY()) === EXPECTED_MAX_SUPPLY;
  checks.tokenBytecodeMatch =
    (await ethers.provider.getCode(c.token)) === (await artifacts.readArtifact("MyzcoinToken")).deployedBytecode;

  // Wiring (playbook abort criteria)
  checks.tokenWiredToProtocol = eq(await token.protocolContract(), c.protocol);
  checks.protocolTokenMatch = eq(await protocol.myzcoinToken(), c.token);
  checks.protocolUsdtMatch = eq(await protocol.usdt(), c.usdt);
  const liveVerifier = await protocol.humanVerifier();
  checks.protocolVerifierMatch = eq(liveVerifier, c.verifier);
  const liveVerifierCode = await ethers.provider.getCode(liveVerifier);
  checks.humanVerifierIsSignatureVerifier =
    liveVerifierCode === (await artifacts.readArtifact("SignatureVitalHumanVerifier")).deployedBytecode &&
    liveVerifierCode !== (await artifacts.readArtifact("MockVitalHumanVerifier")).deployedBytecode;
  checks.verifierWiredToProtocol = eq(await verifier.protocolContract(), c.protocol);
  checks.attestationSignerMatch = eq(await verifier.attestationSigner(), cfg.attestationSigner);
  checks.attestationSignerNotDeployer = !eq(cfg.attestationSigner, dep.deployer);

  // Settlement token
  checks.usdtDecimals6 = (await usdt.decimals()) === 6n;
  if (cfg.isMainnet) {
    checks.usdtIsUsdt0 = eq(c.usdt, ARBITRUM_ONE_USDT0);
    checks.usdtNotMock = !dep.usdtIsMock;
  }
  info.usdtSymbol = await usdt.symbol();

  // Economics
  checks.activationFee1Usdt = (await protocol.ACTIVATION_FEE()) === 1_000_000n;
  checks.feeSplit70_30 = (await protocol.LP_SHARE_BPS()) === 7_000n && (await protocol.TREASURY_SHARE_BPS()) === 3_000n;
  checks.receiversMatch =
    eq(await protocol.lpReceiver(), cfg.lpReceiver) && eq(await protocol.treasuryReceiver(), cfg.treasuryReceiver);

  // Launch
  const launchTime = await protocol.launchTime();
  checks.launchTimeMatch = launchTime === cfg.launchTime;
  if (cfg.isMainnet) checks.launchTimeIsReleaseTarget = launchTime === RELEASE_LAUNCH_TIME;
  const latest = await ethers.provider.getBlock("latest");
  const chainNow = BigInt(latest!.timestamp);
  info.launchTimeIso = new Date(Number(launchTime) * 1000).toISOString();
  info.isLaunched = await protocol.isLaunched();
  info.secondsUntilLaunch = Number(launchTime > chainNow ? launchTime - chainNow : 0n);

  // Emergency pause
  checks.pauseGuardianIsSafe = eq(await protocol.pauseGuardian(), cfg.safe);
  checks.protocolNotPaused = !(await protocol.paused());
  checks.noPausedTimeRecorded = (await protocol.totalPausedDuration()) === 0n && (await protocol.pausedAt()) === 0n;

  // Ownership
  checks.tokenOwnershipRenounced = (await token.owner()) === ethers.ZeroAddress;
  checks.protocolOwnedByTimelock = eq(await protocol.owner(), c.timelock);
  // Deployed Safe-owned; may later move to the Timelock (scripts/transfer-verifier-to-timelock.ts).
  const verifierOwner = await verifier.owner();
  checks.verifierOwnedByGovernance = eq(verifierOwner, cfg.safe) || eq(verifierOwner, c.timelock);
  info.verifierOwner = eq(verifierOwner, c.timelock) ? "timelock" : eq(verifierOwner, cfg.safe) ? "safe" : verifierOwner;
  const minDelay = await timelock.getMinDelay();
  info.timelockMinDelaySeconds = Number(minDelay);
  checks.timelockMinDelay = minDelay >= cfg.timelockMinDelay;
  const [proposer, executor, canceller, admin] = await Promise.all([
    timelock.PROPOSER_ROLE(),
    timelock.EXECUTOR_ROLE(),
    timelock.CANCELLER_ROLE(),
    timelock.DEFAULT_ADMIN_ROLE(),
  ]);
  checks.timelockSafeRoles =
    (await timelock.hasRole(proposer, cfg.safe)) &&
    (await timelock.hasRole(executor, cfg.safe)) &&
    (await timelock.hasRole(canceller, cfg.safe));
  checks.timelockNoDeployerRoles = !(
    (await timelock.hasRole(admin, dep.deployer)) ||
    (await timelock.hasRole(proposer, dep.deployer)) ||
    (await timelock.hasRole(executor, dep.deployer))
  );
  checks.timelockSelfAdministered = await timelock.hasRole(admin, c.timelock);

  // Safe 2-of-3
  if (cfg.isLive) {
    const safeCode = await ethers.provider.getCode(cfg.safe);
    checks.safeDeployed = safeCode !== "0x";
    if (checks.safeDeployed) {
      const safe = new ethers.Contract(
        cfg.safe,
        ["function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])"],
        ethers.provider,
      );
      const [threshold, owners] = await Promise.all([safe.getThreshold(), safe.getOwners()]);
      info.safeThreshold = Number(threshold);
      info.safeOwners = (owners as string[]).join(",");
      checks.safeThreshold = Number(threshold) === cfg.safeThreshold;
      checks.safeOwnerCount = (owners as string[]).length === cfg.safeOwnerCount;
      if (cfg.safeOwners.length) {
        checks.safeOwnersMatch = cfg.safeOwners.every((x) => (owners as string[]).some((o) => eq(o, x)));
      }
      checks.safeOwnersExcludeHotKeys = !(owners as string[]).some(
        (o) => eq(o, dep.deployer) || eq(o, cfg.attestationSigner),
      );
    }
    const drift = Math.abs(Number(chainNow) - Math.floor(Date.now() / 1000));
    info.clockDriftSeconds = drift;
    checks.sequencerClockDrift = drift <= cfg.maxClockDriftSeconds;
  } else {
    skipped.push("safe (local network)", "sequencerClockDrift (local network)");
  }

  const abortReasons = Object.entries(checks)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  return {
    network: cfg.networkName,
    chainId: cfg.chainId.toString(),
    checkedAt: new Date().toISOString(),
    releaseTarget: RELEASE_TARGET_ISO,
    contracts: c,
    info,
    checks,
    skipped,
    abortReasons,
    ok: abortReasons.length === 0,
  };
}

export function deploymentPath(network: string, kind: "deploy" | "check"): string {
  return kind === "deploy" ? `deployments/${network}-2027-release-deploy.json` : `deployments/${network}-2027-release.json`;
}
