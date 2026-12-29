import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import type { Signer } from "ethers";

const LAUNCH_NOW = 0n; // activation open immediately in unit tests

const coder = ethers.AbiCoder.defaultAbiCoder();
const humanId = ethers.id("vital-human-1");

async function signProof(opts: {
  signer: Signer;
  user: string;
  humanId: string;
  nonce: bigint;
  deadline: bigint;
  chainId: bigint;
  protocol: string;
}) {
  const structHash = ethers.keccak256(
    coder.encode(
      ["address", "bytes32", "uint256", "uint256", "uint256", "address"],
      [opts.user, opts.humanId, opts.nonce, opts.deadline, opts.chainId, opts.protocol],
    ),
  );
  const signature = await opts.signer.signMessage(ethers.getBytes(structHash));
  const proof = coder.encode(
    ["bytes32", "uint256", "uint256", "bytes"],
    [opts.humanId, opts.nonce, opts.deadline, signature],
  );
  return { structHash, proof };
}

describe("SignatureVitalHumanVerifier", () => {
  async function fixture() {
    const [owner, attestor, protocol, alice, bob, rogue, newAttestor] = await ethers.getSigners();
    const verifier = await ethers.deployContract("SignatureVitalHumanVerifier", [
      owner.address,
      attestor.address,
      protocol.address,
    ]);
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const deadline = BigInt(await time.latest()) + 300n;
    const sign = (o: Partial<Parameters<typeof signProof>[0]> = {}) =>
      signProof({
        signer: attestor,
        user: alice.address,
        humanId,
        nonce: 1n,
        deadline,
        chainId,
        protocol: protocol.address,
        ...o,
      });
    return { verifier, owner, attestor, protocol, alice, bob, rogue, newAttestor, chainId, deadline, sign };
  }

  it("uses the abi.encode + EIP-191 digest", async () => {
    const { verifier, alice, deadline, sign } = await loadFixture(fixture);
    const { structHash } = await sign();
    expect(await verifier.getDigest(alice.address, humanId, 1n, deadline)).to.equal(
      ethers.hashMessage(ethers.getBytes(structHash)),
    );
  });

  it("accepts a valid attestation, emits HumanAttested and consumes the nonce", async () => {
    const { verifier, protocol, alice, sign } = await loadFixture(fixture);
    const { proof } = await sign();
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, proof)).to.equal(humanId);
    await expect(verifier.connect(protocol).verifyHuman(alice.address, proof))
      .to.emit(verifier, "HumanAttested")
      .withArgs(alice.address, humanId, 1n);
    expect(await verifier.usedUserNonces(alice.address, 1n)).to.equal(true);
  });

  it("returns zero for an expired deadline without consuming the nonce", async () => {
    const { verifier, protocol, alice, sign } = await loadFixture(fixture);
    const past = BigInt(await time.latest()) - 1n;
    const { proof } = await sign({ deadline: past });
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, proof)).to.equal(ethers.ZeroHash);
    await expect(verifier.connect(protocol).verifyHuman(alice.address, proof)).not.to.emit(verifier, "HumanAttested");
    expect(await verifier.usedUserNonces(alice.address, 1n)).to.equal(false);
  });

  it("rejects nonce reuse", async () => {
    const { verifier, protocol, alice, sign } = await loadFixture(fixture);
    const { proof } = await sign();
    await verifier.connect(protocol).verifyHuman(alice.address, proof);
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, proof)).to.equal(ethers.ZeroHash);
  });

  it("rejects cross-wallet replay", async () => {
    const { verifier, protocol, bob, sign } = await loadFixture(fixture);
    const { proof } = await sign();
    expect(await verifier.connect(protocol).verifyHuman.staticCall(bob.address, proof)).to.equal(ethers.ZeroHash);
    await verifier.connect(protocol).verifyHuman(bob.address, proof);
    expect(await verifier.usedUserNonces(bob.address, 1n)).to.equal(false);
  });

  it("rejects a signature for the wrong chainId", async () => {
    const { verifier, protocol, alice, chainId, sign } = await loadFixture(fixture);
    const { proof } = await sign({ chainId: chainId + 1n });
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, proof)).to.equal(ethers.ZeroHash);
    await verifier.connect(protocol).verifyHuman(alice.address, proof);
    expect(await verifier.usedUserNonces(alice.address, 1n)).to.equal(false);
  });

  it("rejects a signature for a different protocol contract", async () => {
    const { verifier, protocol, alice, rogue, sign } = await loadFixture(fixture);
    const { proof } = await sign({ protocol: rogue.address });
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, proof)).to.equal(ethers.ZeroHash);
  });

  it("rejects an unauthorized signer", async () => {
    const { verifier, protocol, alice, rogue, sign } = await loadFixture(fixture);
    const { proof } = await sign({ signer: rogue });
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, proof)).to.equal(ethers.ZeroHash);
    await verifier.connect(protocol).verifyHuman(alice.address, proof);
    expect(await verifier.usedUserNonces(alice.address, 1n)).to.equal(false);
  });

  it("returns zero for a malformed signature", async () => {
    const { verifier, protocol, alice, deadline } = await loadFixture(fixture);
    const proof = coder.encode(["bytes32", "uint256", "uint256", "bytes"], [humanId, 1n, deadline, "0x1234"]);
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, proof)).to.equal(ethers.ZeroHash);
  });

  it("only accepts calls from the protocol contract", async () => {
    const { verifier, alice, sign } = await loadFixture(fixture);
    const { proof } = await sign();
    await expect(verifier.connect(alice).verifyHuman(alice.address, proof)).to.be.revertedWith("Only protocol");
  });

  it("rotates the attestation signer", async () => {
    const { verifier, owner, attestor, newAttestor, protocol, alice, sign } = await loadFixture(fixture);
    await expect(verifier.connect(owner).setAttestationSigner(newAttestor.address))
      .to.emit(verifier, "AttestationSignerUpdated")
      .withArgs(attestor.address, newAttestor.address);
    const oldProof = (await sign()).proof;
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, oldProof)).to.equal(
      ethers.ZeroHash,
    );
    const newProof = (await sign({ signer: newAttestor })).proof;
    expect(await verifier.connect(protocol).verifyHuman.staticCall(alice.address, newProof)).to.equal(humanId);
  });

  it("reverts setAttestationSigner for non-owners", async () => {
    const { verifier, rogue } = await loadFixture(fixture);
    await expect(verifier.connect(rogue).setAttestationSigner(rogue.address))
      .to.be.revertedWithCustomError(verifier, "OwnableUnauthorizedAccount")
      .withArgs(rogue.address);
  });

  it("reverts setAttestationSigner to address(0)", async () => {
    const { verifier, owner } = await loadFixture(fixture);
    await expect(verifier.connect(owner).setAttestationSigner(ethers.ZeroAddress)).to.be.revertedWith(
      "Invalid signer",
    );
  });

  it("activates a wallet end-to-end through ChronoMinuteProtocol", async () => {
    const [owner, attestor, lp, treasury, alice] = await ethers.getSigners();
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

    await usdt.connect(alice).faucet();
    await usdt.connect(alice).approve(protocolAddr, 1_000_000n);
    const { proof } = await signProof({
      signer: attestor,
      user: alice.address,
      humanId,
      nonce: 42n,
      deadline: BigInt(await time.latest()) + 300n,
      chainId: (await ethers.provider.getNetwork()).chainId,
      protocol: protocolAddr,
    });
    await expect(protocol.connect(alice).activateWallet(proof))
      .to.emit(protocol, "WalletActivated")
      .withArgs(alice.address, humanId, 700_000n, 300_000n);
    await protocol.connect(alice).mintFromTime(60n * 10n ** 18n);
    expect(await token.balanceOf(alice.address)).to.equal(60n * 10n ** 18n);
    await expect(protocol.connect(alice).activateWallet(proof)).to.be.revertedWith("Already activated");
  });
});
