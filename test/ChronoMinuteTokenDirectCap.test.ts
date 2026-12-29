import { expect } from "chai";
import { ethers } from "hardhat";
import { impersonateAccount, setBalance, loadFixture } from "@nomicfoundation/hardhat-network-helpers";

describe("ChronoMinuteToken direct cap (mintByProtocol)", () => {
  async function fixture() {
    const [owner, alice] = await ethers.getSigners();
    const token = await ethers.deployContract("ChronoMinuteToken", [owner.address]);
    const protocolAddr = ethers.Wallet.createRandom().address;
    await token.setProtocolContract(protocolAddr);
    await impersonateAccount(protocolAddr);
    await setBalance(protocolAddr, ethers.parseEther("10"));
    const protocolSigner = await ethers.getSigner(protocolAddr);
    return { owner, alice, token, protocolAddr, protocolSigner };
  }

  it("reverts with 'Max supply reached' beyond MAX_SUPPLY", async () => {
    const { token, alice, protocolSigner } = await loadFixture(fixture);
    const max = await token.MAX_SUPPLY();
    await token.connect(protocolSigner).mintByProtocol(alice.address, max);
    expect(await token.totalSupply()).to.equal(max);
    await expect(token.connect(protocolSigner).mintByProtocol(alice.address, 1n)).to.be.revertedWith(
      "Max supply reached",
    );
  });

  it("reverts a single mint larger than MAX_SUPPLY", async () => {
    const { token, alice, protocolSigner } = await loadFixture(fixture);
    const max = await token.MAX_SUPPLY();
    await expect(token.connect(protocolSigner).mintByProtocol(alice.address, max + 1n)).to.be.revertedWith(
      "Max supply reached",
    );
  });

  it("restricts minting to the protocol contract", async () => {
    const { token, owner, alice } = await loadFixture(fixture);
    await expect(token.connect(owner).mintByProtocol(alice.address, 1n)).to.be.revertedWith("Only protocol");
    await expect(token.connect(alice).mintByProtocol(alice.address, 1n)).to.be.revertedWith("Only protocol");
  });

  it("allows wiring the protocol contract only once, by the owner", async () => {
    const { token, owner, alice } = await loadFixture(fixture);
    await expect(token.connect(owner).setProtocolContract(alice.address)).to.be.revertedWith(
      "Protocol already set",
    );
    await expect(token.connect(alice).setProtocolContract(alice.address))
      .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
      .withArgs(alice.address);
  });
});
