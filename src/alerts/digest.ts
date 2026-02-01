import { Competitor, CompetitorSnapshot, Alert, TweetSnapshot } from '../core/types.js';
import { readJSON, writeJSON, listFiles } from '../core/storage.js';
import { TVLSnapshot, getRecentTVLSnapshots } from '../monitors/tvl.js';
import { TwitterSnapshot, getRecentSnapshots } from '../monitors/twitter.js';

// Importance weights for ranking
const IMPORTANCE_WEIGHTS = {
  tvl_spike: 3,
  funding: 4,
  partnership: 3,
  new_product: 5,
};

const SEVERITY_WEIGHTS = {
  urgent: 3,
  important: 2,
  info: 1,
};

export interface DigestItem {
  competitor: Competitor;
  category: 'tvl' | 'tweets' | 'product' | 'funding' | 'partnership';
  importance: number; // 1-10 ranking
  summary: string;
  details?: string;
  timestamp: string;
}

export interface CompetitorDigest {
  date: string;
  generated_at: string;
  items: DigestItem[];
  summary: {
    total_competitors: number;
    tvl_changes: number;
    notable_tweets: number;
    product_updates: number;
  };
}

interface TelegramConfig {
  botToken: string;
  chatId: string;
}

/**
 * Load all competitors from storage
 */
async function loadCompetitors(): Promise<Competitor[]> {
  const competitors = await readJSON<Competitor[]>('competitors.json');
  return competitors ?? [];
}

/**
 * Calculate importance score for a digest item
 */
function calculateImportance(item: {
  alertType?: Alert['type'];
  severity?: Alert['severity'];
  tvlChangePct?: number;
  tweetEngagement?: number;
}): number {
  let score = 0;

  // Alert type weight
  if (item.alertType) {
    score += IMPORTANCE_WEIGHTS[item.alertType] || 1;
  }

  // Severity weight
  if (item.severity) {
    score += SEVERITY_WEIGHTS[item.severity];
  }

  // TVL change magnitude
  if (item.tvlChangePct !== undefined) {
    const absChange = Math.abs(item.tvlChangePct);
    if (absChange > 50) score += 4;
    else if (absChange > 25) score += 3;
    else if (absChange > 10) score += 2;
    else score += 1;
  }

  // Tweet engagement
  if (item.tweetEngagement !== undefined) {
    if (item.tweetEngagement > 10000) score += 3;
    else if (item.tweetEngagement > 1000) score += 2;
    else if (item.tweetEngagement > 100) score += 1;
  }

  return Math.min(10, Math.max(1, score)); // Clamp to 1-10
}

/**
 * Extract TVL changes for digest
 */
async function extractTVLChanges(
  competitors: Competitor[]
): Promise<DigestItem[]> {
  const items: DigestItem[] = [];

  for (const competitor of competitors) {
    const snapshots = await getRecentTVLSnapshots(competitor.id, 1);
    if (snapshots.length === 0) continue;

    const latest = snapshots[0];
    if (latest.change_24h_pct === undefined) continue;

    const absChange = Math.abs(latest.change_24h_pct);
    if (absChange < 5) continue; // Skip insignificant changes

    const direction = latest.change_24h_pct > 0 ? '📈' : '📉';
    const importance = calculateImportance({
      alertType: 'tvl_spike',
      tvlChangePct: latest.change_24h_pct,
      severity: absChange > 25 ? 'urgent' : absChange > 10 ? 'important' : 'info',
    });

    items.push({
      competitor,
      category: 'tvl',
      importance,
      summary: `${direction} ${competitor.name}: TVL ${latest.change_24h_pct > 0 ? '+' : ''}${latest.change_24h_pct.toFixed(1)}%`,
      details: `Current: ${formatNumber(latest.tvl)} | 24h ago: ${formatNumber(latest.tvl_24h_ago ?? 0)}`,
      timestamp: latest.timestamp,
    });
  }

  return items;
}

/**
 * Extract notable tweets for digest
 */
async function extractNotableTweets(
  competitors: Competitor[]
): Promise<DigestItem[]> {
  const items: DigestItem[] = [];
  const keywords = {
    product: ['launch', 'launching', 'introducing', 'release', 'announcing', 'live'],
    funding: ['raised', 'funding', 'series', 'investment', 'investors'],
    partnership: ['partner', 'partnership', 'integration', 'collab'],
  };

  for (const competitor of competitors) {
    const snapshots = await getRecentSnapshots(competitor.id, 1);
    if (snapshots.length === 0) continue;

    const latest = snapshots[0];
    
    for (const tweet of latest.recent_tweets) {
      const textLower = tweet.text.toLowerCase();
      const engagement = tweet.likes + tweet.retweets * 2;

      // Categorize tweet
      let category: DigestItem['category'] = 'tweets';
      for (const [cat, kws] of Object.entries(keywords)) {
        if (kws.some((kw) => textLower.includes(kw))) {
          category = cat as DigestItem['category'];
          break;
        }
      }

      // Only include tweets with high engagement or keywords
      const hasKeywords = Object.values(keywords).flat().some((kw) => textLower.includes(kw));
      if (!hasKeywords && engagement < 100) continue;

      const alertType = category === 'funding' ? 'funding' 
        : category === 'partnership' ? 'partnership'
        : category === 'product' ? 'new_product' 
        : undefined;

      const importance = calculateImportance({
        alertType,
        tweetEngagement: engagement,
        severity: engagement > 5000 ? 'important' : 'info',
      });

      items.push({
        competitor,
        category,
        importance,
        summary: `🐦 ${competitor.name}: ${truncate(tweet.text, 100)}`,
        details: `❤️ ${tweet.likes} | 🔄 ${tweet.retweets}`,
        timestamp: tweet.timestamp,
      });
    }
  }

  return items;
}

/**
 * Extract alerts from recent snapshots
 */
async function extractAlerts(
  competitors: Competitor[]
): Promise<DigestItem[]> {
  const items: DigestItem[] = [];

  for (const competitor of competitors) {
    const date = new Date().toISOString().split('T')[0];
    const snapshot = await readJSON<CompetitorSnapshot>(`snapshots/${competitor.id}_${date}.json`);
    
    if (!snapshot || snapshot.alerts.length === 0) continue;

    for (const alert of snapshot.alerts) {
      const importance = calculateImportance({
        alertType: alert.type,
        severity: alert.severity,
      });

      const categoryMap: Record<Alert['type'], DigestItem['category']> = {
        tvl_spike: 'tvl',
        new_product: 'product',
        partnership: 'partnership',
        funding: 'funding',
      };

      items.push({
        competitor,
        category: categoryMap[alert.type],
        importance,
        summary: `${getSeverityEmoji(alert.severity)} ${competitor.name}: ${alert.message}`,
        timestamp: alert.timestamp,
      });
    }
  }

  return items;
}

/**
 * Generate the daily competitor digest
 */
export async function generateCompetitorDigest(): Promise<CompetitorDigest> {
  const competitors = await loadCompetitors();
  const now = new Date();
  const date = now.toISOString().split('T')[0];

  // Collect all items
  const [tvlItems, tweetItems, alertItems] = await Promise.all([
    extractTVLChanges(competitors),
    extractNotableTweets(competitors),
    extractAlerts(competitors),
  ]);

  // Combine and deduplicate
  const allItems = [...tvlItems, ...tweetItems, ...alertItems];
  
  // Remove duplicates by competitor+category (keep highest importance)
  const deduped = new Map<string, DigestItem>();
  for (const item of allItems) {
    const key = `${item.competitor.id}-${item.category}`;
    const existing = deduped.get(key);
    if (!existing || item.importance > existing.importance) {
      deduped.set(key, item);
    }
  }

  // Sort by importance (descending)
  const sortedItems = Array.from(deduped.values()).sort(
    (a, b) => b.importance - a.importance
  );

  const digest: CompetitorDigest = {
    date,
    generated_at: now.toISOString(),
    items: sortedItems,
    summary: {
      total_competitors: competitors.length,
      tvl_changes: sortedItems.filter((i) => i.category === 'tvl').length,
      notable_tweets: sortedItems.filter((i) => i.category === 'tweets').length,
      product_updates: sortedItems.filter((i) => 
        ['product', 'funding', 'partnership'].includes(i.category)
      ).length,
    },
  };

  // Save digest
  await writeJSON(`digests/${date}.json`, digest);

  return digest;
}

/**
 * Format digest as Telegram message
 */
export function formatDigestForTelegram(digest: CompetitorDigest): string {
  const { date, items, summary } = digest;
  
  let message = `📊 <b>Daily Competitor Digest</b>\n`;
  message += `📅 ${date}\n\n`;

  // Summary stats
  message += `<b>Overview:</b>\n`;
  message += `• ${summary.total_competitors} competitors tracked\n`;
  message += `• ${summary.tvl_changes} TVL movements\n`;
  message += `• ${summary.notable_tweets} notable tweets\n`;
  message += `• ${summary.product_updates} product/funding updates\n\n`;

  if (items.length === 0) {
    message += `<i>No significant activity detected.</i>`;
    return message;
  }

  // Top items by category
  const categories: Array<{ name: string; filter: DigestItem['category'][]; emoji: string }> = [
    { name: 'TVL Changes', filter: ['tvl'], emoji: '📈' },
    { name: 'Product & Funding', filter: ['product', 'funding', 'partnership'], emoji: '🚀' },
    { name: 'Notable Tweets', filter: ['tweets'], emoji: '🐦' },
  ];

  for (const cat of categories) {
    const catItems = items.filter((i) => cat.filter.includes(i.category));
    if (catItems.length === 0) continue;

    message += `${cat.emoji} <b>${cat.name}</b>\n`;
    
    // Show top 3 per category
    for (const item of catItems.slice(0, 3)) {
      const importanceStars = '★'.repeat(Math.ceil(item.importance / 2));
      message += `${importanceStars} ${item.summary}\n`;
      if (item.details) {
        message += `   <i>${item.details}</i>\n`;
      }
    }
    
    if (catItems.length > 3) {
      message += `   <i>+${catItems.length - 3} more...</i>\n`;
    }
    message += `\n`;
  }

  return message;
}

/**
 * Send daily digest via Telegram
 */
export async function sendDigestToTelegram(
  config: TelegramConfig,
  digest?: CompetitorDigest
): Promise<boolean> {
  // Generate digest if not provided
  const digestToSend = digest ?? await generateCompetitorDigest();
  const message = formatDigestForTelegram(digestToSend);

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

    console.log(`[Digest] Sent daily digest for ${digestToSend.date}`);
    return true;
  } catch (err) {
    console.error('Failed to send digest to Telegram:', err);
    return false;
  }
}

/**
 * Schedule digest for 8am SGT daily
 * Call this from your cron/scheduler
 */
export async function scheduleDailyDigest(config: TelegramConfig): Promise<void> {
  const now = new Date();
  
  // Convert to SGT (UTC+8)
  const sgtOffset = 8 * 60 * 60 * 1000;
  const sgtTime = new Date(now.getTime() + sgtOffset);
  
  // Calculate ms until next 8am SGT
  const target = new Date(sgtTime);
  target.setUTCHours(0, 0, 0, 0); // Reset to midnight SGT (which is 00:00 UTC for our offset date)
  
  // We want 8am SGT, which is 00:00 UTC
  // So we set to 0 hours UTC (8am SGT)
  const nextRun = new Date(now);
  nextRun.setUTCHours(0, 0, 0, 0); // 8am SGT
  
  if (nextRun <= now) {
    nextRun.setDate(nextRun.getDate() + 1);
  }
  
  const msUntilRun = nextRun.getTime() - now.getTime();
  
  console.log(`[Digest] Scheduled for ${nextRun.toISOString()} (8am SGT)`);
  console.log(`[Digest] Time until next run: ${Math.round(msUntilRun / 1000 / 60)} minutes`);

  // Schedule the digest
  setTimeout(async () => {
    await sendDigestToTelegram(config);
    // Reschedule for next day
    scheduleDailyDigest(config);
  }, msUntilRun);
}

/**
 * Get historical digests
 */
export async function getRecentDigests(days: number = 7): Promise<CompetitorDigest[]> {
  const digests: CompetitorDigest[] = [];
  const now = new Date();

  for (let i = 0; i < days; i++) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    const dateStr = date.toISOString().split('T')[0];
    const digest = await readJSON<CompetitorDigest>(`digests/${dateStr}.json`);
    if (digest) digests.push(digest);
  }

  return digests;
}

// Helper functions
function formatNumber(num: number): string {
  if (num >= 1_000_000_000) return `$${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `$${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `$${(num / 1_000).toFixed(2)}K`;
  return `$${num.toFixed(2)}`;
}

function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}

function getSeverityEmoji(severity: Alert['severity']): string {
  switch (severity) {
    case 'urgent': return '🚨';
    case 'important': return '⚠️';
    default: return 'ℹ️';
  }
}
