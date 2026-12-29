import hre from "hardhat";
import fs from "node:fs";
import { CRITICAL_CHECKS, deploymentPath, loadReleaseConfig, runReleaseCheck, type Deployment } from "./lib/release";

async function main() {
  const { chainId } = await hre.ethers.provider.getNetwork();
  const cfg = loadReleaseConfig(hre, chainId);
  const input = process.env.DEPLOYMENT_FILE ?? deploymentPath(cfg.networkName, "deploy");
  const dep = JSON.parse(fs.readFileSync(input, "utf8")) as Deployment;

  const result = await runReleaseCheck(hre, dep, cfg);
  const out = deploymentPath(cfg.networkName, "check");
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + "\n");

  for (const [name, pass] of Object.entries(result.checks)) {
    const critical = (CRITICAL_CHECKS as readonly string[]).includes(name) ? " [ABORT CRITERIA]" : "";
    console.log(`${pass ? "✔" : "✖"} ${name}${critical}`);
  }
  for (const s of result.skipped) console.log(`- skipped: ${s}`);
  for (const [k, v] of Object.entries(result.info)) console.log(`  ${k}: ${v}`);
  console.log(`\nSnapshot archived to ${out}`);

  if (!result.ok) {
    console.error(`\n✖ RELEASE ABORTED — failing checks: ${result.abortReasons.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("\n✔ All release checks passed");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
