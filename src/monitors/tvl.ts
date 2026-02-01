import { Competitor, Alert } from '../core/types.js';
import { readJSON, writeJSON, appendJSON } from '../core/storage.js';

export interface TVLDataPoint {
  timestamp: string;
  tvl: number;
}

export interface TVLHistory {
  competitor_id: string;
  defillama_slug: string;
  data_points: TVLDataPoint[];
}

export interface TVLSnapshot {
  competitor_id: string;
  timestamp: string;
  tvl: number;
  tvl_24h_ago?: number;
  tvl_7d_ago?: number;
  change_24h_pct?: number;
  change_7d_pct?: number;
  alerts: Alert[];
}

const DEFILLAMA_API = 'https://api.llama.fi/tvl';
const ALERT_THRESHOLD_PCT = 10; // Alert if TVL changes >10% in 24h

/**
 * Fetch current TVL for a protocol from DeFiLlama
 */
export async function fetchTVL(slug: string): Promise<number | null> {
  try {
    const response = await fetch(`${DEFILLAMA_API}/${slug}`);
    if (!response.ok) {
      console.error(`DeFiLlama API error for ${slug}: ${response.status}`);
      return null;
    }
    const tvl = await response.json();
    return typeof tvl === 'number' ? tvl : null;
  } catch (err) {
    console.error(`Failed to fetch TVL for ${slug}:`, err);
    return null;
  }
}

/**
 * Calculate percentage change between two values
 */
function calculatePctChange(current: number, previous: number): number {
  if (previous === 0) return current > 0 ? 100 : 0;
  return ((current - previous) / previous) * 100;
}

/**
 * Get TVL from a specific time ago
 */
function getTVLFromHistory(history: TVLHistory, hoursAgo: number): number | undefined {
  const targetTime = Date.now() - (hoursAgo * 60 * 60 * 1000);
  
  // Find the closest data point to the target time
  let closest: TVLDataPoint | undefined;
  let closestDiff = Infinity;
  
  for (const point of history.data_points) {
    const pointTime = new Date(point.timestamp).getTime();
    const diff = Math.abs(pointTime - targetTime);
    
    // Only consider points within 2 hours of target
    if (diff < closestDiff && diff < 2 * 60 * 60 * 1000) {
      closest = point;
      closestDiff = diff;
    }
  }
  
  return closest?.tvl;
}

/**
 * Load TVL history for a competitor
 */
async function loadTVLHistory(competitorId: string): Promise<TVLHistory | null> {
  return readJSON<TVLHistory>(`tvl/${competitorId}_history.json`);
}

/**
 * Save TVL history for a competitor
 */
async function saveTVLHistory(history: TVLHistory): Promise<void> {
  await writeJSON(`tvl/${history.competitor_id}_history.json`, history);
}

/**
 * Prune old data points (keep last 30 days)
 */
function pruneHistory(history: TVLHistory): void {
  const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
  history.data_points = history.data_points.filter(
    p => new Date(p.timestamp).getTime() > thirtyDaysAgo
  );
}

/**
 * Generate alerts based on TVL changes
 */
function generateAlerts(snapshot: TVLSnapshot): Alert[] {
  const alerts: Alert[] = [];
  
  if (snapshot.change_24h_pct !== undefined) {
    const absChange = Math.abs(snapshot.change_24h_pct);
    
    if (absChange > ALERT_THRESHOLD_PCT) {
      const direction = snapshot.change_24h_pct > 0 ? 'increased' : 'decreased';
      const severity = absChange > 25 ? 'urgent' : 'important';
      
      alerts.push({
        type: 'tvl_spike',
        severity,
        message: `TVL ${direction} by ${snapshot.change_24h_pct.toFixed(2)}% in 24h (${formatTVL(snapshot.tvl_24h_ago!)} → ${formatTVL(snapshot.tvl)})`,
        timestamp: snapshot.timestamp
      });
    }
  }
  
  return alerts;
}

/**
 * Format TVL for human-readable display
 */
function formatTVL(tvl: number): string {
  if (tvl >= 1e9) return `$${(tvl / 1e9).toFixed(2)}B`;
  if (tvl >= 1e6) return `$${(tvl / 1e6).toFixed(2)}M`;
  if (tvl >= 1e3) return `$${(tvl / 1e3).toFixed(2)}K`;
  return `$${tvl.toFixed(2)}`;
}

/**
 * Main function to track TVL for a competitor
 */
export async function trackTVL(competitor: Competitor): Promise<TVLSnapshot | null> {
  if (!competitor.defillama_slug) {
    console.log(`No DeFiLlama slug for ${competitor.name}, skipping TVL tracking`);
    return null;
  }
  
  // Fetch current TVL
  const currentTVL = await fetchTVL(competitor.defillama_slug);
  if (currentTVL === null) {
    return null;
  }
  
  const now = new Date().toISOString();
  
  // Load or create history
  let history = await loadTVLHistory(competitor.id);
  if (!history) {
    history = {
      competitor_id: competitor.id,
      defillama_slug: competitor.defillama_slug,
      data_points: []
    };
  }
  
  // Get historical TVL values
  const tvl24hAgo = getTVLFromHistory(history, 24);
  const tvl7dAgo = getTVLFromHistory(history, 24 * 7);
  
  // Calculate changes
  const change24hPct = tvl24hAgo !== undefined 
    ? calculatePctChange(currentTVL, tvl24hAgo) 
    : undefined;
  const change7dPct = tvl7dAgo !== undefined 
    ? calculatePctChange(currentTVL, tvl7dAgo) 
    : undefined;
  
  // Create snapshot
  const snapshot: TVLSnapshot = {
    competitor_id: competitor.id,
    timestamp: now,
    tvl: currentTVL,
    tvl_24h_ago: tvl24hAgo,
    tvl_7d_ago: tvl7dAgo,
    change_24h_pct: change24hPct,
    change_7d_pct: change7dPct,
    alerts: []
  };
  
  // Generate alerts
  snapshot.alerts = generateAlerts(snapshot);
  
  // Add to history
  history.data_points.push({
    timestamp: now,
    tvl: currentTVL
  });
  
  // Prune old data and save
  pruneHistory(history);
  await saveTVLHistory(history);
  
  // Save snapshot
  const date = now.split('T')[0];
  await writeJSON(`tvl/snapshots/${competitor.id}_${date}.json`, snapshot);
  
  // Log alerts
  for (const alert of snapshot.alerts) {
    console.log(`[${alert.severity.toUpperCase()}] ${competitor.name}: ${alert.message}`);
  }
  
  return snapshot;
}

/**
 * Get recent TVL snapshots for a competitor
 */
export async function getRecentTVLSnapshots(
  competitorId: string, 
  days: number = 7
): Promise<TVLSnapshot[]> {
  const snapshots: TVLSnapshot[] = [];
  const now = new Date();
  
  for (let i = 0; i < days; i++) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    const dateStr = date.toISOString().split('T')[0];
    const path = `tvl/snapshots/${competitorId}_${dateStr}.json`;
    const snapshot = await readJSON<TVLSnapshot>(path);
    if (snapshot) snapshots.push(snapshot);
  }
  
  return snapshots;
}

/**
 * Get TVL history for charting/analysis
 */
export async function getTVLHistory(competitorId: string): Promise<TVLHistory | null> {
  return loadTVLHistory(competitorId);
}
