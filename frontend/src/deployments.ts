import { ARBITRUM_ONE, ARBITRUM_SEPOLIA, type MincoinConfig } from "./config";

/** Mainnet release, deployed 2026-12-29 (see deployments/arbitrumOne-2027-release-deploy.json). */
export const MINCOIN_ARBITRUM_ONE: Omit<MincoinConfig, "backendUrl"> = {
  ...ARBITRUM_ONE,
  protocolAddress: "0x6FcE94dB100E72d3BC2C6837447780009B298b62",
  tokenAddress: "0xd594A0c4004358dcb579C54d020735D303B1790d",
  usdtAddress: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
};

/** Testnet rehearsal deploy (MockUSDT with faucet). See deployments/arbitrumSepolia-2027-release-deploy.json. */
export const MINCOIN_ARBITRUM_SEPOLIA: Omit<MincoinConfig, "backendUrl"> = {
  ...ARBITRUM_SEPOLIA,
  protocolAddress: "0x4A18801Dc91b7917B2f1e016af395A852Af7f654",
  tokenAddress: "0x6a27e8140367D1e514eF0cd2FC6a2630648A60aC",
  usdtAddress: "0x8375cc19F684FfE3dFF6b1Ee2F36df66664f76e3",
};

/** Build-time selection: VITE_NETWORK=arbitrumOne|arbitrumSepolia, VITE_BACKEND_URL=https://... */
export function resolveConfig(env: Record<string, string | undefined>): MincoinConfig {
  const network = env.VITE_NETWORK ?? "arbitrumOne";
  const base =
    network === "arbitrumOne" ? MINCOIN_ARBITRUM_ONE : network === "arbitrumSepolia" ? MINCOIN_ARBITRUM_SEPOLIA : null;
  if (!base) throw new Error(`Unknown VITE_NETWORK ${network}`);
  const backendUrl = (env.VITE_BACKEND_URL ?? "").replace(/\/$/, "");
  if (!backendUrl) throw new Error("VITE_BACKEND_URL is required");
  return { ...base, backendUrl };
}
