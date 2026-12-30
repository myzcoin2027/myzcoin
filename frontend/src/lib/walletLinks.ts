/** Deep links that reopen this page inside a mobile wallet's in-app browser (mobile Chrome/Safari have no window.ethereum). */
export interface WalletLink {
  name: string;
  href: string;
}

export function walletDeepLinks(pageUrl: string): WalletLink[] {
  const url = new URL(pageUrl);
  const enc = encodeURIComponent(url.href);
  return [
    { name: "MetaMask", href: `https://metamask.app.link/dapp/${url.host}${url.pathname}${url.search}` },
    { name: "Coinbase Wallet", href: `https://go.cb-w.com/dapp?cb_url=${enc}` },
    { name: "Trust Wallet", href: `https://link.trustwallet.com/open_url?coin_id=60&url=${enc}` },
  ];
}

export const isMobileBrowser = (ua: string) => /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
