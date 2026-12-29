export const TOKEN_SYMBOL = "MIN";
export const TOKEN_NAME = "Mincoin";
export const TOKEN_DECIMALS = 18;
export const USDT_DECIMALS = 6;
export const ACTIVATION_FEE = 1_000_000n; // 1 USDT
export const INITIAL_MINT_CAP = 60n * 10n ** 18n; // 60 MIN
export const MINT_PER_MINUTE = 10n ** 18n; // 1 MIN
export const LAUNCH_TIME = 1798736400; // 2027-01-01T00:00:00+07:00

export interface MincoinConfig {
  chainId: number;
  chainName: string;
  rpcUrl: string;
  explorerUrl: string;
  /** MockUSDT with faucet() on testnets. */
  testnet: boolean;
  backendUrl: string;
  protocolAddress: string;
  tokenAddress: string;
  usdtAddress: string;
}

export const ARBITRUM_ONE = {
  chainId: 42161,
  chainName: "Arbitrum One",
  rpcUrl: "https://arb1.arbitrum.io/rpc",
  explorerUrl: "https://arbiscan.io",
  testnet: false,
} as const;
export const ARBITRUM_SEPOLIA = {
  chainId: 421614,
  chainName: "Arbitrum Sepolia",
  rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc",
  explorerUrl: "https://sepolia.arbiscan.io",
  testnet: true,
} as const;
