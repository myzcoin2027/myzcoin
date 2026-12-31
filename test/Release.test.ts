import { expect } from "chai";
import hre, { ethers } from "hardhat";
import { impersonateAccount, setBalance, time } from "@nomicfoundation/hardhat-network-helpers";
import {
  assertDeployable,
  deployRelease,
  loadReleaseConfig,
  runReleaseCheck,
  RELEASE_LAUNCH_TIME,
} from "../scripts/lib/release";

describe("Release deploy + release-check", () => {
  async function releaseEnv() {
    const [, lp, treasury, safe, attestor] = await ethers.getSigners();
    return {
      LP_RECEIVER_ADDRESS: lp.address,
      TREASURY_RECEIVER_ADDRESS: treasury.address,
      SAFE_ADDRESS: safe.address,
      ATTESTATION_SIGNER_ADDRESS: attestor.address,
      LAUNCH_TIME: (BigInt(await time.latest()) + 3_600n).toString(),
      TIMELOCK_MIN_DELAY_SECONDS: "172800",
    };
  }

  it("deploys with no mocks except local USDT and passes every release check", async () => {
    const cfg = loadReleaseConfig(hre, 31337n, await releaseEnv());
    const dep = await deployRelease(hre, cfg, () => {});
    const result = await runReleaseCheck(hre, dep, cfg);
    expect(result.abortReasons).to.deep.equal([]);
    expect(result.ok).to.equal(true);
    expect(result.info.isLaunched).to.equal(false);
  });

  it("aborts when the protocol verifier is swapped to MockVitalHumanVerifier", async () => {
    const cfg = loadReleaseConfig(hre, 31337n, await releaseEnv());
    const dep = await deployRelease(hre, cfg, () => {});
    const mock = await ethers.deployContract("MockVitalHumanVerifier");

    await impersonateAccount(dep.contracts.timelock);
    await setBalance(dep.contracts.timelock, ethers.parseEther("1"));
    const timelockSigner = await ethers.getSigner(dep.contracts.timelock);
    const protocol = await ethers.getContractAt("MyzcoinProtocol", dep.contracts.protocol);
    await protocol.connect(timelockSigner).setHumanVerifier(await mock.getAddress());

    const result = await runReleaseCheck(hre, dep, cfg);
    expect(result.ok).to.equal(false);
    expect(result.abortReasons).to.include.members(["protocolVerifierMatch", "humanVerifierIsSignatureVerifier"]);
  });

  it("accepts the verifier moved to the Timelock, which then rotates the signer only after the delay", async () => {
    const cfg = loadReleaseConfig(hre, 31337n, await releaseEnv());
    const dep = await deployRelease(hre, cfg, () => {});
    const [, , , safe, , newSigner] = await ethers.getSigners();
    const verifier = await ethers.getContractAt("SignatureVitalHumanVerifier", dep.contracts.verifier);
    const timelock = await ethers.getContractAt("MyzcoinTimelock", dep.contracts.timelock);
    await verifier.connect(safe).transferOwnership(dep.contracts.timelock);

    const result = await runReleaseCheck(hre, dep, cfg);
    expect(result.checks.verifierOwnedByGovernance).to.equal(true);
    expect(result.info.verifierOwner).to.equal("timelock");

    await expect(verifier.connect(safe).setAttestationSigner(newSigner.address))
      .to.be.revertedWithCustomError(verifier, "OwnableUnauthorizedAccount")
      .withArgs(safe.address);
    const data = verifier.interface.encodeFunctionData("setAttestationSigner", [newSigner.address]);
    const salt = ethers.id("rotate");
    await timelock.connect(safe).schedule(dep.contracts.verifier, 0, data, ethers.ZeroHash, salt, 172_800);
    await expect(timelock.connect(safe).execute(dep.contracts.verifier, 0, data, ethers.ZeroHash, salt)).to.be.revertedWithCustomError(
      timelock,
      "TimelockUnexpectedOperationState",
    );
    await time.increase(172_800);
    await timelock.connect(safe).execute(dep.contracts.verifier, 0, data, ethers.ZeroHash, salt);
    expect(await verifier.attestationSigner()).to.equal(newSigner.address);
  });

  it("refuses to deploy mocks or the test harness to live networks", () => {
    for (const name of ["MockVitalHumanVerifier", "MyzcoinTokenHarness"]) {
      expect(() => assertDeployable(name, { isLive: true, isMainnet: false })).to.throw(/never be deployed/);
    }
    expect(() => assertDeployable("MockUSDT", { isLive: true, isMainnet: true })).to.throw(/mainnet/);
    expect(() => assertDeployable("MockUSDT", { isLive: true, isMainnet: false })).not.to.throw();
  });

  it("enforces mainnet USDT0, launch time and 48h timelock", async () => {
    const env = {
      ...(await releaseEnv()),
      USDT_ADDRESS: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
      LAUNCH_TIME: RELEASE_LAUNCH_TIME.toString(),
      SAFE_OWNERS: (await ethers.getSigners()).slice(5, 8).map((s) => s.address).join(","),
    };
    expect(loadReleaseConfig(hre, 42161n, env).launchTime).to.equal(1798736400n);
    expect(() => loadReleaseConfig(hre, 42161n, { ...env, SAFE_OWNERS: undefined })).to.throw(/SAFE_OWNERS/);
    expect(() => loadReleaseConfig(hre, 42161n, { ...env, SAFE_ADDRESS: env.SAFE_OWNERS.split(",")[0] })).to.throw(
      /not one of SAFE_OWNERS/,
    );
    expect(() => loadReleaseConfig(hre, 42161n, { ...env, USDT_ADDRESS: undefined })).to.throw(/USDT0/);
    expect(() => loadReleaseConfig(hre, 42161n, { ...env, LAUNCH_TIME: "1798736399" })).to.throw(/LAUNCH_TIME/);
    expect(() => loadReleaseConfig(hre, 42161n, { ...env, TIMELOCK_MIN_DELAY_SECONDS: "3600" })).to.throw(/48h/);
  });
});
