import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";

const LAUNCH_NOW = 0n; // activation open immediately in unit tests

const MIN = 10n ** 18n;
const coder = ethers.AbiCoder.defaultAbiCoder();

describe("ChronoMinuteToken MAX_SUPPLY (harness)", () => {
  async function fixture() {
    const [owner, lp, treasury, alice, whale] = await ethers.getSigners();
    const usdt = await ethers.deployContract("MockUSDT");
    const token = await ethers.deployContract("ChronoMinuteTokenHarness", [owner.address]);
    const verifier = await ethers.deployContract("MockVitalHumanVerifier");
    const protocol = await ethers.deployContract("ChronoMinuteProtocol", [
      owner.address,
      await usdt.getAddress(),
      await token.getAddress(),
      await verifier.getAddress(),
      lp.address,
      treasury.address,
      LAUNCH_NOW,
    ]);
    await token.setProtocolContract(await protocol.getAddress());
    await usdt.connect(alice).faucet();
    await usdt.connect(alice).approve(await protocol.getAddress(), 1_000_000n);
    await protocol.connect(alice).activateWallet(coder.encode(["bytes32"], [ethers.id("alice")]));
    return { token, protocol, alice, whale };
  }

  it("keeps totalMinted aligned with ERC20.totalSupply()", async () => {
    const { token, protocol, alice, whale } = await loadFixture(fixture);
    await token.harnessMint(whale.address, 1_000n * MIN);
    await protocol.connect(alice).mintFromTime(60n * MIN);
    expect(await token.totalMinted()).to.equal(await token.totalSupply());
    expect(await token.totalSupply()).to.equal(1_060n * MIN);
  });

  it("reverts mintFromTime with 'Exceeds protocol MAX_SUPPLY' near the cap", async () => {
    const { token, protocol, alice, whale } = await loadFixture(fixture);
    const max = await token.MAX_SUPPLY();
    await token.harnessMint(whale.address, max - 10n * MIN);
    expect(await protocol.remainingSupply()).to.equal(10n * MIN);
    await expect(protocol.connect(alice).mintFromTime(60n * MIN)).to.be.revertedWith(
      "Exceeds protocol MAX_SUPPLY",
    );
    await protocol.connect(alice).mintFromTime(10n * MIN);
    expect(await token.totalSupply()).to.equal(max);
    expect(await token.totalMinted()).to.equal(max);
    expect(await protocol.remainingSupply()).to.equal(0n);
  });

  it("reverts mintFromTime once MAX_SUPPLY is completely filled", async () => {
    const { token, protocol, alice, whale } = await loadFixture(fixture);
    const max = await token.MAX_SUPPLY();
    await token.harnessMint(whale.address, max);
    expect(await token.totalSupply()).to.equal(max);
    expect(await token.totalMinted()).to.equal(await token.totalSupply());
    await expect(protocol.connect(alice).mintFromTime(1n)).to.be.revertedWith("Exceeds protocol MAX_SUPPLY");
  });
});
