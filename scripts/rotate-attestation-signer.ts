/**
 * Builds the Safe transaction(s) that rotate SignatureVitalHumanVerifier.attestationSigner.
 * Writes Safe Transaction Builder batch files; 2 of 3 owners sign them in app.safe.global. Sends nothing on-chain.
 *
 *   NEW_ATTESTATION_SIGNER=0x... npx hardhat run scripts/rotate-attestation-signer.ts --network arbitrumOne
 *
 * - Verifier owned by the Safe: one file, executes immediately.
 * - Verifier owned by MyzcoinTimelock: two files. Sign "schedule" now; after the Timelock delay (48 h) sign "execute".
 *   During an attestation-key compromise, pause the protocol first (Safe is pauseGuardian, immediate).
 */
import fs from "node:fs";
import path from "node:path";
import { ethers, network } from "hardhat";

type Call = { to: string; data: string; method: string; inputs: { name: string; type: string }[]; values: Record<string, string> };

function batchFile(chainId: bigint, safe: string, name: string, description: string, call: Call) {
  return {
    version: "1.0",
    chainId: chainId.toString(),
    createdAt: Date.now(),
    meta: { name, description, createdFromSafeAddress: safe },
    transactions: [
      {
        to: call.to,
        value: "0",
        data: call.data,
        contractMethod: {
          inputs: call.inputs.map((i) => ({ internalType: i.type, name: i.name, type: i.type })),
          name: call.method,
          payable: false,
        },
        contractInputsValues: call.values,
      },
    ],
  };
}

async function main() {
  const newSigner = process.env.NEW_ATTESTATION_SIGNER?.trim();
  if (!newSigner || !ethers.isAddress(newSigner) || newSigner === ethers.ZeroAddress) {
    throw new Error("Set NEW_ATTESTATION_SIGNER to the new attestation signer address");
  }
  const recordPath = path.join(__dirname, "..", "deployments", `${network.name}-2027-release-deploy.json`);
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  const safe = ethers.getAddress(record.safe);
  const timelockAddress = ethers.getAddress(record.contracts.timelock);
  const verifierAddress = ethers.getAddress(record.contracts.verifier);
  const verifier = await ethers.getContractAt("SignatureVitalHumanVerifier", verifierAddress);

  const [owner, current] = await Promise.all([verifier.owner().then(ethers.getAddress), verifier.attestationSigner()]);
  if (owner !== safe && owner !== timelockAddress) throw new Error(`Verifier owner ${owner} is neither the Safe nor the Timelock`);
  const target = ethers.getAddress(newSigner);
  if (target === current) {
    console.log(`attestationSigner is already ${target}; nothing to do.`);
    return;
  }
  const forbidden = [record.deployer, record.safe, ...Object.values(record.contracts)].map((a: any) => String(a).toLowerCase());
  if (forbidden.includes(target.toLowerCase())) throw new Error("New signer must be a dedicated signer key address");
  if ((await ethers.provider.getCode(target)) !== "0x") throw new Error("New signer must be an EOA, not a contract");

  const data = verifier.interface.encodeFunctionData("setAttestationSigner", [target]);
  const { chainId } = await ethers.provider.getNetwork();
  const description = `SignatureVitalHumanVerifier.setAttestationSigner ${current} -> ${target}`;
  const dir = path.join(__dirname, "..", "deployments");
  console.log(`Safe:     ${safe}`);
  console.log(`Owner:    ${owner === safe ? "Safe (immediate)" : "MyzcoinTimelock (delayed)"}`);
  console.log(`Current:  ${current}`);
  console.log(`New:      ${target}`);

  if (owner === safe) {
    const out = path.join(dir, `${network.name}-safe-tx-rotate-attestation-signer.json`);
    const call: Call = {
      to: verifierAddress,
      data,
      method: "setAttestationSigner",
      inputs: [{ name: "newSigner", type: "address" }],
      values: { newSigner: target },
    };
    fs.writeFileSync(out, JSON.stringify(batchFile(chainId, safe, "Myzcoin: rotate attestation signer", description, call), null, 2) + "\n");
    console.log(`Transaction Builder file: ${path.relative(process.cwd(), out)}`);
  } else {
    const timelock = await ethers.getContractAt("MyzcoinTimelock", timelockAddress);
    const delay = await timelock.getMinDelay();
    const predecessor = ethers.ZeroHash;
    const salt = ethers.id(`myzcoin:rotate-attestation-signer:${target}:${Date.now()}`);
    const opId = await timelock.hashOperation(verifierAddress, 0, data, predecessor, salt);
    const common = { target: verifierAddress, value: "0", data, predecessor, salt };
    const scheduleCall: Call = {
      to: timelockAddress,
      data: timelock.interface.encodeFunctionData("schedule", [verifierAddress, 0, data, predecessor, salt, delay]),
      method: "schedule",
      inputs: [
        { name: "target", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
        { name: "predecessor", type: "bytes32" },
        { name: "salt", type: "bytes32" },
        { name: "delay", type: "uint256" },
      ],
      values: { ...common, delay: delay.toString() },
    };
    const executeCall: Call = {
      to: timelockAddress,
      data: timelock.interface.encodeFunctionData("execute", [verifierAddress, 0, data, predecessor, salt]),
      method: "execute",
      inputs: scheduleCall.inputs.slice(0, 5),
      values: common,
    };
    const scheduleOut = path.join(dir, `${network.name}-safe-tx-rotate-attestation-signer-1-schedule.json`);
    const executeOut = path.join(dir, `${network.name}-safe-tx-rotate-attestation-signer-2-execute.json`);
    fs.writeFileSync(scheduleOut, JSON.stringify(batchFile(chainId, safe, "Myzcoin: schedule attestation signer rotation", `${description} (Timelock, ${delay}s)`, scheduleCall), null, 2) + "\n");
    fs.writeFileSync(executeOut, JSON.stringify(batchFile(chainId, safe, "Myzcoin: execute attestation signer rotation", `${description} (Timelock op ${opId})`, executeCall), null, 2) + "\n");
    console.log(`Timelock: ${timelockAddress} (delay ${delay}s)`);
    console.log(`Op id:    ${opId}`);
    console.log(`1. Sign now:            ${path.relative(process.cwd(), scheduleOut)}`);
    console.log(`2. Sign after ${Number(delay) / 3600} h:     ${path.relative(process.cwd(), executeOut)}`);
    console.log("If the current key is compromised, pause the protocol first (Safe → protocol.pause()).");
  }
  console.log("Switch the backend to the new key only AFTER the rotation executes; proofs from the new key fail until then.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
