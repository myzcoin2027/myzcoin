import { ARBITRUM_ONE, type MincoinConfig } from "./config";

/** Mainnet release, deployed 2026-12-29 (see deployments/arbitrumOne-2027-release-deploy.json). */
export const MINCOIN_ARBITRUM_ONE: Omit<MincoinConfig, "backendUrl"> = {
  ...ARBITRUM_ONE,
  protocolAddress: "0x6FcE94dB100E72d3BC2C6837447780009B298b62",
  tokenAddress: "0xd594A0c4004358dcb579C54d020735D303B1790d",
  usdtAddress: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
};
