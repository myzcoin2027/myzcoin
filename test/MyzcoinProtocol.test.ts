import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";

const LAUNCH_NOW = 0n; // activation open immediately in unit tests

const MYZ = 10n ** 18n;
const USDT = 1_000_000n;
const coder = ethers.AbiCoder.defaultAbiCoder();
const mockProof = (humanId: string) => coder.encode(["bytes32"], [humanId]);
const humanA = ethers.id("human-A");
const humanB = ethers.id("human-B");

describe("MyzcoinProtocol", () => {
  async function deployFixture() {
    const [owner, lp, treasury, alice, bob, carol] = await ethers.getSigners();

    const usdt = await ethers.deployContract("MockUSDT");
    const token = await ethers.deployContract("MyzcoinToken", [owner.address]);
    const verifier = await ethers.deployContract("MockVitalHumanVerifier");
    const protocol = await ethers.deployContract("MyzcoinProtocol", [
      owner.address,
      await usdt.getAddress(),
      await token.getAddress(),
      await verifier.getAddress(),
      lp.address,
      treasury.address,
      LAUNCH_NOW,
    ]);
    await token.setProtocolContract(await protocol.getAddress());

    for (const u of [alice, bob, carol]) {
      await usdt.connect(u).faucet();
      await usdt.connect(u).approve(await protocol.getAddress(), USDT);
    }
    return { owner, lp, treasury, alice, bob, carol, usdt, token, verifier, protocol };
  }

  async function activatedFixture() {
    const f = await deployFixture();
    await f.protocol.connect(f.alice).activateWallet(mockProof(humanA));
    return f;
  }

  describe("token identity", () => {
    it("is Myzcoin (MYZ) with 18 decimals and USDT has 6 decimals", async () => {
      const { token, usdt } = await loadFixture(deployFixture);
      expect(await token.name()).to.equal("Myzcoin");
      expect(await token.symbol()).to.equal("MYZ");
      expect(await token.decimals()).to.equal(18n);
      expect(await usdt.decimals()).to.equal(6n);
    });
  });

  describe("activation", () => {
    it("charges exactly 1 USDT split 70% LP / 30% treasury", async () => {
      const { protocol, usdt, alice, lp, treasury } = await loadFixture(deployFixture);
      await expect(protocol.connect(alice).activateWallet(mockProof(humanA)))
        .to.emit(protocol, "WalletActivated")
        .withArgs(alice.address, humanA, 700_000n, 300_000n);
      expect(await usdt.balanceOf(lp.address)).to.equal(700_000n);
      expect(await usdt.balanceOf(treasury.address)).to.equal(300_000n);
      expect(await usdt.balanceOf(alice.address)).to.equal(1_000n * USDT - USDT);
      expect((await protocol.users(alice.address)).activated).to.equal(true);
    });

    it("rejects bots (verifier returns zero humanId)", async () => {
      const { protocol, alice } = await loadFixture(deployFixture);
      await expect(protocol.connect(alice).activateWallet(mockProof(ethers.ZeroHash))).to.be.revertedWith(
        "Human verification failed",
      );
    });

    it("rejects Sybil wallets reusing the same humanId", async () => {
      const { protocol, bob } = await loadFixture(activatedFixture);
      await expect(protocol.connect(bob).activateWallet(mockProof(humanA))).to.be.revertedWith(
        "Human already registered",
      );
    });

    it("rejects double activation of the same wallet", async () => {
      const { protocol, alice } = await loadFixture(activatedFixture);
      await expect(protocol.connect(alice).activateWallet(mockProof(humanB))).to.be.revertedWith(
        "Already activated",
      );
    });

    it("reverts without USDT approval", async () => {
      const { protocol, usdt, bob } = await loadFixture(deployFixture);
      await usdt.connect(bob).approve(await protocol.getAddress(), 0);
      await expect(protocol.connect(bob).activateWallet(mockProof(humanB))).to.be.reverted;
    });

    it("blocks activation until launchTime, then opens exactly at launchTime", async () => {
      const { owner, lp, treasury, alice, usdt, token, verifier } = await loadFixture(deployFixture);
      const launch = BigInt(await time.latest()) + 3_600n;
      const gated = await ethers.deployContract("MyzcoinProtocol", [
        owner.address,
        await usdt.getAddress(),
        await token.getAddress(),
        await verifier.getAddress(),
        lp.address,
        treasury.address,
        launch,
      ]);
      await usdt.connect(alice).approve(await gated.getAddress(), USDT);
      expect(await gated.isLaunched()).to.equal(false);

      await time.setNextBlockTimestamp(launch - 1n);
      await expect(gated.connect(alice).activateWallet(mockProof(humanA))).to.be.revertedWith("Not launched");

      await time.setNextBlockTimestamp(launch);
      await expect(gated.connect(alice).activateWallet(mockProof(humanA))).to.emit(gated, "WalletActivated");
      expect(await gated.isLaunched()).to.equal(true);
    });
  });

  describe("minting", () => {
    it("requires an activated wallet", async () => {
      const { protocol, bob } = await loadFixture(activatedFixture);
      expect(await protocol.getMaxMintable(bob.address)).to.equal(0n);
      await expect(protocol.connect(bob).mintFromTime(MYZ)).to.be.revertedWith("Wallet not activated");
    });

    it("caps the initial mint at 60 MYZ", async () => {
      const { protocol, token, alice } = await loadFixture(activatedFixture);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(60n * MYZ);
      await expect(protocol.connect(alice).mintFromTime(61n * MYZ)).to.be.revertedWith(
        "Exceeds time-based mint cap",
      );
      await expect(protocol.connect(alice).mintFromTime(60n * MYZ)).to.emit(protocol, "TimeMinted");
      expect(await token.balanceOf(alice.address)).to.equal(60n * MYZ);
      expect((await protocol.users(alice.address)).hasMintedFirst).to.equal(true);
    });

    it("accrues 1 MYZ per full minute after the first mint", async () => {
      const { protocol, alice } = await loadFixture(activatedFixture);
      await protocol.connect(alice).mintFromTime(60n * MYZ);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(0n);
      await expect(protocol.connect(alice).mintFromTime(1n)).to.be.revertedWith("Exceeds time-based mint cap");

      const last = (await protocol.users(alice.address)).lastMintTimestamp;
      await time.increaseTo(last + 59n);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(0n);
      await time.increaseTo(last + 60n);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(MYZ);
      await time.increaseTo(last + 5n * 60n);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(5n * MYZ);
    });

    it("does not roll over unminted minutes (partial mint resets the clock)", async () => {
      const { protocol, token, alice } = await loadFixture(activatedFixture);
      await protocol.connect(alice).mintFromTime(60n * MYZ);
      await time.increase(5 * 60);
      await protocol.connect(alice).mintFromTime(2n * MYZ); // 3 accrued MYZ forfeited
      expect(await protocol.getMaxMintable(alice.address)).to.equal(0n);
      await expect(protocol.connect(alice).mintFromTime(MYZ)).to.be.revertedWith("Exceeds time-based mint cap");
      await time.increase(60);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(MYZ);
      expect(await token.balanceOf(alice.address)).to.equal(62n * MYZ);
    });

    it("rejects zero-amount mints", async () => {
      const { protocol, alice } = await loadFixture(activatedFixture);
      await expect(protocol.connect(alice).mintFromTime(0)).to.be.revertedWith("Amount must be > 0");
    });
  });

  describe("pool deposits and withdrawals", () => {
    async function mintedFixture() {
      const f = await activatedFixture();
      await f.protocol.connect(f.alice).mintFromTime(60n * MYZ);
      await f.token.connect(f.alice).approve(await f.protocol.getAddress(), ethers.MaxUint256);
      return f;
    }

    it("caps deposits at 1 MYZ per elapsed minute", async () => {
      const { protocol, alice } = await loadFixture(mintedFixture);
      await expect(protocol.connect(alice).deposit(MYZ)).to.be.revertedWith("Exceeds time-based deposit cap");
      await time.increase(3 * 60);
      expect(await protocol.getMaxDepositable(alice.address)).to.equal(3n * MYZ);
      await expect(protocol.connect(alice).deposit(4n * MYZ)).to.be.revertedWith(
        "Exceeds time-based deposit cap",
      );
      await expect(protocol.connect(alice).deposit(3n * MYZ))
        .to.emit(protocol, "Deposited")
        .withArgs(alice.address, 3n * MYZ);
      expect(await protocol.getMaxDepositable(alice.address)).to.equal(0n);
      await expect(protocol.connect(alice).deposit(MYZ)).to.be.revertedWith("Exceeds time-based deposit cap");
      expect((await protocol.users(alice.address)).poolBalance).to.equal(3n * MYZ);
    });

    it("rejects deposits from inactive wallets", async () => {
      const { protocol, bob } = await loadFixture(mintedFixture);
      await expect(protocol.connect(bob).deposit(MYZ)).to.be.revertedWith("Wallet not activated");
    });

    it("allows immediate withdrawals with no cooldown", async () => {
      const { protocol, token, alice } = await loadFixture(mintedFixture);
      await time.increase(10 * 60);
      await protocol.connect(alice).deposit(10n * MYZ);
      await expect(protocol.connect(alice).withdraw(4n * MYZ))
        .to.emit(protocol, "Withdrawn")
        .withArgs(alice.address, 4n * MYZ);
      await protocol.connect(alice).withdraw(6n * MYZ);
      expect(await token.balanceOf(alice.address)).to.equal(60n * MYZ);
      expect(await protocol.totalPooled()).to.equal(0n);
      await expect(protocol.connect(alice).withdraw(1n)).to.be.revertedWith("Insufficient pool balance");
    });

    it("allows immediate MYZ transfers with no cooldown", async () => {
      const { token, alice, bob } = await loadFixture(mintedFixture);
      await token.connect(alice).transfer(bob.address, 10n * MYZ);
      await token.connect(alice).transfer(bob.address, 10n * MYZ);
      expect(await token.balanceOf(bob.address)).to.equal(20n * MYZ);
    });
  });

  describe("emergency pause", () => {
    async function pausableFixture() {
      const f = await activatedFixture();
      await f.protocol.connect(f.alice).mintFromTime(60n * MYZ);
      await f.token.connect(f.alice).approve(await f.protocol.getAddress(), ethers.MaxUint256);
      await time.increase(10 * 60);
      await f.protocol.connect(f.alice).deposit(5n * MYZ);
      await f.protocol.setPauseGuardian(f.carol.address);
      return f;
    }

    it("halts activation, minting and deposits while paused", async () => {
      const { protocol, alice, bob, carol } = await loadFixture(pausableFixture);
      await expect(protocol.connect(carol).pause()).to.emit(protocol, "Paused").withArgs(carol.address);
      await time.increase(5 * 60);
      await expect(protocol.connect(bob).activateWallet(mockProof(humanB))).to.be.revertedWithCustomError(
        protocol,
        "EnforcedPause",
      );
      await expect(protocol.connect(alice).mintFromTime(MYZ)).to.be.revertedWithCustomError(protocol, "EnforcedPause");
      await expect(protocol.connect(alice).deposit(MYZ)).to.be.revertedWithCustomError(protocol, "EnforcedPause");

      await expect(protocol.connect(carol).unpause()).to.emit(protocol, "Unpaused");
      await expect(protocol.connect(alice).mintFromTime(MYZ)).to.emit(protocol, "TimeMinted");
      await expect(protocol.connect(bob).activateWallet(mockProof(humanB))).to.emit(protocol, "WalletActivated");
    });

    it("does not count paused time toward mint or deposit accrual, across multiple pauses", async () => {
      const { protocol, alice, carol } = await loadFixture(pausableFixture);
      await protocol.connect(alice).mintFromTime(await protocol.getMaxMintable(alice.address));
      const t0 = BigInt((await protocol.users(alice.address)).lastMintTimestamp);
      const ts = async (p: Promise<{ wait: () => Promise<any> }>) =>
        BigInt((await ethers.provider.getBlock((await (await p).wait()).blockNumber))!.timestamp);
      const expectedMintable = async () => {
        const now = BigInt(await time.latest());
        return ((now - t0 - (await protocol.pausedDurationTotal())) / 60n) * MYZ;
      };

      await time.increaseTo(t0 + 90n);
      const p1 = await ts(protocol.connect(carol).pause());
      await time.increase(10 * 60);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(MYZ); // frozen while paused
      expect(await protocol.pausedDurationTotal()).to.equal(BigInt(await time.latest()) - p1);
      const u1 = await ts(protocol.connect(carol).unpause());
      expect(await protocol.totalPausedDuration()).to.equal(u1 - p1);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(MYZ);
      expect(await protocol.getMaxDepositable(alice.address)).to.be.lessThan(3n * MYZ);

      await time.increase(30);
      const p2 = await ts(protocol.connect(carol).pause());
      await time.increase(120);
      const u2 = await ts(protocol.connect(carol).unpause());
      expect(await protocol.totalPausedDuration()).to.equal(u1 - p1 + (u2 - p2));
      expect(await protocol.pausedAt()).to.equal(0n);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(await expectedMintable());
      expect(await protocol.getMaxMintable(alice.address)).to.equal(2n * MYZ);

      await expect(protocol.connect(alice).mintFromTime(3n * MYZ)).to.be.revertedWith("Exceeds time-based mint cap");
      await protocol.connect(alice).mintFromTime(2n * MYZ);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(0n);
      await time.increase(60);
      expect(await protocol.getMaxMintable(alice.address)).to.equal(MYZ);
    });

    it("never blocks withdrawals or MYZ transfers", async () => {
      const { protocol, token, alice, bob, carol } = await loadFixture(pausableFixture);
      await protocol.connect(carol).pause();
      await expect(protocol.connect(alice).withdraw(5n * MYZ)).to.emit(protocol, "Withdrawn");
      await token.connect(alice).transfer(bob.address, 10n * MYZ);
      expect(await token.balanceOf(bob.address)).to.equal(10n * MYZ);
    });

    it("lets only the guardian or owner pause, and only the owner appoint the guardian", async () => {
      const { protocol, owner, alice, carol } = await loadFixture(pausableFixture);
      await expect(protocol.connect(alice).pause()).to.be.revertedWith("Not pause guardian");
      await protocol.connect(owner).pause();
      await expect(protocol.connect(alice).unpause()).to.be.revertedWith("Not pause guardian");
      await protocol.connect(carol).unpause();
      await expect(protocol.connect(alice).setPauseGuardian(alice.address))
        .to.be.revertedWithCustomError(protocol, "OwnableUnauthorizedAccount")
        .withArgs(alice.address);
      await expect(protocol.connect(owner).setPauseGuardian(ethers.ZeroAddress))
        .to.emit(protocol, "PauseGuardianUpdated")
        .withArgs(carol.address, ethers.ZeroAddress);
      await expect(protocol.connect(carol).pause()).to.be.revertedWith("Not pause guardian");
    });
  });

  describe("admin", () => {
    it("lets only the owner rotate the human verifier", async () => {
      const { protocol, alice, owner } = await loadFixture(deployFixture);
      await expect(protocol.connect(alice).setHumanVerifier(alice.address))
        .to.be.revertedWithCustomError(protocol, "OwnableUnauthorizedAccount")
        .withArgs(alice.address);
      await expect(protocol.connect(owner).setHumanVerifier(ethers.ZeroAddress)).to.be.revertedWith(
        "Invalid verifier",
      );
    });
  });
});
