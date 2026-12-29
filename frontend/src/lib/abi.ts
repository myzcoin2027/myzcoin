export const PROTOCOL_ABI = [
  "function activateWallet(bytes proof)",
  "function mintFromTime(uint256 amount)",
  "function users(address) view returns (bool activated, bool hasMintedFirst, bytes32 humanId, uint256 activatedAt, uint256 lastMintTimestamp, uint256 lastDepositTimestamp, uint256 poolBalance, uint256 pausedSnapshotAtMint, uint256 pausedSnapshotAtDeposit)",
  "function getMaxMintable(address) view returns (uint256)",
  "function remainingSupply() view returns (uint256)",
  "function isLaunched() view returns (bool)",
  "function paused() view returns (bool)",
  "function pausedDurationTotal() view returns (uint256)",
  "error EnforcedPause()",
  "function launchTime() view returns (uint256)",
  "function getMaxDepositable(address) view returns (uint256)",
  "function deposit(uint256 amount)",
  "function withdraw(uint256 amount)",
  "function totalPooled() view returns (uint256)",
  "event WalletActivated(address indexed user, bytes32 indexed humanId, uint256 lpAmount, uint256 treasuryAmount)",
  "event TimeMinted(address indexed user, uint256 amount, uint256 timestamp)",
] as const;

export const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function faucet()",
] as const;
