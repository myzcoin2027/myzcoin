import { useCallback, useEffect, useRef, useState } from "react";
import { Contract, JsonRpcProvider } from "ethers";
import { CredentialRequest, IDKitRequestWidget, any, type IDKitResult } from "@worldcoin/idkit";
import { LAUNCH_TIME, TOKEN_NAME, TOKEN_SYMBOL, type MyzcoinConfig } from "../config";
import { useWallet } from "../hooks/useWallet";
import { MyzcoinPanel } from "../components/MyzcoinPanel";
import { PoolPanel } from "../components/PoolPanel";
import { SelfTestPanel } from "../components/SelfTestPanel";
import { ERC20_ABI, PROTOCOL_ABI } from "../lib/abi";
import { captureVitalSamples } from "../lib/rppg";
import { isMobileBrowser, walletDeepLinks } from "../lib/walletLinks";
import type { Challenge, IdentityContext, IdentityEvidence, VitalSample } from "../lib/backend";

type WorldIdContext = Extract<IdentityContext, { provider: "worldid" }>;
interface PendingWorldId {
  ctx: WorldIdContext;
  resolve: (e: IdentityEvidence) => void;
  reject: (err: Error) => void;
}

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** Reads the immutable launchTime from the deployed protocol (falls back to the release constant). */
function useLaunchTime(config: MyzcoinConfig): number {
  const [launchTime, setLaunchTime] = useState<number>(LAUNCH_TIME);
  useEffect(() => {
    const rpc = new JsonRpcProvider(config.rpcUrl, config.chainId, { staticNetwork: true });
    new Contract(config.protocolAddress, PROTOCOL_ABI, rpc)
      .launchTime()
      .then((t: bigint) => setLaunchTime(Number(t)))
      .catch(() => undefined);
  }, [config.rpcUrl, config.chainId, config.protocolAddress]);
  return launchTime;
}

function launchCountdown(nowMs: number, launchTime: number): string | null {
  const left = Math.floor(launchTime - nowMs / 1000);
  if (left <= 0) return null;
  const d = Math.floor(left / 86400);
  const h = Math.floor((left % 86400) / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  return `${d}d ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

/** Testnet-only fallback identity (backend IDENTITY_PROVIDER=dev): one random subject per browser. */
function devSubjectId(): string {
  const key = "myzcoin.devSubjectId";
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
}

export function App({ config }: { config: MyzcoinConfig }) {
  const wallet = useWallet(config);
  const now = useNow();
  const launchTime = useLaunchTime(config);
  const countdown = launchCountdown(now, launchTime);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [vitals, setVitals] = useState<{ elapsedMs: number; bpm: number | null } | null>(null);
  const [worldId, setWorldId] = useState<PendingWorldId | null>(null);
  const settled = useRef(false);
  const [faucetMsg, setFaucetMsg] = useState<string | null>(null);

  const verifyIdentity = useCallback(async (challenge: Challenge): Promise<IdentityEvidence> => {
    const ctx = challenge.identity;
    if (ctx.provider === "dev") return { subjectId: devSubjectId() };
    if (ctx.signal.toLowerCase() !== challenge.walletAddress.toLowerCase()) {
      throw new Error("Identity request is not bound to this wallet.");
    }
    settled.current = false;
    return new Promise<IdentityEvidence>((resolve, reject) => setWorldId({ ctx, resolve, reject }));
  }, []);

  const finishWorldId = (fn: (p: PendingWorldId) => void) => {
    if (!worldId || settled.current) return;
    settled.current = true;
    fn(worldId);
    setWorldId(null);
  };

  const collectVitalSamples = useCallback(async (): Promise<VitalSample[]> => {
    if (!videoRef.current) throw new Error("Camera view is not ready.");
    setVitals({ elapsedMs: 0, bpm: null });
    try {
      return await captureVitalSamples({
        video: videoRef.current,
        durationMs: 20_000,
        onProgress: (p) => setVitals({ elapsedMs: p.elapsedMs, bpm: p.bpm }),
      });
    } finally {
      setVitals(null);
    }
  }, []);

  const faucet = async () => {
    if (!wallet.provider) return;
    setFaucetMsg("Requesting test USDT…");
    try {
      const usdt = new Contract(config.usdtAddress, ERC20_ABI, await wallet.provider.getSigner());
      await (await usdt.faucet()).wait();
      setFaucetMsg("Test USDT received.");
    } catch (err) {
      setFaucetMsg((err as Error).message);
    }
  };

  const link = (addr: string) => `${config.explorerUrl}/address/${addr}`;

  return (
    <main>
      <header>
        <h1>
          {TOKEN_NAME} <span className="muted">({TOKEN_SYMBOL})</span>
        </h1>
        <p className="tagline">1 minute of life = 1 {TOKEN_SYMBOL}. One human, one wallet.</p>
        <p className="muted">
          {config.chainName}
          {config.testnet && " · TESTNET"}
        </p>
      </header>

      {countdown && (
        <section className="card launch">
          <p>
            Activation opens{" "}
            {launchTime === LAUNCH_TIME
              ? "1 January 2027, 00:00 (UTC+7)"
              : new Date(launchTime * 1000).toLocaleString()}
          </p>
          <p className="countdown">{countdown}</p>
        </section>
      )}

      {!wallet.hasWallet ? (
        <section className="card">
          {isMobileBrowser(navigator.userAgent) ? (
            <>
              <p>This browser has no wallet. Open this page inside your wallet app:</p>
              {walletDeepLinks(window.location.href).map((l) => (
                <a key={l.name} className="button-link" href={l.href} rel="noopener noreferrer">
                  Open in {l.name}
                </a>
              ))}
              <p className="muted">Or copy this page link into your wallet's built-in browser.</p>
            </>
          ) : (
            <p>
              Install an EVM wallet such as{" "}
              <a href="https://metamask.io/download/" target="_blank" rel="noopener noreferrer">MetaMask</a> to continue.
            </p>
          )}
        </section>
      ) : !wallet.account ? (
        <section className="card">
          <button className="primary" onClick={wallet.connect}>Connect wallet</button>
        </section>
      ) : !wallet.onCorrectChain ? (
        <section className="card">
          <p>Your wallet is on another network.</p>
          <button className="primary" onClick={wallet.switchChain}>Switch to {config.chainName}</button>
        </section>
      ) : (
        <>
          <p className="muted account">Connected: {wallet.account}</p>
          <div className="card">
            <MyzcoinPanel
              provider={wallet.provider}
              account={wallet.account}
              config={config}
              verifyIdentity={verifyIdentity}
              collectVitalSamples={collectVitalSamples}
            />
          </div>
          {countdown && (
            <SelfTestPanel
              account={wallet.account}
              backendUrl={config.backendUrl}
              verifyIdentity={verifyIdentity}
              collectVitalSamples={collectVitalSamples}
            />
          )}
          <PoolPanel provider={wallet.provider!} account={wallet.account} config={config} />
          {config.testnet && (
            <section className="card">
              <button onClick={faucet}>Get 100 test USDT</button>
              {faucetMsg && <p>{faucetMsg}</p>}
            </section>
          )}
        </>
      )}
      {wallet.error && <p role="alert">{wallet.error}</p>}

      <section className={`card vitals ${vitals ? "" : "hidden"}`} aria-hidden={!vitals}>
        <p>Face the camera in good light and keep still. Video never leaves your device.</p>
        <video ref={videoRef} muted playsInline />
        {vitals && (
          <p>
            {Math.min(100, Math.round(vitals.elapsedMs / 200))}% · pulse {vitals.bpm ? `${vitals.bpm} bpm` : "reading…"}
          </p>
        )}
      </section>

      {worldId && (
        <IDKitRequestWidget
          open
          onOpenChange={(open) => {
            if (!open) finishWorldId((p) => p.reject(new Error("World ID verification was cancelled.")));
          }}
          app_id={worldId.ctx.app_id}
          action={worldId.ctx.action}
          rp_context={worldId.ctx.rp_context}
          environment={worldId.ctx.environment}
          allow_legacy_proofs={false}
          require_user_presence
          constraints={any(
            ...(worldId.ctx.credentials ?? ["proof_of_human"]).map((c) => CredentialRequest(c, { signal: worldId.ctx.signal })),
          )}
          onSuccess={(result: IDKitResult) => finishWorldId((p) => p.resolve({ worldId: result }))}
          onError={(code) => finishWorldId((p) => p.reject(new Error(`World ID error: ${code}`)))}
        />
      )}

      <footer>
        <p>
          Contracts:{" "}
          <a href={link(config.tokenAddress)} target="_blank" rel="noreferrer">MYZ token</a> ·{" "}
          <a href={link(config.protocolAddress)} target="_blank" rel="noreferrer">Protocol</a>
        </p>
        <p className="muted">Unaudited experimental software. Nothing here is financial advice.</p>
      </footer>
    </main>
  );
}
