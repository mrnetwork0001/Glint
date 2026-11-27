import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  buildTrustOpenCoinLink,
  buildTrustSendLinks,
  detectEvmChain,
  detectTrustPayment,
  findEvmAddressInText,
  shortEvmAddress,
  TRUST_CHAIN_IDS,
  TRUST_CHAINS,
  trustAsset,
  trustPayHudLine,
  validateEvmAddress,
} from '../src/domain/trust_links.ts';
import { TRUST_CHAIN_LABEL, TRUST_CHAIN_SHORT } from '../src/domain/wallet_view.ts';

/** The recipient of Trust Wallet's own docs example, in EIP-55 form. */
const PAYEE = getAddress('0x650b5e446edabad7eba7fa7bb2f6119b2630bfbb');
const PAYEE_LOWER = PAYEE.toLowerCase();

/** Flips the case of the first letter in the hex part: a wrong EIP-55 checksum. */
function badChecksum(addr: string): string {
  const i = [...addr].findIndex((ch, idx) => idx > 1 && /[a-fA-F]/.test(ch));
  const ch = addr[i];
  return addr.slice(0, i) + (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()) + addr.slice(i + 1);
}

describe('Universal Asset IDs', () => {
  it('native coins use the Wallet Core coin id', () => {
    expect(trustAsset('ethereum', 'ETH')?.assetId).toBe('c60');
    expect(trustAsset('arbitrum', 'ETH')?.assetId).toBe('c10042221');
    expect(trustAsset('base', 'ETH')?.assetId).toBe('c8453');
    expect(trustAsset('bsc', 'BNB')?.assetId).toBe('c20000714');
  });

  it('tokens are c{coin}_t{contract} with the real decimals', () => {
    expect(trustAsset('ethereum', 'USDC')).toMatchObject({ assetId: 'c60_t0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6, native: false });
    expect(trustAsset('ethereum', 'USDT')).toMatchObject({ assetId: 'c60_t0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 });
    expect(trustAsset('arbitrum', 'USDC')).toMatchObject({ assetId: 'c10042221_t0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 });
    expect(trustAsset('arbitrum', 'USDT')).toMatchObject({ assetId: 'c10042221_t0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 });
    expect(trustAsset('base', 'USDC')).toMatchObject({ assetId: 'c8453_t0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 });
    expect(trustAsset('base', 'USDT')).toMatchObject({ assetId: 'c8453_t0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', decimals: 6 });
    expect(trustAsset('bsc', 'USDC')).toMatchObject({ assetId: 'c20000714_t0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 });
    expect(trustAsset('bsc', 'USDT')).toMatchObject({ assetId: 'c20000714_t0x55d398326f99059fF775485246999027B3197955', decimals: 18 });
  });

  it('every contract in the table is a valid EIP-55 address', () => {
    for (const c of TRUST_CHAIN_IDS) {
      for (const a of ['USDC', 'USDT'] as const) {
        const addr = TRUST_CHAINS[c].tokens[a].address;
        expect(getAddress(addr)).toBe(addr);
      }
    }
  });

  it('refuses pairs Glint does not support (BNB off BNB Chain, ETH on it)', () => {
    expect(trustAsset('ethereum', 'BNB')).toBeNull();
    expect(trustAsset('bsc', 'ETH')).toBeNull();
  });

  it('the HUD chain tags of the wallet view match the chain table', () => {
    for (const c of TRUST_CHAIN_IDS) {
      expect(TRUST_CHAIN_SHORT[c]).toBe(TRUST_CHAINS[c].short);
      expect(TRUST_CHAIN_LABEL[c]).toBe(TRUST_CHAINS[c].label);
    }
  });
});

describe('EIP-55 validation', () => {
  it('accepts a checksummed and an all-lower-case address (flagging the second)', () => {
    expect(validateEvmAddress(PAYEE)).toEqual({ valid: true, address: PAYEE, checksummed: true });
    expect(validateEvmAddress(PAYEE_LOWER)).toEqual({ valid: true, address: PAYEE, checksummed: false });
  });

  it('rejects a bad checksum, a wrong length, junk and the zero address', () => {
    const bad = validateEvmAddress(badChecksum(PAYEE));
    expect(bad).toMatchObject({ valid: false });
    expect(bad.valid ? '' : bad.reason).toMatch(/checksum/);
    expect(validateEvmAddress(PAYEE.slice(0, 41)).valid).toBe(false);
    expect(validateEvmAddress('vitalik.eth').valid).toBe(false);
    expect(validateEvmAddress('').valid).toBe(false);
    expect(validateEvmAddress(null).valid).toBe(false);
    expect(validateEvmAddress('0x0000000000000000000000000000000000000000')).toMatchObject({ valid: false });
  });

  it('shortens to 0x12ab...9f3c', () => {
    expect(shortEvmAddress(PAYEE)).toBe(`${PAYEE.slice(0, 6)}...${PAYEE.slice(-4)}`);
  });
});

describe('findEvmAddressInText', () => {
  it('finds the first valid address', () => {
    expect(findEvmAddressInText(`pay me at ${PAYEE} thanks`)).toEqual({ address: PAYEE, checksummed: true, error: null });
  });

  it('reports a bad checksum instead of guessing', () => {
    const r = findEvmAddressInText(`send to ${badChecksum(PAYEE)}`);
    expect(r.address).toBeNull();
    expect(r.error).toMatch(/checksum/);
  });

  it('skips a token contract (and says so) but takes a wallet after it', () => {
    const usdc = TRUST_CHAINS.ethereum.tokens.USDC.address;
    expect(findEvmAddressInText(`send 10 usdc (${usdc}) to ${PAYEE}`).address).toBe(PAYEE);
    const only = findEvmAddressInText(`send 10 usdc to ${usdc}`);
    expect(only.address).toBeNull();
    expect(only.error).toMatch(/token contract/);
  });

  it('ignores a longer hex string (a tx hash is not an address)', () => {
    expect(findEvmAddressInText(`tx 0x${'ab'.repeat(32)}`).address).toBeNull();
  });
});

describe('buildTrustSendLinks', () => {
  it('builds the documented token link (https and trust://) with display units', () => {
    const r = buildTrustSendLinks({ chain: 'arbitrum', asset: 'USDC', address: PAYEE_LOWER, amount: 50 });
    if (!r.ok) throw new Error(r.error);
    const q = `send?asset=c10042221_t0xaf88d065e77c8cC2239327C5EDb3A432268e5831&address=${PAYEE}&amount=50`;
    expect(r.trustLink).toBe(`https://link.trustwallet.com/${q}`);
    expect(r.trustUri).toBe(`trust://${q}`);
    expect(r.amountUnits).toBe('50000000');
    expect(r.address).toBe(PAYEE);
    expect(r.warnings).toEqual([expect.stringMatching(/lower-case/)]);
    const u = new URL(r.trustLink);
    expect(u.hostname).toBe('link.trustwallet.com');
    expect(u.pathname).toBe('/send');
    expect([...u.searchParams.keys()]).toEqual(['asset', 'address', 'amount']);
    expect(u.searchParams.get('asset')).toBe('c10042221_t0xaf88d065e77c8cC2239327C5EDb3A432268e5831');
  });

  it('builds a native coin link like the docs example (asset=c60)', () => {
    const r = buildTrustSendLinks({ chain: 'ethereum', asset: 'ETH', address: PAYEE, amount: '0.05' });
    if (!r.ok) throw new Error(r.error);
    expect(r.trustLink).toBe(`https://link.trustwallet.com/send?asset=c60&address=${PAYEE}&amount=0.05`);
    expect(r.amountUnits).toBe('50000000000000000');
    expect(r.warnings).toEqual([]);
  });

  it('formats amounts canonically and with the token decimals', () => {
    const ok = (amount: string | number, asset: 'USDC' | 'BNB' = 'USDC', chain: 'base' | 'bsc' = 'base') => {
      const r = buildTrustSendLinks({ chain, asset, address: PAYEE, amount });
      return r.ok ? [r.amount, r.amountUnits] : r.error;
    };
    expect(ok('180.50')).toEqual(['180.5', '180500000']);
    expect(ok('0.000001')).toEqual(['0.000001', '1']);
    expect(ok('1.5', 'BNB', 'bsc')).toEqual(['1.5', '1500000000000000000']);
    // USDC has 6 decimals on Base: a 7th digit cannot be paid and is refused, not rounded.
    expect(ok('0.0000001')).toEqual(expect.any(String));
    expect(ok('0')).toEqual(expect.any(String));
    expect(ok('-5')).toEqual(expect.any(String));
  });

  it('refuses a bad checksum, a token contract as recipient and an unsupported pair', () => {
    expect(buildTrustSendLinks({ chain: 'base', asset: 'USDC', address: badChecksum(PAYEE), amount: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/checksum/) });
    expect(buildTrustSendLinks({ chain: 'base', asset: 'USDC', address: TRUST_CHAINS.base.tokens.USDC.address, amount: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/token contract/) });
    expect(buildTrustSendLinks({ chain: 'base', asset: 'BNB', address: PAYEE, amount: 1 })).toMatchObject({ ok: false });
    expect(buildTrustSendLinks({ chain: 'solana' as never, asset: 'USDC', address: PAYEE, amount: 1 })).toMatchObject({ ok: false });
  });

  it('builds the documented open_coin link', () => {
    expect(buildTrustOpenCoinLink('ethereum', 'ETH')).toBe('https://link.trustwallet.com/open_coin?asset=c60');
    expect(buildTrustOpenCoinLink('ethereum', 'BNB')).toBeNull();
  });
});

describe('trustPayHudLine', () => {
  it('reads like the brief and stays within 50 ASCII characters for any amount', () => {
    expect(trustPayHudLine('50', 'USDC', 'arbitrum', PAYEE)).toBe(`PAY 50 USDC (Arbitrum) to ${shortEvmAddress(PAYEE)} via Trust`);
    for (const amount of ['0.000001', '50', '1234567.891234', '123456789012345678.123456789012345678']) {
      for (const c of TRUST_CHAIN_IDS) {
        const line = trustPayHudLine(amount, 'USDT', c, PAYEE);
        expect(line).toMatch(/^[\x20-\x7E]{1,50}$/);
        if (amount.length < 30) expect(line).toContain(amount);
      }
    }
  });
});

describe('detectEvmChain', () => {
  it('names chains as people write them', () => {
    expect(detectEvmChain('send it on Arbitrum One')).toBe('arbitrum');
    expect(detectEvmChain('via arb please')).toBe('arbitrum');
    expect(detectEvmChain('on Base')).toBe('base');
    expect(detectEvmChain('base network')).toBe('base');
    expect(detectEvmChain('BSC')).toBe('bsc');
    expect(detectEvmChain('BEP20 usdt')).toBe('bsc');
    expect(detectEvmChain('bnb smart chain')).toBe('bsc');
    expect(detectEvmChain('ERC20 please')).toBe('ethereum');
    expect(detectEvmChain('on ethereum')).toBe('ethereum');
  });

  it('does not read ordinary words as chains', () => {
    expect(detectEvmChain('base case is a retest')).toBeNull();
    expect(detectEvmChain('ETH looks strong')).toBeNull();
    expect(detectEvmChain('bnb pumping')).toBeNull();
  });

  it('the chain named first wins', () => {
    expect(detectEvmChain('bridge from arbitrum to base network')).toBe('arbitrum');
  });
});

describe('detectTrustPayment', () => {
  it('reads an EVM payment with an address and a chain', () => {
    expect(detectTrustPayment(`send 50 USDC on Arbitrum to ${PAYEE}`)).toEqual({
      amount: 50,
      amountText: '50',
      asset: 'USDC',
      chain: 'arbitrum',
      chainAssumed: false,
      address: PAYEE,
      addressError: null,
      matched: 'send 50 USDC',
    });
  });

  it('a named chain alone is enough; the recipient then comes from the config', () => {
    expect(detectTrustPayment('settle 180 USDT on Arbitrum')).toMatchObject({ asset: 'USDT', amount: 180, chain: 'arbitrum', address: null });
    expect(detectTrustPayment('180 USDC invoice on arbitrum one')).toMatchObject({ asset: 'USDC', chain: 'arbitrum' });
    expect(detectTrustPayment('pay 1,250.5 usdc on base')).toMatchObject({ amount: 1250.5, amountText: '1250.5', chain: 'base' });
  });

  it('an address alone is enough; the chain is then assumed and flagged', () => {
    expect(detectTrustPayment(`pay 0.05 ETH to ${PAYEE}`)).toMatchObject({ asset: 'ETH', chain: 'ethereum', chainAssumed: true });
    // BNB only exists on BNB Chain here, so that is not an assumption.
    expect(detectTrustPayment(`send 0.2 BNB to ${PAYEE}`)).toMatchObject({ asset: 'BNB', chain: 'bsc', chainAssumed: false });
  });

  it('keeps the address problem when the only address is bad', () => {
    const r = detectTrustPayment(`send 50 usdc to ${badChecksum(PAYEE)}`);
    expect(r).toMatchObject({ address: null, addressError: expect.stringMatching(/checksum/) });
  });

  it('non-matches: a TON request, chatter and trades stay what they were', () => {
    expect(detectTrustPayment('settle 180 USDT')).toBeNull();
    expect(detectTrustPayment('send me 50 TON')).toBeNull();
    expect(detectTrustPayment('ETH on base looks strong')).toBeNull();
    expect(detectTrustPayment('long eth 50 on arbitrum')).toBeNull();
    expect(detectTrustPayment('USDC supply on arbitrum hit 5B')).toBeNull();
    expect(detectTrustPayment('pay 50 usdc base')).toBeNull();
    expect(detectTrustPayment('')).toBeNull();
    expect(detectTrustPayment('send 0 USDC on base')).toBeNull();
  });
});
