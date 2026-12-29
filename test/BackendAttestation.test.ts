import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { ProofSigner, deriveHumanId } from "../backend/src/proofSigner";

const LAUNCH_NOW = 0n; // activation open immediately in unit tests

describe("Backend ProofSigner -> on-chain verification", () => {
  it("activates a wallet with a backend-generated proof and rejects replays", async () => {
    const [owner, attestor, lp, treasury, alice, bob] = await ethers.getSigners();
    const usdt = await ethers.deployContract("MockUSDT");
    const token = await ethers.deployContract("ChronoMinuteToken", [owner.address]);
    const verifier = await ethers.deployContract("SignatureVitalHumanVerifier", [
      owner.address,
      attestor.address,
      ethers.ZeroAddress,
    ]);
    const protocol = await ethers.deployContract("ChronoMinuteProtocol", [
      owner.address,
      await usdt.getAddress(),
      await token.getAddress(),
      await verifier.getAddress(),
      lp.address,
      treasury.address,
      LAUNCH_NOW,
    ]);
    const protocolAddr = await protocol.getAddress();
    await verifier.setProtocolContract(protocolAddr);
    await token.setProtocolContract(protocolAddr);

    const chainId = Number((await ethers.provider.getNetwork()).chainId);
    const signer = new ProofSigner(attestor, chainId, protocolAddr);
    const humanId = deriveHumanId("integration-salt-integration-salt", "subject-alice");
    const nonce = BigInt(ethers.hexlify(ethers.randomBytes(16)));
    const deadline = BigInt(await time.latest()) + 600n;
    const proof = await signer.signProof(alice.address, humanId, nonce, deadline);

    for (const u of [alice, bob]) {
      await usdt.connect(u).faucet();
      await usdt.connect(u).approve(protocolAddr, 1_000_000n);
    }
    await expect(protocol.connect(bob).activateWallet(proof)).to.be.revertedWith("Human verification failed");
    await expect(protocol.connect(alice).activateWallet(proof))
      .to.emit(protocol, "WalletActivated")
      .withArgs(alice.address, humanId, 700_000n, 300_000n);

    const bobProof = await signer.signProof(bob.address, humanId, nonce + 1n, deadline);
    await expect(protocol.connect(bob).activateWallet(bobProof)).to.be.revertedWith("Human already registered");
  });
});
