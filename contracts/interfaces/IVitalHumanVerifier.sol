// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IVitalHumanVerifier {
    /// @notice Verifies a human attestation proof for `user`.
    /// @return humanId The unique human identifier, or bytes32(0) if verification fails.
    function verifyHuman(address user, bytes calldata proof) external returns (bytes32 humanId);
}
