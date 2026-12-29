// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ChronoMinuteToken} from "./ChronoMinuteToken.sol";
import {IVitalHumanVerifier} from "./interfaces/IVitalHumanVerifier.sol";

/// @title Mincoin (MIN) protocol — 1M = 1C
/// @dev Emergency pause halts activation, minting and deposits only. Withdrawals and MIN transfers always work.
///      Paused time does not count toward mint or deposit accrual.
contract ChronoMinuteProtocol is Ownable, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    uint256 public constant ACTIVATION_FEE = 1_000_000; // 1 USDT (6 decimals)
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant LP_SHARE_BPS = 7_000;
    uint256 public constant TREASURY_SHARE_BPS = 3_000;
    uint256 public constant MINUTE = 60;
    uint256 public constant MINT_PER_MINUTE = 1e18; // 1 MIN
    uint256 public constant INITIAL_MINT_CAP = 60 * MINT_PER_MINUTE; // 60 MIN

    struct UserInfo {
        bool activated;
        bool hasMintedFirst;
        bytes32 humanId;
        uint256 activatedAt;
        uint256 lastMintTimestamp;
        uint256 lastDepositTimestamp;
        uint256 poolBalance;
        /// @dev pausedDurationTotal() snapshot taken at the last mint / deposit (or activation).
        uint256 pausedSnapshotAtMint;
        uint256 pausedSnapshotAtDeposit;
    }

    /// @notice Unix time when wallet activation opens (2027-01-01T00:00:00+07:00 = 1798736400 for release).
    uint256 public immutable launchTime;
    IERC20 public immutable usdt;
    ChronoMinuteToken public immutable chronoCoin;
    IVitalHumanVerifier public humanVerifier;
    address public lpReceiver;
    address public treasuryReceiver;
    /// @notice Fast-response pauser (the governance Safe). The owner (timelock) can also pause.
    address public pauseGuardian;

    mapping(address => UserInfo) public users;
    mapping(bytes32 => address) public humanIdOwner;
    uint256 public totalPooled;
    /// @notice Start of the current pause (0 when not paused).
    uint256 public pausedAt;
    /// @notice Sum of all completed pause durations, in seconds.
    uint256 public totalPausedDuration;

    event WalletActivated(address indexed user, bytes32 indexed humanId, uint256 lpAmount, uint256 treasuryAmount);
    event TimeMinted(address indexed user, uint256 amount, uint256 timestamp);
    event Deposited(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, uint256 amount);
    event HumanVerifierUpdated(address indexed previousVerifier, address indexed newVerifier);
    event ReceiversUpdated(address indexed lpReceiver, address indexed treasuryReceiver);
    event PauseGuardianUpdated(address indexed previousGuardian, address indexed newGuardian);

    modifier onlyGuardianOrOwner() {
        require(msg.sender == pauseGuardian || msg.sender == owner(), "Not pause guardian");
        _;
    }

    constructor(
        address initialOwner,
        address usdt_,
        address chronoCoin_,
        address humanVerifier_,
        address lpReceiver_,
        address treasuryReceiver_,
        uint256 launchTime_
    ) Ownable(initialOwner) {
        require(usdt_ != address(0) && chronoCoin_ != address(0), "Invalid token");
        require(humanVerifier_ != address(0), "Invalid verifier");
        require(lpReceiver_ != address(0) && treasuryReceiver_ != address(0), "Invalid receiver");
        launchTime = launchTime_;
        usdt = IERC20(usdt_);
        chronoCoin = ChronoMinuteToken(chronoCoin_);
        humanVerifier = IVitalHumanVerifier(humanVerifier_);
        lpReceiver = lpReceiver_;
        treasuryReceiver = treasuryReceiver_;
    }

    // ---------------------------------------------------------------- admin

    function setHumanVerifier(address newVerifier) external onlyOwner {
        require(newVerifier != address(0), "Invalid verifier");
        emit HumanVerifierUpdated(address(humanVerifier), newVerifier);
        humanVerifier = IVitalHumanVerifier(newVerifier);
    }

    function setReceivers(address lpReceiver_, address treasuryReceiver_) external onlyOwner {
        require(lpReceiver_ != address(0) && treasuryReceiver_ != address(0), "Invalid receiver");
        lpReceiver = lpReceiver_;
        treasuryReceiver = treasuryReceiver_;
        emit ReceiversUpdated(lpReceiver_, treasuryReceiver_);
    }

    /// @param newGuardian May be address(0) to leave pausing to the owner only.
    function setPauseGuardian(address newGuardian) external onlyOwner {
        emit PauseGuardianUpdated(pauseGuardian, newGuardian);
        pauseGuardian = newGuardian;
    }

    function pause() external onlyGuardianOrOwner {
        _pause();
        pausedAt = block.timestamp;
    }

    function unpause() external onlyGuardianOrOwner {
        _unpause();
        totalPausedDuration += block.timestamp - pausedAt;
        pausedAt = 0;
    }

    /// @notice Cumulative paused seconds, including the ongoing pause.
    function pausedDurationTotal() public view returns (uint256) {
        return paused() ? totalPausedDuration + (block.timestamp - pausedAt) : totalPausedDuration;
    }

    /// @dev Unpaused seconds since `since`. Snapshots are only taken while unpaused, so this never underflows.
    function _activeSecondsSince(uint256 since, uint256 pausedSnapshot) internal view returns (uint256) {
        return (block.timestamp - since) - (pausedDurationTotal() - pausedSnapshot);
    }

    // ----------------------------------------------------------- activation

    function isLaunched() public view returns (bool) {
        return block.timestamp >= launchTime;
    }

    function activateWallet(bytes calldata proof) external nonReentrant whenNotPaused {
        require(isLaunched(), "Not launched");
        UserInfo storage u = users[msg.sender];
        require(!u.activated, "Already activated");

        bytes32 humanId = humanVerifier.verifyHuman(msg.sender, proof);
        require(humanId != bytes32(0), "Human verification failed");
        require(humanIdOwner[humanId] == address(0), "Human already registered");

        humanIdOwner[humanId] = msg.sender;
        u.activated = true;
        u.humanId = humanId;
        u.activatedAt = block.timestamp;
        u.lastMintTimestamp = block.timestamp;
        u.lastDepositTimestamp = block.timestamp;
        u.pausedSnapshotAtMint = totalPausedDuration;
        u.pausedSnapshotAtDeposit = totalPausedDuration;

        uint256 lpAmount = (ACTIVATION_FEE * LP_SHARE_BPS) / BPS_DENOMINATOR;
        uint256 treasuryAmount = ACTIVATION_FEE - lpAmount;
        usdt.safeTransferFrom(msg.sender, lpReceiver, lpAmount);
        usdt.safeTransferFrom(msg.sender, treasuryReceiver, treasuryAmount);

        emit WalletActivated(msg.sender, humanId, lpAmount, treasuryAmount);
    }

    // --------------------------------------------------------------- minting

    function getMaxMintable(address account) public view returns (uint256) {
        UserInfo storage u = users[account];
        if (!u.activated) return 0;
        if (!u.hasMintedFirst) return INITIAL_MINT_CAP;
        return (_activeSecondsSince(u.lastMintTimestamp, u.pausedSnapshotAtMint) / MINUTE) * MINT_PER_MINUTE;
    }

    function remainingSupply() public view returns (uint256) {
        return chronoCoin.MAX_SUPPLY() - chronoCoin.totalMinted();
    }

    /// @notice Mints MIN accrued from unpaused time. Unminted minutes do NOT roll over.
    function mintFromTime(uint256 amount) external nonReentrant whenNotPaused {
        UserInfo storage u = users[msg.sender];
        require(u.activated, "Wallet not activated");
        require(amount > 0, "Amount must be > 0");
        require(amount <= getMaxMintable(msg.sender), "Exceeds time-based mint cap");
        require(amount <= remainingSupply(), "Exceeds protocol MAX_SUPPLY");

        u.hasMintedFirst = true;
        u.lastMintTimestamp = block.timestamp;
        u.pausedSnapshotAtMint = totalPausedDuration;

        chronoCoin.mintByProtocol(msg.sender, amount);
        emit TimeMinted(msg.sender, amount, block.timestamp);
    }

    // ------------------------------------------------------------------ pool

    function getMaxDepositable(address account) public view returns (uint256) {
        UserInfo storage u = users[account];
        if (!u.activated) return 0;
        return (_activeSecondsSince(u.lastDepositTimestamp, u.pausedSnapshotAtDeposit) / MINUTE) * MINT_PER_MINUTE;
    }

    /// @notice Deposits MIN to the pool, capped at 1 MIN per unpaused elapsed minute (non-rollover).
    function deposit(uint256 amount) external nonReentrant whenNotPaused {
        UserInfo storage u = users[msg.sender];
        require(u.activated, "Wallet not activated");
        require(amount > 0, "Amount must be > 0");
        require(amount <= getMaxDepositable(msg.sender), "Exceeds time-based deposit cap");

        u.lastDepositTimestamp = block.timestamp;
        u.pausedSnapshotAtDeposit = totalPausedDuration;
        u.poolBalance += amount;
        totalPooled += amount;

        IERC20(address(chronoCoin)).safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount);
    }

    /// @notice Withdraws pooled MIN with no cooldown. Never paused.
    function withdraw(uint256 amount) external nonReentrant {
        UserInfo storage u = users[msg.sender];
        require(amount > 0, "Amount must be > 0");
        require(u.poolBalance >= amount, "Insufficient pool balance");

        u.poolBalance -= amount;
        totalPooled -= amount;

        IERC20(address(chronoCoin)).safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }
}
