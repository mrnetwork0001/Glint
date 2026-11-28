/**
 * Backfill sender track records from a Telegram Desktop chat export.
 *
 * Telegram Desktop -> chat -> "Export chat history" -> format JSON produces
 * `result.json` with `messages[]`, each having `from`, `date` /
 * `date_unixtime`, and `text` (a string or an array of strings / entities).
 *
 * Every message that names a coin AND exactly one direction becomes a call; the
 * calls are stored in data/track_record.json and graded with real Hyperliquid
 * mainnet candles (read-only public API, no keys).
 *
 * Usage:
 *   npx tsx scripts/import_telegram_export.ts <path/to/result.json> [options]
 *
 * Options:
 *   --alias "Display Name=@handle"  Map an export display name to the handle the
 *                                   live bot sees (repeatable). Telegram exports
 *                                   contain display names, not @usernames.
 *   --chat-id <id>                  Override the chat id (default: export `id`).
 *   --since-days <n>                Only import messages from the last n days.
 *   --include-forwarded             Also count forwarded messages (default: skip).
 *   --store <path>                  Track record file (default data/track_record.json).
 *   --no-resolve                    Store calls without fetching candles.
 *   --dry-run                       Parse and print, write nothing.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCallFromText, type CallDirection } from '../src/domain/track_record.ts';
import { createTrackRecordStore, type RecordCallInput } from '../server/track_record_store.ts';

/** Text entity inside a Telegram export message (`{type:"bold", text:"..."}`). */
interface ExportTextEntity {
  type?: string;
  text?: string;
}

export interface TelegramExportMessage {
  id: number;
  type?: string;
  date?: string;
  date_unixtime?: string;
  from?: string | null;
  from_id?: string;
  forwarded_from?: string | null;
  text?: string | Array<string | ExportTextEntity>;
}

export interface TelegramExport {
  id?: number | string;
  name?: string;
  messages?: TelegramExportMessage[];
}

export interface ExtractOptions {
  /** Export display name -> handle. Matched case-insensitively. */
  aliases?: Record<string, string>;
  chatId?: string;
  /** Ignore messages older than this epoch ms. */
  sinceMs?: number;
  includeForwarded?: boolean;
}

export interface ExtractedCall extends RecordCallInput {
  direction: CallDirection;
  text: string;
}

/** Flatten an export `text` field (string or entity array) into plain text. */
export function flattenExportText(text: TelegramExportMessage['text']): string {
  if (typeof text === 'string') return text;
  if (!Array.isArray(text)) return '';
  return text.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('');
}

/**
 * Message time in epoch ms. Prefers `date_unixtime` (UTC seconds); `date` is a
 * local time without a zone and is only a fallback (interpreted as UTC).
 */
export function exportMessageTimestamp(msg: TelegramExportMessage): number | null {
  if (msg.date_unixtime !== undefined) {
    const secs = Number(msg.date_unixtime);
    if (Number.isFinite(secs) && secs > 0) return secs * 1000;
  }
  if (msg.date) {
    const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(msg.date) ? msg.date : `${msg.date}Z`;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/** Resolve the sender handle for a message, applying aliases. */
export function resolveSender(from: string, aliases: Record<string, string> = {}): string {
  const lower = from.trim().toLowerCase();
  for (const [name, handle] of Object.entries(aliases)) {
    if (name.trim().toLowerCase() === lower) return handle;
  }
  return from.trim();
}

/** Pure: turn an export into call records (no I/O). */
export function extractCallsFromExport(data: TelegramExport, options: ExtractOptions = {}): ExtractedCall[] {
  const chatId = options.chatId ?? String(data.id ?? data.name ?? 'telegram-export');
  const out: ExtractedCall[] = [];
  for (const msg of data.messages ?? []) {
    if (msg.type !== undefined && msg.type !== 'message') continue;
    if (!msg.from || !Number.isInteger(msg.id)) continue;
    if (msg.forwarded_from && !options.includeForwarded) continue;
    const timestamp = exportMessageTimestamp(msg);
    if (timestamp === null) continue;
    if (options.sinceMs !== undefined && timestamp < options.sinceMs) continue;
    const text = flattenExportText(msg.text);
    const parsed = parseCallFromText(text);
    if (!parsed) continue;
    const userId = /^user(\d+)$/.exec(msg.from_id ?? '')?.[1];
    out.push({
      sender: resolveSender(msg.from, options.aliases),
      ...(userId ? { senderId: `id:${userId}` } : {}),
      chatId,
      coin: parsed.coin,
      direction: parsed.direction,
      timestamp,
      messageId: msg.id,
      source: 'TELEGRAM_EXPORT',
      text,
    });
  }
  return out;
}

interface CliArgs {
  file: string;
  aliases: Record<string, string>;
  chatId?: string;
  sinceDays?: number;
  includeForwarded: boolean;
  store?: string;
  resolve: boolean;
  dryRun: boolean;
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { file: '', aliases: {}, includeForwarded: false, resolve: true, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === '--alias') {
      const pair = next();
      const eq = pair.lastIndexOf('=');
      if (eq <= 0) throw new Error(`--alias expects "Name=@handle", got "${pair}"`);
      args.aliases[pair.slice(0, eq)] = pair.slice(eq + 1);
    } else if (arg === '--chat-id') args.chatId = next();
    else if (arg === '--since-days') args.sinceDays = Number(next());
    else if (arg === '--include-forwarded') args.includeForwarded = true;
    else if (arg === '--store') args.store = next();
    else if (arg === '--no-resolve') args.resolve = false;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else if (!args.file) args.file = arg;
    else throw new Error(`Unexpected argument ${arg}`);
  }
  if (!args.file) throw new Error('Usage: npx tsx scripts/import_telegram_export.ts <path/to/result.json> [options]');
  return args;
}

async function main(argv: readonly string[]): Promise<void> {
  const args = parseCliArgs(argv);
  const data = JSON.parse(await fs.readFile(path.resolve(args.file), 'utf8')) as TelegramExport;
  const sinceMs = args.sinceDays !== undefined ? Date.now() - args.sinceDays * 86_400_000 : undefined;
  const calls = extractCallsFromExport(data, {
    aliases: args.aliases,
    chatId: args.chatId,
    sinceMs,
    includeForwarded: args.includeForwarded,
  });
  console.log(`Parsed ${data.messages?.length ?? 0} messages -> ${calls.length} directional calls.`);

  if (args.dryRun) {
    for (const c of calls) {
      console.log(`${new Date(c.timestamp).toISOString()} ${c.sender} ${c.direction} ${c.coin}: ${c.text.slice(0, 60)}`);
    }
    return;
  }

  const store = createTrackRecordStore(args.store ? { filePath: path.resolve(args.store) } : {});
  const added = await store.recordCalls(calls);
  console.log(`Stored ${added} new calls in ${store.filePath} (${calls.length - added} already present).`);

  if (args.resolve) {
    const report = await store.resolvePending();
    console.log(
      `Graded with Hyperliquid mainnet candles: ${report.resolved} resolved, ` +
        `${report.unresolvable} unresolvable, ${report.stillOpen} still open.`,
    );
    for (const err of report.errors) console.warn(`  pricing error: ${err}`);
  }

  for (const s of await store.getAllSummaries()) {
    const extra = s.total ? ` (win ${s.winRatePct}%, avg ${s.avgMovePct}%, ${s.pending} pending)` : ` (${s.pending} pending)`;
    console.log(`  ${s.hudLabel}${extra}`);
  }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
