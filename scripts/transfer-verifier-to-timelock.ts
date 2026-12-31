/**
 * Builds the Safe transaction that hands SignatureVitalHumanVerifier ownership from the Safe to MyzcoinTimelock,
 * so attestation-signer rotations become public for the Timelock delay (48 h) before they execute.
 * Writes a Safe Transaction Builder batch file; 2 of 3 owners sign it in app.safe.global. Sends nothing on-chain.
 *
 *   npx hardhat run scripts/transfer-verifier-to-timelock.ts --network arbitrumOne
 *
 * The verifier uses single-step Ownable: a wrong target is unrecoverable, so the target is read from the release
 * record and checked on-chain (Timelock bytecode, delay, Safe roles, self-administration) before the file is written.
 */
import fs from "node:fs";
import path from "node:path";
import { ethers, network } from "hardhat";

async function main() {
  const recordPath = path.join(__dirname, "..", "deployments", `${network.name}-2027-release-deploy.json`);
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  const safe = ethers.getAddress(record.safe);
  const timelockAddress = ethers.getAddress(record.contracts.timelock);
  const verifier = await ethers.getContractAt("SignatureVitalHumanVerifier", record.contracts.verifier);
  const protocol = await ethers.getContractAt("MyzcoinProtocol", record.contracts.protocol);
  const timelock = await ethers.getContractAt("MyzcoinTimelock", timelockAddress);

  const owner = ethers.getAddress(await verifier.owner());
  if (owner === timelockAddress) {
    console.log(`Verifier is already owned by the Timelock ${timelockAddress}; nothing to do.`);
    return;
  }
  if (owner !== safe) throw new Error(`Verifier owner ${owner} is not the Safe ${safe}`);

  if ((await ethers.provider.getCode(timelockAddress)) === "0x") throw new Error("Timelock has no bytecode");
  if (ethers.getAddress(await protocol.owner()) !== timelockAddress) throw new Error("Timelock does not own the protocol");
  const [proposer, executor, canceller, admin, minDelay] = await Promise.all([
    timelock.PROPOSER_ROLE(),
    timelock.EXECUTOR_ROLE(),
    timelock.CANCELLER_ROLE(),
    timelock.DEFAULT_ADMIN_ROLE(),
    timelock.getMinDelay(),
  ]);
  const roles = await Promise.all([
    timelock.hasRole(proposer, safe),
    timelock.hasRole(executor, safe),
    timelock.hasRole(canceller, safe),
    timelock.hasRole(admin, timelockAddress),
  ]);
  if (!roles.every(Boolean)) throw new Error("Safe must hold proposer/executor/canceller and the Timelock must self-administer");
  if (minDelay < 48n * 3600n) throw new Error(`Timelock delay ${minDelay}s is below 48 h`);

  const data = verifier.interface.encodeFunctionData("transferOwnership", [timelockAddress]);
  const { chainId } = await ethers.provider.getNetwork();
  const batch = {
    version: "1.0",
    chainId: chainId.toString(),
    createdAt: Date.now(),
    meta: {
      name: "Myzcoin: transfer verifier ownership to Timelock",
      description: `SignatureVitalHumanVerifier.transferOwnership ${safe} -> ${timelockAddress} (MyzcoinTimelock, ${minDelay}s delay)`,
      createdFromSafeAddress: safe,
    },
    transactions: [
      {
        to: await verifier.getAddress(),
        value: "0",
        data,
        contractMethod: {
          inputs: [{ internalType: "address", name: "newOwner", type: "address" }],
          name: "transferOwnership",
          payable: false,
        },
        contractInputsValues: { newOwner: timelockAddress },
      },
    ],
  };
  const out = path.join(__dirname, "..", "deployments", `${network.name}-safe-tx-verifier-to-timelock.json`);
  fs.writeFileSync(out, JSON.stringify(batch, null, 2) + "\n");
  console.log(`Safe:      ${safe}`);
  console.log(`To:        ${await verifier.getAddress()} (SignatureVitalHumanVerifier)`);
  console.log(`New owner: ${timelockAddress} (MyzcoinTimelock, minDelay ${minDelay}s)`);
  console.log(`Calldata:  ${data}`);
  console.log(`Transaction Builder file: ${path.relative(process.cwd(), out)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
