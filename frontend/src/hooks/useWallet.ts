import { useCallback, useEffect, useMemo, useState } from "react";
import { BrowserProvider, getAddress, toQuantity, type Eip1193Provider } from "ethers";
import type { MyzcoinConfig } from "../config";

type InjectedProvider = Eip1193Provider & {
  on?: (event: string, cb: (...args: any[]) => void) => void;
  removeListener?: (event: string, cb: (...args: any[]) => void) => void;
};

declare global {
  interface Window {
    ethereum?: InjectedProvider;
  }
}

/** Injected EIP-1193 wallet (MetaMask, Rabby, …) with chain switching to the configured Arbitrum network. */
export function useWallet(config: MyzcoinConfig) {
  const injected = typeof window !== "undefined" ? window.ethereum : undefined;
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const provider = useMemo(() => (injected ? new BrowserProvider(injected, "any") : null), [injected, chainId]);

  useEffect(() => {
    if (!injected) return;
    const onAccounts = (accs: string[]) => setAccount(accs[0] ? getAddress(accs[0]) : null);
    const onChain = (id: string) => setChainId(Number(id));
    injected.request({ method: "eth_accounts" }).then(onAccounts).catch(() => undefined);
    injected.request({ method: "eth_chainId" }).then(onChain).catch(() => undefined);
    injected.on?.("accountsChanged", onAccounts);
    injected.on?.("chainChanged", onChain);
    return () => {
      injected.removeListener?.("accountsChanged", onAccounts);
      injected.removeListener?.("chainChanged", onChain);
    };
  }, [injected]);

  const connect = useCallback(async () => {
    setError(null);
    if (!injected) return setError("No wallet found. Install MetaMask or another EVM wallet.");
    try {
      const accs = (await injected.request({ method: "eth_requestAccounts" })) as string[];
      setAccount(accs[0] ? getAddress(accs[0]) : null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [injected]);

  const switchChain = useCallback(async () => {
    setError(null);
    if (!injected) return;
    const hexId = toQuantity(config.chainId);
    try {
      await injected.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
    } catch (err) {
      if ((err as { code?: number }).code !== 4902) return setError((err as Error).message);
      await injected.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: hexId,
            chainName: config.chainName,
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [config.rpcUrl],
            blockExplorerUrls: [config.explorerUrl],
          },
        ],
      });
    }
  }, [injected, config]);

  const onCorrectChain = chainId === config.chainId;
  return {
    hasWallet: Boolean(injected),
    provider: onCorrectChain ? provider : null,
    account,
    chainId,
    onCorrectChain,
    connect,
    switchChain,
    error,
  };
}
