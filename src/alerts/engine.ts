import { Alert, Competitor, CompetitorSnapshot } from '../core/types.js';
import { readJSON, writeJSON } from '../core/storage.js';

// Debounce: max 1 alert per competitor per 4 hours
const DEBOUNCE_MS = 4 * 60 * 60 * 1000;

interface DebounceState {
  [competitorId: string]: number; // timestamp of last alert
}

interface AlertContext {
  competitor: Competitor;
  snapshot: CompetitorSnapshot;
  alert: Alert;
}

interface TelegramConfig {
  botToken: string;
  chatId: string;
}

const SEVERITY_EMOJI: Record<Alert['severity'], string> = {
  info: 'ℹ️',
  important: '⚠️',
  urgent: '🚨',
};

const TYPE_EMOJI: Record<Alert['type'], string> = {
  tvl_spike: '📈',
  new_product: '🆕',
  partnership: '🤝',
  funding: '💰',
};

const TYPE_LABELS: Record<Alert['type'], string> = {
  tvl_spike: 'TVL Spike',
  new_product: 'New Product',
  partnership: 'Partnership',
  funding: 'Funding',
};

/**
 * Load debounce state from storage
 */
async function loadDebounceState(): Promise<DebounceState> {
  const state = await readJSON<DebounceState>('alerts/debounce.json');
  return state ?? {};
}

/**
 * Save debounce state to storage
 */
async function saveDebounceState(state: DebounceState): Promise<void> {
  await writeJSON('alerts/debounce.json', state);
}

/**
 * Check if an alert should be debounced for a competitor
 */
function shouldDebounce(state: DebounceState, competitorId: string): boolean {
  const lastAlert = state[competitorId];
  if (!lastAlert) return false;
  return Date.now() - lastAlert < DEBOUNCE_MS;
}

/**
 * Format an alert message for Telegram
 */
function formatAlertMessage(ctx: AlertContext): string {
  const { competitor, snapshot, alert } = ctx;
  const severityEmoji = SEVERITY_EMOJI[alert.severity];
  const typeEmoji = TYPE_EMOJI[alert.type];
  const typeLabel = TYPE_LABELS[alert.type];

  let message = `${severityEmoji} <b>${typeLabel}</b> ${typeEmoji}\n\n`;
  message += `<b>Competitor:</b> ${competitor.name}\n`;
  message += `<b>Severity:</b> ${alert.severity.toUpperCase()}\n`;
  message += `<b>Time:</b> ${new Date(alert.timestamp).toLocaleString()}\n\n`;
  message += `<b>Details:</b>\n${alert.message}\n`;

  // Add context based on alert type
  if (alert.type === 'tvl_spike' && snapshot.tvl !== undefined) {
    message += `\n📊 <b>Current TVL:</b> $${formatNumber(snapshot.tvl)}`;
    if (snapshot.tvl_change_24h !== undefined) {
      const changeSymbol = snapshot.tvl_change_24h >= 0 ? '📈' : '📉';
      message += `\n${changeSymbol} <b>24h Change:</b> ${snapshot.tvl_change_24h.toFixed(2)}%`;
    }
  }

  // Add social handles if available
  const handles: string[] = [];
  if (competitor.handles.x) handles.push(`X: @${competitor.handles.x}`);
  if (competitor.handles.discord) handles.push(`Discord: ${competitor.handles.discord}`);
  if (handles.length > 0) {
    message += `\n\n🔗 ${handles.join(' | ')}`;
  }

  return message;
}

/**
 * Format large numbers with K, M, B suffixes
 */
function formatNumber(num: number): string {
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(2)}K`;
  return num.toFixed(2);
}

/**
 * Send a message to Telegram
 */
async function sendTelegram(config: TelegramConfig, message: string): Promise<boolean> {
  const url = `https://api.telegram.org/bot${config.botToken}/sendMessage`;
  
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.chatId,
        text: message,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      console.error(`Telegram API error: ${response.status} - ${error}`);
      return false;
    }

    return true;
  } catch (err) {
    console.error('Failed to send Telegram message:', err);
    return false;
  }
}

/**
 * Process alerts for a competitor snapshot
 * Handles debouncing and sends notifications via Telegram
 */
export async function processAlerts(
  competitor: Competitor,
  snapshot: CompetitorSnapshot,
  telegramConfig: TelegramConfig
): Promise<{ sent: Alert[]; debounced: Alert[] }> {
  const debounceState = await loadDebounceState();
  const sent: Alert[] = [];
  const debounced: Alert[] = [];

  // Check if competitor is debounced
  if (shouldDebounce(debounceState, competitor.id)) {
    console.log(`[Alert] Debounced all alerts for ${competitor.name} (4h cooldown)`);
    return { sent: [], debounced: snapshot.alerts };
  }

  // Sort alerts by severity (urgent first)
  const severityOrder: Record<Alert['severity'], number> = {
    urgent: 0,
    important: 1,
    info: 2,
  };
  const sortedAlerts = [...snapshot.alerts].sort(
    (a, b) => severityOrder[a.severity] - severityOrder[b.severity]
  );

  // Process each alert
  for (const alert of sortedAlerts) {
    const ctx: AlertContext = { competitor, snapshot, alert };
    const message = formatAlertMessage(ctx);

    const success = await sendTelegram(telegramConfig, message);
    
    if (success) {
      sent.push(alert);
      // Update debounce state after first successful send
      if (sent.length === 1) {
        debounceState[competitor.id] = Date.now();
        await saveDebounceState(debounceState);
      }
      console.log(`[Alert] Sent ${alert.type}/${alert.severity} for ${competitor.name}`);
    } else {
      console.error(`[Alert] Failed to send ${alert.type} for ${competitor.name}`);
    }

    // Only send the highest severity alert per processing cycle
    // Additional alerts are logged but not sent to avoid spam
    if (sent.length >= 1 && sortedAlerts.length > 1) {
      debounced.push(...sortedAlerts.slice(sortedAlerts.indexOf(alert) + 1));
      break;
    }
  }

  return { sent, debounced };
}

/**
 * Clear debounce state for a specific competitor or all competitors
 */
export async function clearDebounce(competitorId?: string): Promise<void> {
  if (competitorId) {
    const state = await loadDebounceState();
    delete state[competitorId];
    await saveDebounceState(state);
  } else {
    await writeJSON('alerts/debounce.json', {});
  }
}

/**
 * Create an alert object with proper typing
 */
export function createAlert(
  type: Alert['type'],
  severity: Alert['severity'],
  message: string
): Alert {
  return {
    type,
    severity,
    message,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Get the debounce status for all competitors
 */
export async function getDebounceStatus(): Promise<Record<string, { lastAlert: Date; remainingMs: number }>> {
  const state = await loadDebounceState();
  const now = Date.now();
  const status: Record<string, { lastAlert: Date; remainingMs: number }> = {};

  for (const [id, timestamp] of Object.entries(state)) {
    const remaining = Math.max(0, DEBOUNCE_MS - (now - timestamp));
    status[id] = {
      lastAlert: new Date(timestamp),
      remainingMs: remaining,
    };
  }

  return status;
}
