import { GetPublicKeyCommand, KMSClient, SignCommand } from "@aws-sdk/client-kms";
import { ethers } from "ethers";
import type { MessageSigner } from "./types";

const SECP256K1_N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const HALF_N = SECP256K1_N / 2n;

/** Minimal KMS surface (lets tests inject a fake without AWS). */
export interface KmsLike {
  send(command: GetPublicKeyCommand | SignCommand): Promise<{ PublicKey?: Uint8Array; Signature?: Uint8Array }>;
}

/** Reads a DER length at `i`; returns [length, nextIndex]. */
function derLength(buf: Uint8Array, i: number): [number, number] {
  const first = buf[i];
  if (first < 0x80) return [first, i + 1];
  const n = first & 0x7f;
  if (n < 1 || n > 2) throw new Error("Unsupported DER length");
  let len = 0;
  for (let k = 0; k < n; k++) len = (len << 8) | buf[i + 1 + k];
  return [len, i + 1 + n];
}

/** ECDSA-Sig-Value ::= SEQUENCE { r INTEGER, s INTEGER } */
export function parseDerSignature(der: Uint8Array): { r: bigint; s: bigint } {
  let i = 0;
  if (der[i++] !== 0x30) throw new Error("Invalid DER signature");
  [, i] = derLength(der, i);
  const ints: bigint[] = [];
  for (let k = 0; k < 2; k++) {
    if (der[i++] !== 0x02) throw new Error("Invalid DER integer");
    let len: number;
    [len, i] = derLength(der, i);
    ints.push(BigInt(ethers.hexlify(der.slice(i, i + len))));
    i += len;
  }
  return { r: ints[0], s: ints[1] };
}

/** SubjectPublicKeyInfo for secp256k1 ends with the 65-byte uncompressed point (0x04 || X || Y). */
export function addressFromSpki(spki: Uint8Array): string {
  const point = spki.slice(spki.length - 65);
  if (point[0] !== 0x04) throw new Error("Expected an uncompressed secp256k1 public key");
  return ethers.computeAddress(ethers.hexlify(point));
}

/**
 * EIP-191 signer backed by an AWS KMS asymmetric key (KeySpec ECC_SECG_P256K1, KeyUsage SIGN_VERIFY).
 * The private key never leaves KMS; grant the backend role only kms:Sign and kms:GetPublicKey on this key.
 */
export class KmsMessageSigner implements MessageSigner {
  private cachedAddress?: Promise<string>;

  constructor(
    private readonly keyId: string,
    private readonly kms: KmsLike = new KMSClient({}),
  ) {}

  static fromEnv(keyId: string, region?: string): KmsMessageSigner {
    return new KmsMessageSigner(keyId, new KMSClient(region ? { region } : {}));
  }

  getAddress(): Promise<string> {
    this.cachedAddress ??= this.kms
      .send(new GetPublicKeyCommand({ KeyId: this.keyId }))
      .then((out) => {
        if (!out.PublicKey) throw new Error("KMS returned no public key");
        return addressFromSpki(out.PublicKey);
      })
      .catch((err) => {
        this.cachedAddress = undefined;
        throw err;
      });
    return this.cachedAddress;
  }

  async signMessage(message: Uint8Array): Promise<string> {
    const digest = ethers.hashMessage(message);
    return this.signDigest(digest);
  }

  async signDigest(digest: string): Promise<string> {
    const out = await this.kms.send(
      new SignCommand({
        KeyId: this.keyId,
        Message: ethers.getBytes(digest),
        MessageType: "DIGEST",
        SigningAlgorithm: "ECDSA_SHA_256",
      }),
    );
    if (!out.Signature) throw new Error("KMS returned no signature");
    let { r, s } = parseDerSignature(out.Signature);
    if (s > HALF_N) s = SECP256K1_N - s; // EIP-2 / OpenZeppelin ECDSA require low-s

    const address = await this.getAddress();
    const rHex = ethers.toBeHex(r, 32);
    const sHex = ethers.toBeHex(s, 32);
    for (const v of [27, 28]) {
      const sig = ethers.Signature.from({ r: rHex, s: sHex, v });
      if (ethers.recoverAddress(digest, sig) === address) return sig.serialized;
    }
    throw new Error("KMS signature does not recover to the KMS key address");
  }
}
