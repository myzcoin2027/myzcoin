// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IVitalHumanVerifier} from "./interfaces/IVitalHumanVerifier.sol";

/// @notice LOCAL/UNIT TESTS ONLY. Never deploy to a live network.
/// Proof encoding: abi.encode(bytes32 humanId). A zero humanId simulates a bot.
contract MockVitalHumanVerifier is IVitalHumanVerifier {
    function verifyHuman(address, bytes calldata proof) external pure returns (bytes32) {
        if (proof.length != 32) return bytes32(0);
        return abi.decode(proof, (bytes32));
    }
}
