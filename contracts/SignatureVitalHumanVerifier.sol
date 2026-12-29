// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {IVitalHumanVerifier} from "./interfaces/IVitalHumanVerifier.sol";

/// @notice Verifies off-chain vital-human attestations signed by an isolated attestation signer.
/// Proof encoding: abi.encode(bytes32 humanId, uint256 nonce, uint256 deadline, bytes signature)
/// Digest: toEthSignedMessageHash(keccak256(abi.encode(user, humanId, nonce, deadline, block.chainid, protocolContract)))
contract SignatureVitalHumanVerifier is IVitalHumanVerifier, Ownable {
    address public attestationSigner;
    address public protocolContract;

    mapping(address => mapping(uint256 => bool)) public usedUserNonces;

    event AttestationSignerUpdated(address indexed previousSigner, address indexed newSigner);
    event ProtocolContractUpdated(address indexed previousProtocol, address indexed newProtocol);
    event HumanAttested(address indexed user, bytes32 indexed humanId, uint256 nonce);

    constructor(address initialOwner, address signer, address protocol) Ownable(initialOwner) {
        require(signer != address(0), "Invalid signer");
        attestationSigner = signer;
        protocolContract = protocol;
        emit AttestationSignerUpdated(address(0), signer);
        if (protocol != address(0)) emit ProtocolContractUpdated(address(0), protocol);
    }

    function setAttestationSigner(address newSigner) external onlyOwner {
        require(newSigner != address(0), "Invalid signer");
        emit AttestationSignerUpdated(attestationSigner, newSigner);
        attestationSigner = newSigner;
    }

    function setProtocolContract(address newProtocol) external onlyOwner {
        require(newProtocol != address(0), "Invalid protocol");
        emit ProtocolContractUpdated(protocolContract, newProtocol);
        protocolContract = newProtocol;
    }

    function getDigest(address user, bytes32 humanId, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(user, humanId, nonce, deadline, block.chainid, protocolContract));
        return MessageHashUtils.toEthSignedMessageHash(structHash);
    }

    function verifyHuman(address user, bytes calldata proof) external returns (bytes32) {
        require(msg.sender == protocolContract, "Only protocol");

        (bytes32 humanId, uint256 nonce, uint256 deadline, bytes memory signature) =
            abi.decode(proof, (bytes32, uint256, uint256, bytes));

        if (humanId == bytes32(0)) return bytes32(0);
        if (block.timestamp > deadline) return bytes32(0);
        if (usedUserNonces[user][nonce]) return bytes32(0);

        (address recovered, ECDSA.RecoverError err,) =
            ECDSA.tryRecover(getDigest(user, humanId, nonce, deadline), signature);
        if (err != ECDSA.RecoverError.NoError || recovered != attestationSigner) return bytes32(0);

        usedUserNonces[user][nonce] = true;
        emit HumanAttested(user, humanId, nonce);
        return humanId;
    }
}
