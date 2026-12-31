import { useCallback, useEffect, useRef, useState } from "react";
import { Contract, JsonRpcProvider } from "ethers";
import { LAUNCH_TIME, TOKEN_NAME, TOKEN_SYMBOL, type MyzcoinConfig } from "../config";
import { useWallet } from "../hooks/useWallet";
import { MyzcoinPanel } from "../components/MyzcoinPanel";
import { PoolPanel } from "../components/PoolPanel";
import { SelfTestPanel } from "../components/SelfTestPanel";
import { VitalsDebug, type DebugRow } from "../components/VitalsDebug";
import { ERC20_ABI, PROTOCOL_ABI } from "../lib/abi";
import { RPPG_TARGET_SAMPLES, captureVitalSamples, roiRect, type CaptureProgress } from "../lib/rppg";
import { isMobileBrowser, walletDeepLinks } from "../lib/walletLinks";
import type { Challenge, IdentityEvidence, VitalSample } from "../lib/backend";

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
  const [vitals, setVitals] = useState<CaptureProgress | null>(null);
  const [faucetMsg, setFaucetMsg] = useState<string | null>(null);
  // Wake the attestation backend (free hosting sleeps when idle) while the visitor connects a wallet.
  useEffect(() => {
    fetch(`${config.backendUrl}/health`).catch(() => {});
  }, [config.backendUrl]);
  // `?debug=1` only works in `vite dev` or builds made with VITE_VITALS_DEBUG=1; production ignores it.
  const debug =
    (import.meta.env.DEV || import.meta.env.VITE_VITALS_DEBUG === "1") &&
    typeof location !== "undefined" &&
    new URLSearchParams(location.search).has("debug");
  const [debugLatest, setDebugLatest] = useState<DebugRow | null>(null);
  const [debugLog, setDebugLog] = useState<DebugRow[]>([]);
  const [videoSize, setVideoSize] = useState<[number, number]>([0, 0]);
  const [debugRoi, setDebugRoi] = useState<HTMLCanvasElement | null>(null);
  const [debugTrace, setDebugTrace] = useState<[number, number, number, number][]>([]);

  const verifyIdentity = useCallback(async (challenge: Challenge): Promise<IdentityEvidence> => {
    return challenge.identity.provider === "dev" ? { subjectId: devSubjectId() } : {};
  }, []);

  const collectVitalSamples = useCallback(async (): Promise<VitalSample[]> => {
    if (!videoRef.current) throw new Error("Camera view is not ready.");
    setVitals({ elapsedMs: 0, good: 0, bpm: null, issue: null });
    if (debug) setDebugLog([]);
    try {
      return await captureVitalSamples({
        video: videoRef.current,
        durationMs: 20_000,
        onProgress: setVitals,
        onDebug: debug
          ? ({ roi, trace, ...row }) => {
              setDebugRoi(roi);
              setDebugTrace(trace);
              setDebugLatest(row);
              setDebugLog((l) => [...l, row]);
            }
          : undefined,
      });
    } finally {
      setVitals(null);
    }
  }, [debug]);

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
          <img className="logo" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={48} height={48} />
          {TOKEN_NAME} <span className="muted">({TOKEN_SYMBOL})</span>
        </h1>
        <p className="tagline">1 minute of life = 1 {TOKEN_SYMBOL}.</p>
        <p className="muted">
          {config.chainName}
          {config.testnet && " · TESTNET"}
        </p>
      </header>

      <section className="card fee">
        <p>
          <strong>
            Activation fee: 1 {config.testnet ? "test USDT" : "USDT0"} on {config.chainName} + a little ETH for gas
          </strong>
        </p>
        <ul className="fee-needs">
          <li>
            <strong>1 {config.testnet ? "test USDT" : "USDT0"}</strong>: the one-time fee (70% to liquidity, 30% to
            treasury).
          </li>
          <li>
            <strong>About 0.0001 ETH</strong> on {config.chainName}: network gas for two transactions (approve +
            activate), usually under $0.05.
          </li>
          <li>
            No ETH? Some wallets (e.g. MetaMask) offer to pay gas in USDT0 and add a service fee of about $0.12 per
            transaction. In that case hold at least <strong>1.3 {config.testnet ? "test USDT" : "USDT0"}</strong>, or
            the activation will fail after the approve.
          </li>
        </ul>
        <p>
          {config.testnet ? "Test USDT" : "USDT0 (USD₮0)"} contract:{" "}
          <a href={link(config.usdtAddress)} target="_blank" rel="noreferrer">
            <code>{config.usdtAddress}</code>
          </a>
        </p>
        {!config.testnet && (
          <p className="muted">
            Only USDT0 at this address on Arbitrum One is accepted. USDT on Ethereum, BNB Chain, Tron or any other
            network will not work.
          </p>
        )}
      </section>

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
        <p>Fit your face inside the yellow box, in good even light, and keep still. Video never leaves your device.</p>
        <div className="video-wrap">
          <video
            ref={videoRef}
            muted
            playsInline
            onLoadedMetadata={(e) => setVideoSize([e.currentTarget.videoWidth, e.currentTarget.videoHeight])}
            onResize={(e) => setVideoSize([e.currentTarget.videoWidth, e.currentTarget.videoHeight])}
          />
          {vitals && (() => {
            const r = roiRect(videoSize[0], videoSize[1]);
            return <div className="roi-box" style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} />;
          })()}
        </div>
        {vitals && (
          <p>
            {Math.min(100, Math.round((vitals.good / RPPG_TARGET_SAMPLES) * 100))}% ·{" "}
            {vitals.issue === "no_face"
              ? "no face detected: move closer so your face fills the yellow box"
              : vitals.issue === "no_pulse"
                ? "searching for pulse… keep still, good light"
                : `pulse ${vitals.bpm ? `${vitals.bpm} bpm` : "reading…"}`}
          </p>
        )}
      </section>

      {debug && <VitalsDebug latest={debugLatest} log={debugLog} roi={debugRoi} trace={debugTrace} />}

      <footer>
        <p>
          Contracts:{" "}
          <a href={link(config.tokenAddress)} target="_blank" rel="noreferrer">MYZ token</a> ·{" "}
          <a href={link(config.protocolAddress)} target="_blank" rel="noreferrer">Protocol</a> ·{" "}
          <a href="https://github.com/myzcoin2027/myzcoin" target="_blank" rel="noreferrer">GitHub</a>
        </p>
        <p>
          Contact: <a href="mailto:myzcoin2027@gmail.com">myzcoin2027@gmail.com</a>
        </p>
        <p className="muted">Unaudited experimental software. Nothing here is financial advice.</p>
      </footer>
    </main>
  );
}
