// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ChronoMinuteToken} from "../ChronoMinuteToken.sol";

/// @notice TEST ONLY. Never deploy to Testnet or Mainnet.
contract ChronoMinuteTokenHarness is ChronoMinuteToken {
    constructor(address initialOwner) ChronoMinuteToken(initialOwner) {}

    /// @dev Mints directly while keeping totalMinted aligned with ERC20.totalSupply().
    function harnessMint(address to, uint256 amount) external {
        totalMinted += amount;
        _mint(to, amount);
    }
}
