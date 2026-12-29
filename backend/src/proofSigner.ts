import { ethers } from "ethers";
import type { MessageSigner } from "./types";

const coder = ethers.AbiCoder.defaultAbiCoder();

/** Deterministic, salted humanId so the raw subject identifier never reaches the chain. */
export function deriveHumanId(salt: string, subjectId: string): string {
  return ethers.keccak256(coder.encode(["string", "string"], [salt, subjectId]));
}

/** keccak256(abi.encode(user, humanId, nonce, deadline, chainId, protocolContract)) — must match the verifier. */
export function computeStructHash(params: {
  user: string;
  humanId: string;
  nonce: bigint;
  deadline: bigint;
  chainId: bigint;
  protocolContract: string;
}): string {
  return ethers.keccak256(
    coder.encode(
      ["address", "bytes32", "uint256", "uint256", "uint256", "address"],
      [params.user, params.humanId, params.nonce, params.deadline, params.chainId, params.protocolContract],
    ),
  );
}

export class ProofSigner {
  constructor(
    private readonly signer: MessageSigner,
    private readonly chainId: number,
    private readonly protocolContract: string,
  ) {}

  address(): Promise<string> {
    return this.signer.getAddress();
  }

  /** Returns abi.encode(bytes32 humanId, uint256 nonce, uint256 deadline, bytes signature). */
  async signProof(user: string, humanId: string, nonce: bigint, deadline: bigint): Promise<string> {
    const structHash = computeStructHash({
      user,
      humanId,
      nonce,
      deadline,
      chainId: BigInt(this.chainId),
      protocolContract: this.protocolContract,
    });
    // EIP-191: signMessage over the raw 32 bytes == MessageHashUtils.toEthSignedMessageHash(structHash)
    const signature = await this.signer.signMessage(ethers.getBytes(structHash));
    return coder.encode(["bytes32", "uint256", "uint256", "bytes"], [humanId, nonce, deadline, signature]);
  }
}
