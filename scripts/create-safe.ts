/**
 * Creates (or verifies) the governance Safe deterministically via the canonical SafeProxyFactory v1.4.1.
 * The address is predictable from SAFE_OWNERS + SAFE_THRESHOLD, and re-running never creates a duplicate.
 *   PREDICT_ONLY=1 npx hardhat run scripts/create-safe.ts --network arbitrumOne
 *   CONFIRM_SAFE=arbitrumOne npx hardhat run scripts/create-safe.ts --network arbitrumOne
 */
import hre from "hardhat";
import { ethers } from "ethers";
import { FACTORY_ABI, SAFE_ABI, SAFE_FALLBACK_HANDLER, SAFE_L2_SINGLETON, SAFE_PROXY_FACTORY } from "./sepolia/safe";

const SALT_NONCE = BigInt(ethers.id("mincoin-governance-safe-2027"));

async function main() {
  const provider = hre.ethers.provider;
  const owners = (process.env.SAFE_OWNERS ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((a) => ethers.getAddress(a));
  const threshold = Number(process.env.SAFE_THRESHOLD ?? 2);
  if (owners.length !== Number(process.env.SAFE_OWNER_COUNT ?? 3) || new Set(owners).size !== owners.length) {
    throw new Error("SAFE_OWNERS must list SAFE_OWNER_COUNT distinct addresses");
  }
  if (threshold < 2 || threshold > owners.length) throw new Error("SAFE_THRESHOLD must be >= 2 and <= owner count");

  const initializer = new ethers.Interface(SAFE_ABI).encodeFunctionData("setup", [
    owners, threshold, ethers.ZeroAddress, "0x", SAFE_FALLBACK_HANDLER, ethers.ZeroAddress, 0, ethers.ZeroAddress,
  ]);
  const factory = new ethers.Contract(
    SAFE_PROXY_FACTORY,
    [...FACTORY_ABI, "function proxyCreationCode() pure returns (bytes)"],
    provider,
  );
  const creationCode: string = await factory.proxyCreationCode();
  const initCode = ethers.concat([creationCode, ethers.AbiCoder.defaultAbiCoder().encode(["address"], [SAFE_L2_SINGLETON])]);
  const salt = ethers.keccak256(ethers.concat([ethers.keccak256(initializer), ethers.toBeHex(SALT_NONCE, 32)]));
  const predicted = ethers.getCreate2Address(SAFE_PROXY_FACTORY, salt, ethers.keccak256(initCode));
  const net = await provider.getNetwork();
  console.log(`Network ${hre.network.name} (${net.chainId})`);
  console.log(`Owners ${owners.join(", ")}  threshold ${threshold}/${owners.length}`);
  console.log(`Safe address: ${predicted}`);

  const verify = async () => {
    const safe = new ethers.Contract(predicted, SAFE_ABI, provider);
    const [t, o] = await Promise.all([safe.getThreshold(), safe.getOwners()]);
    const match =
      Number(t) === threshold && o.length === owners.length && owners.every((x) => (o as string[]).includes(x));
    console.log(`${match ? "✔" : "✖"} deployed Safe threshold=${t} owners=${(o as string[]).join(",")}`);
    if (!match) process.exitCode = 1;
  };

  if ((await provider.getCode(predicted)) !== "0x") {
    console.log("Safe already exists.");
    return verify();
  }
  if (process.env.PREDICT_ONLY) return;
  if (process.env.CONFIRM_SAFE !== hre.network.name) {
    throw new Error(`Set CONFIRM_SAFE=${hre.network.name} to create the Safe`);
  }
  const [payer] = await hre.ethers.getSigners();
  const tx = await factory.connect(payer).getFunction("createProxyWithNonce")(SAFE_L2_SINGLETON, initializer, SALT_NONCE);
  console.log(`tx ${tx.hash}`);
  await tx.wait();
  await verify();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
