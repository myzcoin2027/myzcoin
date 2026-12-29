/**
 * Prints the Ethereum address of an AWS KMS secp256k1 key and proves it can sign.
 * Usage: KMS_KEY_ID=alias/myzcoin-attestation AWS_REGION=ap-southeast-1 npx tsx scripts/kms-address.ts
 * Admins (kms:GetPublicKey only, Sign denied by key policy): add SKIP_SIGN_PROBE=true.
 */
import { ethers } from "ethers";
import { KmsMessageSigner } from "../src/kmsSigner";

async function main() {
  const keyId = process.env.KMS_KEY_ID?.trim();
  if (!keyId) throw new Error("Set KMS_KEY_ID");
  const signer = KmsMessageSigner.fromEnv(keyId, process.env.AWS_REGION?.trim());
  const address = await signer.getAddress();
  if (process.env.SKIP_SIGN_PROBE === "true") {
    console.log(`KMS attestation signer address: ${address} (sign probe skipped; /health on the backend proves signing)`);
    return;
  }
  const probe = ethers.toUtf8Bytes(`myzcoin kms probe ${Date.now()}`);
  const sig = await signer.signMessage(probe);
  if (ethers.verifyMessage(probe, sig) !== address) throw new Error("KMS signature does not recover to the key address");
  console.log(`KMS attestation signer address: ${address}`);
  console.log("Signing probe: OK. Next (repo root): NEW_ATTESTATION_SIGNER=" + address + " npx hardhat run scripts/rotate-attestation-signer.ts --network arbitrumOne");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
