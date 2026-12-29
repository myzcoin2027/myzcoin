// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title Mincoin (MIN) — 1M = 1C
contract ChronoMinuteToken is ERC20, Ownable {
    /// @dev 1% of the ~8.3B global population baseline.
    uint256 public constant POPULATION_1_PERCENT = 83_000_000;
    /// @dev Minutes in a 60-year lifespan (365-day years): 60 * 365 * 24 * 60.
    uint256 public constant LIFESPAN_MINUTES = 60 * 365 * 24 * 60;
    /// @notice 1 MIN per minute of life: 2,617,488,000,000,000 MIN (~2.62e15).
    uint256 public constant MAX_SUPPLY = POPULATION_1_PERCENT * LIFESPAN_MINUTES * 1e18;

    address public protocolContract;
    uint256 public totalMinted;

    event ProtocolContractSet(address indexed protocolContract);

    constructor(address initialOwner) ERC20("Mincoin", "MIN") Ownable(initialOwner) {}

    /// @notice One-time wiring of the protocol contract allowed to mint.
    function setProtocolContract(address protocol) external onlyOwner {
        require(protocol != address(0), "Invalid protocol");
        require(protocolContract == address(0), "Protocol already set");
        protocolContract = protocol;
        emit ProtocolContractSet(protocol);
    }

    function mintByProtocol(address to, uint256 amount) external {
        require(msg.sender == protocolContract, "Only protocol");
        require(totalMinted + amount <= MAX_SUPPLY, "Max supply reached");
        totalMinted += amount;
        _mint(to, amount);
    }
}
