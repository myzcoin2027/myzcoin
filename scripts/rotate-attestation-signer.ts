/**
 * Builds the Safe transaction that rotates SignatureVitalHumanVerifier.attestationSigner (Safe-owned, no timelock).
 * Writes a Safe Transaction Builder batch file; 2 of 3 owners sign it in app.safe.global. Sends nothing on-chain.
 *
 *   NEW_ATTESTATION_SIGNER=0x... npx hardhat run scripts/rotate-attestation-signer.ts --network arbitrumOne
 */
import fs from "node:fs";
import path from "node:path";
import { ethers, network } from "hardhat";

async function main() {
  const newSigner = process.env.NEW_ATTESTATION_SIGNER?.trim();
  if (!newSigner || !ethers.isAddress(newSigner) || newSigner === ethers.ZeroAddress) {
    throw new Error("Set NEW_ATTESTATION_SIGNER to the KMS signer address (backend/scripts/kms-address.ts)");
  }
  const recordPath = path.join(__dirname, "..", "deployments", `${network.name}-2027-release-deploy.json`);
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  const verifier = await ethers.getContractAt("SignatureVitalHumanVerifier", record.contracts.verifier);

  const [owner, current] = await Promise.all([verifier.owner(), verifier.attestationSigner()]);
  if (owner.toLowerCase() !== String(record.safe).toLowerCase()) throw new Error(`Verifier owner ${owner} is not the Safe`);
  const target = ethers.getAddress(newSigner);
  if (target === current) {
    console.log(`attestationSigner is already ${target}; nothing to do.`);
    return;
  }
  const forbidden = [record.deployer, record.safe, ...Object.values(record.contracts)].map((a: any) => String(a).toLowerCase());
  if (forbidden.includes(target.toLowerCase())) throw new Error("New signer must be a dedicated KMS key address");
  if ((await ethers.provider.getCode(target)) !== "0x") throw new Error("New signer must be an EOA (KMS key), not a contract");

  const data = verifier.interface.encodeFunctionData("setAttestationSigner", [target]);
  const { chainId } = await ethers.provider.getNetwork();
  const batch = {
    version: "1.0",
    chainId: chainId.toString(),
    createdAt: Date.now(),
    meta: {
      name: "Mincoin: rotate attestation signer",
      description: `SignatureVitalHumanVerifier.setAttestationSigner ${current} -> ${target}`,
      createdFromSafeAddress: record.safe,
    },
    transactions: [
      {
        to: record.contracts.verifier,
        value: "0",
        data,
        contractMethod: {
          inputs: [{ internalType: "address", name: "newSigner", type: "address" }],
          name: "setAttestationSigner",
          payable: false,
        },
        contractInputsValues: { newSigner: target },
      },
    ],
  };
  const out = path.join(__dirname, "..", "deployments", `${network.name}-safe-tx-rotate-attestation-signer.json`);
  fs.writeFileSync(out, JSON.stringify(batch, null, 2) + "\n");
  console.log(`Safe:     ${record.safe}`);
  console.log(`To:       ${record.contracts.verifier} (SignatureVitalHumanVerifier)`);
  console.log(`Current:  ${current}`);
  console.log(`New:      ${target}`);
  console.log(`Calldata: ${data}`);
  console.log(`Transaction Builder file: ${path.relative(process.cwd(), out)}`);
  console.log("Order: execute this Safe tx, THEN switch the backend to KMS_KEY_ID; proofs from the new key fail until it executes.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
