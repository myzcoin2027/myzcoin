// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {MyzcoinToken} from "../MyzcoinToken.sol";

/// @notice TEST ONLY. Never deploy to Testnet or Mainnet.
contract MyzcoinTokenHarness is MyzcoinToken {
    constructor(address initialOwner) MyzcoinToken(initialOwner) {}

    /// @dev Mints directly while keeping totalMinted aligned with ERC20.totalSupply().
    function harnessMint(address to, uint256 amount) external {
        totalMinted += amount;
        _mint(to, amount);
    }
}
