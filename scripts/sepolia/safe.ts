import { ethers } from "ethers";

/** Safe v1.4.1 canonical deployments (same addresses on Arbitrum One and Arbitrum Sepolia). */
export const SAFE_PROXY_FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
export const SAFE_L2_SINGLETON = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
export const SAFE_FALLBACK_HANDLER = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99";

export const SAFE_ABI = [
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
  "function nonce() view returns (uint256)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getTransactionHash(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 _nonce) view returns (bytes32)",
  "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)",
  "event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)",
];
export const FACTORY_ABI = [
  "function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)",
  "event ProxyCreation(address indexed proxy, address singleton)",
];

/** Executes a Safe transaction signed off-chain by `signers` (>= threshold), submitted by `executor`. */
export async function execSafeTx(
  safeAddress: string,
  to: string,
  data: string,
  signers: ethers.Wallet[],
  executor: ethers.Signer,
): Promise<ethers.TransactionReceipt> {
  const safe = new ethers.Contract(safeAddress, SAFE_ABI, executor);
  const nonce = await safe.nonce();
  const hash: string = await safe.getTransactionHash(to, 0, data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, nonce);
  const sigs = [...signers]
    .sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1))
    .map((w) => w.signingKey.sign(hash).serialized);
  const tx = await safe.execTransaction(to, 0, data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, ethers.concat(sigs));
  const receipt = await tx.wait();
  const ok = receipt!.logs.some((l: ethers.Log) => {
    try {
      return safe.interface.parseLog(l)?.name === "ExecutionSuccess";
    } catch {
      return false;
    }
  });
  if (!ok) throw new Error(`Safe execTransaction to ${to} did not emit ExecutionSuccess`);
  return receipt!;
}
