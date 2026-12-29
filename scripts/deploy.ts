import hre from "hardhat";
import fs from "node:fs";
import { deployRelease, deploymentPath, loadReleaseConfig } from "./lib/release";

async function main() {
  const { chainId } = await hre.ethers.provider.getNetwork();
  const cfg = loadReleaseConfig(hre, chainId);
  const out = deploymentPath(cfg.networkName, "deploy");

  if (cfg.isLive && process.env.CONFIRM_DEPLOY !== cfg.networkName) {
    throw new Error(`Refusing to deploy to ${cfg.networkName}: set CONFIRM_DEPLOY=${cfg.networkName} to proceed`);
  }
  if (cfg.isLive && fs.existsSync(out)) {
    throw new Error(`${out} already exists; refusing to overwrite a live deployment record`);
  }

  const dep = await deployRelease(hre, cfg);
  fs.mkdirSync("deployments", { recursive: true });
  fs.writeFileSync(out, JSON.stringify(dep, null, 2) + "\n");
  console.log(`\nDeployment record written to ${out}`);
  console.log(`Next: npx hardhat run scripts/release-check.ts --network ${hre.network.name}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
