/**
 * Display frames for the landing page: the strings the HUD prints, with sample values.
 * Shared by landing.ts (hero, How it works, strips) and features.ts (the Features console).
 *
 * Frame text mirrors what src/hud/glint_hud.ts composes for the hdr / main /
 * ftr text containers and the 120 x 36 `spk` sparkline image container.
 */

export type Level = 1 | 2 | 3 | 4;
export type Line = string | { t: string; l: Level };

export interface FullFrame {
  kind: 'full';
  hdr: string;
  main: Line[];
  ftr: string;
  caption: string;
  duration: number;
}

export interface StripFrame {
  kind: 'strip';
  lines: Line[];
}

export type Frame = FullFrame | StripFrame;

export const UNDO_MS = 3000;

/** ETH mark price history from the default ETH signal (src/domain/default_signals.ts). */
export const ETH_SPARK = [1632, 1648, 1645, 1666, 1679, 1676, 1691, 1702.4];

/** The undo countdown as the HUD draws it: the seconds are in the header, the order stays in the body. */
export function undoFrame(remainingMs: number): FullFrame {
  const secs = Math.max(0, Math.ceil(remainingMs / 1000));
  return {
    kind: 'full',
    hdr: `SENDING IN ${secs}..`,
    main: [
      'HL TESTNET BUY $250 ETH ~$1706.7 2x ISO',
      { t: 'AUTO TP +3% (~$1753.5) / SL -1.5% (~$1676.9)', l: 3 },
      { t: 'TG: reply to @MacroDesk in the chat', l: 3 },
    ],
    ftr: '2x TAP UNDO (nothing sent yet)',
    caption: 'Three seconds to change your mind. A double tap cancels everything.',
    duration: UNDO_MS + 600,
  };
}

export const FLOW_STEPS = ['glance', 'drafts', 'gate', 'undo', 'receipt'] as const;
export type FlowStep = (typeof FLOW_STEPS)[number];

/** The five frames of one message, in order. The hero plays them; "How it works" steps through them. */
export const FLOW: Record<FlowStep, FullFrame> = {
  glance: {
    kind: 'full',
    hdr: '@MacroDesk | Daos Hub Macro Desk 1/4',
    // Three lines (glanceFrame): the evidence, the message, the price and your position.
    main: [
      'EVIDENCE FOR: caller 7/10, odds agree',
      { t: '"ETH breaking 1,700 on ETF inflow - adding 2x long"', l: 3 },
      { t: 'ETH $1702.4 +4.8% | You: LONG 0.18 +$12', l: 3 },
    ],
    ftr: 'TAP drafts  SWIPE next  HOLD voice',
    caption: 'Three lines: what the evidence says, the message, then the live price and your position.',
    duration: 4600,
  },
  drafts: {
    kind: 'full',
    hdr: 'DRAFTS | @MacroDesk',
    main: [
      '> 1. HL TESTNET: LONG $250 ETH @ $1702 TP/SL + Reply',
      { t: '  2. HL TESTNET: Close 50% ETH (+$6) + Reply', l: 2 },
      { t: '  3. TG REPLY: "Watching ETH @ $1702 key level"', l: 2 },
      { t: 'SIZE $250 = 1x | proven caller 70% (7/10)', l: 3 },
      { t: 'Reply: "Glint: going LONG $250 ETH-PERP on..."', l: 3 },
    ],
    ftr: 'SWIPE pick  TAP safety gate  2x TAP back',
    caption: "Three ready-made actions, the entry within the size limit you set for the sender's record. Swipe to pick one, or hold and say it.",
    duration: 3800,
  },
  gate: {
    kind: 'full',
    hdr: 'CONFIRM | SERVER CHECKED',
    main: [
      'HL TESTNET BUY $250 ETH ~$1706.7 2x ISO',
      { t: 'AUTO TP +3% (~$1753.5) / SL -1.5% (~$1676.9)', l: 3 },
      // The verdict names the caller, so the evidence line under it is the odds (gateFrame).
      { t: 'EVIDENCE FOR: caller 7/10, odds agree', l: 3 },
      'Odds 68c (+9c 1h): ETH > $4k Dec 2026',
      { t: 'SERVER: RISK PASS: 9/9 CHECKS', l: 3 },
    ],
    ftr: 'TAP send (3s undo)  2x TAP cancel',
    caption: 'Exactly what will be sent, with stop-loss, take-profit, the evidence for this trade, the odds and the result of every check.',
    duration: 4200,
  },
  undo: undoFrame(UNDO_MS),
  receipt: {
    kind: 'full',
    hdr: 'FILLED LONG ETH | oid 123456789',
    main: [
      'LONG 0.1468 ETH @ $1702.1 (mark $1702.4)',
      { t: 'Explorer: tx 0x7e57...c3d4', l: 3 },
      { t: 'TP $1753.5 / SL $1676.9 attached', l: 3 },
      'TG: reply sent to Daos Hub Macro Desk (msg 77)',
    ],
    ftr: 'TAP back to feed',
    caption: 'Order placed on testnet and a threaded reply posted, with the order id as proof.',
    duration: 4600,
  },
};

/** Strips: a crop of two or three lines of a frame, for the cells further down the page. */
export const STRIPS: Record<string, StripFrame> = {
  // What it is for
  'strip-thread': {
    kind: 'strip',
    // The two first rule-based replies for a LONG call (server/assistant/thread_assist.ts).
    lines: [
      { t: 'THREAD Alpha Desk, 14 msgs | RULES', l: 2 },
      '> Thanks, watching ETH for the long.',
      { t: '  What is your stop on this one?', l: 3 },
    ],
  },
  // Wallet glance: 8.2% from liquidation is 3 of 10 cells and inside the 10% danger zone ("!!").
  'strip-wallet': {
    kind: 'strip',
    lines: [
      { t: 'WALLET | HL testnet $1,234.56 | uPnL +$34', l: 2 },
      '!! ETH LONG 0.5 +$26 LIQ [###-------] 8.2%',
      { t: 'SOL SHORT 4 +$8 LIQ [##########] 28.4%', l: 3 },
    ],
  },
  'strip-caught-up': {
    kind: 'strip',
    lines: [
      { t: 'WHILE YOU WERE BUSY', l: 2 },
      '2 signals, 1 price alert',
      { t: 'SOL SHORT @SolanaFlow: SOL losing support', l: 3 },
    ],
  },

  // Features (the phone strips of the Features console; features.ts builds the whole frames from these)
  // The safety gate's evidence lines when the verdict above them does not name the caller (gateFrame):
  // on the glasses the odds sit on their own line under the record.
  'strip-track': {
    kind: 'strip',
    lines: [{ t: 'CONFIRM | SERVER CHECKED', l: 2 }, 'caller 7/10 green 30d', 'Odds 68c (+9c 1h): ETH > $4k Dec 2026'],
  },
  // Verdict: 3 of 8 green is under the 45% line and this side pays funding, so more evidence is
  // against the call than for it (buildCallVerdict in src/domain/call_verdict.ts).
  'strip-opinion': {
    kind: 'strip',
    lines: [{ t: '@FastCalls | Alpha Desk 1/4', l: 2 }, 'EVIDENCE AGAINST: caller 3/8, funding against you'],
  },
  // Size limit by record: $250 default at 1x, and at 0.25x rounded down to a multiple of $5.
  'strip-size': {
    kind: 'strip',
    lines: [{ t: 'SIZE $250 = 1x | proven caller 70% (7/10)', l: 2 }, 'SIZE $60 = 0.25x | weak caller 38% (3/8)'],
  },
  // The foot of the same wallet frame: the TON line, the Trust Wallet line (buildWalletTrust: the
  // USD total over what the chains returned, top holdings with their chain) and the footer legend
  // (src/domain/wallet_view.ts, walletFrame in src/hud/glint_hud.ts).
  'strip-meter': {
    kind: 'strip',
    lines: [
      'TON 12.50 ($41.25)',
      { t: 'Trust $412: 310 USDC arb, 0.04 ETH base', l: 3 },
      { t: 'TAP back  !! = near liquidation', l: 2 },
    ],
  },
  // Liquidation price 4.2% under the page's ETH mark of $1,702.4 (guardianFrame in src/hud/glint_hud.ts).
  'strip-guardian': {
    kind: 'strip',
    lines: [{ t: 'GUARDIAN CRITICAL | ETH NEAR LIQUIDATION', l: 2 }, 'ETH LONG 4.2% from liq $1,631 - TAP CLOSE'],
  },
  // A level above the page's ETH price of about $1,702, as a spoken alert would set it.
  'strip-alert': {
    kind: 'strip',
    lines: [
      { t: 'PRICE ALERT | ETH', l: 2 },
      'ETH crossed above $2,000 | now $2,003',
      { t: 'You asked: "Tell me when ETH hits 2000"', l: 3 },
    ],
  },
  // Ask Glint, in the form the rule-based fallback prints it (server/assistant/ask_glint.ts).
  'strip-ask': {
    kind: 'strip',
    lines: [
      { t: 'VOICE Q: "How is my ETH?"', l: 2 },
      'ETH $1,702 | 24h +4.80%',
      { t: 'ETH LONG 0.18 | uPnL +$12 | liq 48.0% away', l: 3 },
    ],
  },
  // Thread summary, rule-based form: counts of the messages it was given (rulesThreadSummary).
  'strip-summary': {
    kind: 'strip',
    lines: [{ t: 'THREAD Alpha Desk, 14 msgs | RULES', l: 2 }, '14 msgs, 5 senders | ETH x6 | 3 bull 1 bear'],
  },
  // Busy mode while it is on (busyFrame in src/hud/glint_hud.ts).
  'strip-busy': {
    kind: 'strip',
    lines: [
      { t: 'BUSY MODE | urgent alerts only', l: 2 },
      'Held: 2 signals, 1 price alert',
      { t: 'On until you turn it off.', l: 3 },
    ],
  },
};

export function lineText(line: Line): string {
  return typeof line === 'string' ? line : line.t;
}

export function lineLevel(line: Line, fallback: Level): Level {
  return typeof line === 'string' ? fallback : line.l;
}
