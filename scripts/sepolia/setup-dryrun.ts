/**
 * TESTNET ONLY. Creates throwaway keys (Safe owners, attestation signer, test user) and a 2-of-3 Safe on
 * Arbitrum Sepolia, then writes .env.sepolia for the dry run. Never use these keys on mainnet.
 */
import hre from "hardhat";
import fs from "node:fs";
import * as dotenv from "dotenv";
import { FACTORY_ABI, SAFE_ABI, SAFE_FALLBACK_HANDLER, SAFE_L2_SINGLETON, SAFE_PROXY_FACTORY } from "./safe";

const OUT = ".env.sepolia";

async function main() {
  const { ethers } = hre;
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 421614n) throw new Error("setup-dryrun is for Arbitrum Sepolia only");
  if (fs.existsSync(OUT)) {
    console.log(`${OUT} already exists; reusing it.`);
    return;
  }
  const release = dotenv.parse(fs.readFileSync(".env.release"));
  const [deployer] = await ethers.getSigners();

  const owners = [0, 1, 2].map(() => ethers.Wallet.createRandom());
  const attestor = ethers.Wallet.createRandom();
  const testUser = ethers.Wallet.createRandom();

  const safeIface = new ethers.Interface(SAFE_ABI);
  const initializer = safeIface.encodeFunctionData("setup", [
    owners.map((o) => o.address),
    2,
    ethers.ZeroAddress,
    "0x",
    SAFE_FALLBACK_HANDLER,
    ethers.ZeroAddress,
    0,
    ethers.ZeroAddress,
  ]);
  const factory = new ethers.Contract(SAFE_PROXY_FACTORY, FACTORY_ABI, deployer);
  const receipt = await (await factory.createProxyWithNonce(SAFE_L2_SINGLETON, initializer, BigInt(Date.now()))).wait();
  const created = receipt!.logs
    .map((l: { topics: string[]; data: string }) => {
      try {
        return factory.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .find((e: { name: string } | null) => e?.name === "ProxyCreation");
  const safeAddress: string = created!.args.proxy;
  const safe = new ethers.Contract(safeAddress, SAFE_ABI, ethers.provider);
  console.log(`Safe ${safeAddress} threshold=${await safe.getThreshold()} owners=${(await safe.getOwners()).length}`);

  const lines = [
    "# TESTNET ONLY (Arbitrum Sepolia dry run). Throwaway keys — never use on mainnet.",
    "CHAIN_ID=421614",
    `ARBITRUM_SEPOLIA_RPC_URL=${release.ARBITRUM_SEPOLIA_RPC_URL}`,
    "USDT_ADDRESS=",
    `LP_RECEIVER_ADDRESS=${release.LP_RECEIVER_ADDRESS}`,
    `TREASURY_RECEIVER_ADDRESS=${release.TREASURY_RECEIVER_ADDRESS}`,
    `SAFE_ADDRESS=${safeAddress}`,
    "SAFE_THRESHOLD=2",
    "SAFE_OWNER_COUNT=3",
    "TIMELOCK_MIN_DELAY_SECONDS=300",
    `ATTESTATION_SIGNER_ADDRESS=${attestor.address}`,
    `ATTESTATION_SIGNER_PRIVATE_KEY=${attestor.privateKey}`,
    `HUMAN_ID_SALT=${ethers.hexlify(ethers.randomBytes(32))}`,
    `LAUNCH_TIME=${Math.floor(Date.now() / 1000) + 10 * 60}`,
    "MAX_CLOCK_DRIFT_SECONDS=120",
    ...owners.map((o, i) => `TEST_SAFE_OWNER_${i + 1}_PRIVATE_KEY=${o.privateKey}`),
    `TEST_USER_PRIVATE_KEY=${testUser.privateKey}`,
    "",
  ];
  fs.writeFileSync(OUT, lines.join("\n"), { mode: 0o600 });
  console.log(`Wrote ${OUT} (mode 600). Owners: ${owners.map((o) => o.address).join(", ")}`);
  console.log(`Test user: ${testUser.address}  Attestor: ${attestor.address}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
