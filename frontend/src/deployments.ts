import { ARBITRUM_ONE, ARBITRUM_SEPOLIA, type MyzcoinConfig } from "./config";

/** Mainnet release (deployed 2026-12-29). See deployments/arbitrumOne-2027-release-deploy.json. */
export const MYZCOIN_ARBITRUM_ONE: Omit<MyzcoinConfig, "backendUrl"> = {
  ...ARBITRUM_ONE,
  protocolAddress: "0x06950e694aB554eBa79Adb5c552C010f7237b5F1",
  tokenAddress: "0x0748B7c3b8C791C29CE3ac097F40D3f4ab9b6869",
  usdtAddress: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
};

/** Testnet rehearsal deploy (MockUSDT with faucet). See deployments/arbitrumSepolia-2027-release-deploy.json. */
export const MYZCOIN_ARBITRUM_SEPOLIA: Omit<MyzcoinConfig, "backendUrl"> = {
  ...ARBITRUM_SEPOLIA,
  protocolAddress: "0x8ddfe0BAf8d5f65b4A67e793A4912eB083d162a1",
  tokenAddress: "0x752F37DBF4399092db3F5C5AE8100A071bD49e25",
  usdtAddress: "0x185D7C89B7AFE1bC123dbb1D2fE916CE143F4bDC",
};

/**
 * Build-time selection: VITE_NETWORK=arbitrumOne|arbitrumSepolia, VITE_BACKEND_URL=https://... or "/" when the
 * backend is served from the same origin (CloudFront routes /auth/* and /health to it).
 */
export function resolveConfig(env: Record<string, string | undefined>): MyzcoinConfig {
  const network = env.VITE_NETWORK ?? "arbitrumOne";
  const base =
    network === "arbitrumOne" ? MYZCOIN_ARBITRUM_ONE : network === "arbitrumSepolia" ? MYZCOIN_ARBITRUM_SEPOLIA : null;
  if (!base) throw new Error(`Unknown VITE_NETWORK ${network}`);
  if (!base.protocolAddress || !base.tokenAddress) throw new Error(`${network} contracts are not deployed yet`);
  const raw = (env.VITE_BACKEND_URL ?? "").trim();
  if (!raw) throw new Error("VITE_BACKEND_URL is required");
  const backendUrl = raw.replace(/\/$/, "");
  return { ...base, backendUrl };
}
