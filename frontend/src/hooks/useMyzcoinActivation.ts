import { useCallback, useEffect, useState } from "react";
import { BrowserProvider, Contract, getAddress } from "ethers";
import { ACTIVATION_FEE, type MyzcoinConfig } from "../config";
import { ERC20_ABI, PROTOCOL_ABI } from "../lib/abi";
import {
  requestAttestation,
  requestChallenge,
  type Challenge,
  type IdentityEvidence,
  type VitalSample,
} from "../lib/backend";
import { describeError } from "../lib/errors";
import { notifyChainChanged } from "../lib/events";
import { checkGasFunds, formatUsdt } from "../lib/format";

export type ActivationStep =
  | "idle"
  | "checking"
  | "challenge"
  | "identity"
  | "sampling"
  | "attesting"
  | "approving"
  | "activating"
  | "done"
  | "error";

export interface UseMyzcoinActivationOptions {
  provider: BrowserProvider | null;
  account: string | null;
  config: MyzcoinConfig;
  /** Identity fields for /auth/attest (none for the wallet-bound backend; a dev subject id on test backends). */
  verifyIdentity: (challenge: Challenge) => Promise<IdentityEvidence>;
  /** Capture vital samples AFTER the challenge is issued (samples must fall inside the challenge window). */
  collectVitalSamples: (challenge: Challenge) => Promise<VitalSample[]>;
}

/** /auth/challenge -> vital capture -> /auth/attest -> exact 1 USDT approve -> activateWallet(proof) */
export function useMyzcoinActivation(opts: UseMyzcoinActivationOptions) {
  const { provider, account, config, collectVitalSamples, verifyIdentity } = opts;
  const [step, setStep] = useState<ActivationStep>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [isActivated, setIsActivated] = useState<boolean | null>(null);
  const [gasWarning, setGasWarning] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!provider || !account) return setIsActivated(null);
    const protocol = new Contract(config.protocolAddress, PROTOCOL_ABI, provider);
    const user = await protocol.users(account);
    setIsActivated(Boolean(user.activated));
  }, [provider, account, config.protocolAddress]);

  useEffect(() => {
    refresh().catch(() => setIsActivated(null));
  }, [refresh]);

  const activate = useCallback(async () => {
    setError(null);
    setTxHash(null);
    setGasWarning(null);
    try {
      if (!provider || !account) throw new Error("Connect your wallet first.");
      setStep("checking");
      const network = await provider.getNetwork();
      if (Number(network.chainId) !== config.chainId) throw new Error(`Switch your wallet to ${config.chainName}.`);

      const signer = await provider.getSigner();
      const wallet = getAddress(await signer.getAddress());
      const protocol = new Contract(config.protocolAddress, PROTOCOL_ABI, signer);
      const usdt = new Contract(config.usdtAddress, ERC20_ABI, signer);

      if (!(await protocol.isLaunched())) throw new Error("Not launched");
      if (await protocol.paused()) throw new Error("Protocol paused");
      if ((await protocol.users(wallet)).activated) {
        setIsActivated(true);
        setStep("done");
        return;
      }
      const balance: bigint = await usdt.balanceOf(wallet);
      if (balance < ACTIVATION_FEE) {
        throw new Error(`Activation costs ${formatUsdt(ACTIVATION_FEE)}; your balance is ${formatUsdt(balance)}.`);
      }
      const gas = checkGasFunds(await provider.getBalance(wallet), balance);
      if (gas === "insufficient") {
        throw new Error(
          `Add a little ETH on ${config.chainName} for gas (about 0.0001 ETH) before activating. Without ETH your wallet may charge gas in USDT and the ${formatUsdt(ACTIVATION_FEE)} fee will no longer be covered.`,
        );
      }
      if (gas === "low-eth") {
        setGasWarning(
          "Your ETH is too low to pay gas, so your wallet will likely pay the network fee in USDT0 (about $0.12 per transaction, two transactions). You hold at least 1.3 USDT0, so the 1 USDT0 fee is still covered. Do not spend USDT0 elsewhere until activation completes. To pay gas in ETH instead, add about 0.0001 ETH first.",
        );
      }

      setStep("challenge");
      const challenge = await requestChallenge(config.backendUrl, wallet, config.chainId, config.protocolAddress);

      setStep("identity");
      const identity = await verifyIdentity(challenge);

      setStep("sampling");
      const samples = await collectVitalSamples(challenge);

      setStep("attesting");
      const attestation = await requestAttestation(config.backendUrl, {
        challengeId: challenge.challengeId,
        walletAddress: wallet,
        samples,
        ...identity,
      });
      if (
        attestation.chainId !== config.chainId ||
        getAddress(attestation.protocolContract) !== getAddress(config.protocolAddress)
      ) {
        throw new Error("Attestation was issued for a different chain or protocol.");
      }

      const allowance: bigint = await usdt.allowance(wallet, config.protocolAddress);
      if (allowance < ACTIVATION_FEE) {
        setStep("approving");
        await (await usdt.approve(config.protocolAddress, ACTIVATION_FEE)).wait();
      }

      if (Math.floor(Date.now() / 1000) >= attestation.deadline - 15) {
        throw new Error("Human proof expired; please verify again.");
      }
      setStep("activating");
      const tx = await protocol.activateWallet(attestation.proof);
      setTxHash(tx.hash);
      await tx.wait();
      setIsActivated(true);
      setStep("done");
      notifyChainChanged();
    } catch (err) {
      setError(describeError(err));
      setStep("error");
    }
  }, [provider, account, config, collectVitalSamples, verifyIdentity]);

  return { step, error, gasWarning, txHash, isActivated, activate, refresh, activationFeeLabel: formatUsdt(ACTIVATION_FEE) };
}
