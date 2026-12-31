export const TOKEN_SYMBOL = "MYZ";
export const TOKEN_NAME = "Myzcoin";
export const TOKEN_DECIMALS = 18;
export const USDT_DECIMALS = 6;
export const ACTIVATION_FEE = 1_000_000n; // 1 USDT
/** Below this ETH balance the wallet may fall back to paying gas in USDT0 (approve + activate cost ~0.00001 ETH). */
export const MIN_GAS_ETH = 50_000_000_000_000n; // 0.00005 ETH
/** Enough USDT0 to cover the fee plus two wallet "pay gas in USDT0" transactions (~$0.12 each). */
export const FEE_WITH_TOKEN_GAS = 1_300_000n; // 1.3 USDT
export const INITIAL_MINT_CAP = 60n * 10n ** 18n; // 60 MYZ
export const MINT_PER_MINUTE = 10n ** 18n; // 1 MYZ
export const LAUNCH_TIME = 1798736400; // 2027-01-01T00:00:00+07:00

export interface MyzcoinConfig {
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
