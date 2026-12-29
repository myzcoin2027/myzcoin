// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Testnet/local stand-in for USDT (6 decimals). Never deploy to mainnet.
contract MockUSDT is ERC20 {
    uint256 public constant FAUCET_AMOUNT = 1_000 * 1e6;

    constructor() ERC20("Mock Tether USD", "USDT") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
    }
}
