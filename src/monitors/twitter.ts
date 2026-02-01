import { Competitor, TweetSnapshot } from '../core/types.js';
import { readJSON, writeJSON } from '../core/storage.js';

export interface TwitterSnapshot {
  competitor_id: string;
  date: string;
  recent_tweets: TweetSnapshot[];
  alerts: string[];
}

export async function monitorTwitter(competitor: Competitor): Promise<TweetSnapshot[]> {
  if (!competitor.handles.x) return [];
  
  // Note: In production, this would use the bird skill
  // For now, create the interface
  const tweets: TweetSnapshot[] = [];
  
  // Save snapshot
  const date = new Date().toISOString().split('T')[0];
  const snapshotPath = `snapshots/${competitor.id}_${date}.json`;
  
  const snapshot: TwitterSnapshot = {
    competitor_id: competitor.id,
    date,
    recent_tweets: tweets,
    alerts: detectAnnouncements(tweets)
  };
  
  await writeJSON(snapshotPath, snapshot);
  
  return tweets;
}

export function detectAnnouncements(tweets: TweetSnapshot[]): string[] {
  const keywords = ['launching', 'announcing', 'introducing', 'partnership', 'raised', 'funding'];
  return tweets
    .filter(t => keywords.some(k => t.text.toLowerCase().includes(k)))
    .map(t => t.text);
}

export async function getRecentSnapshots(competitorId: string, days: number = 7): Promise<TwitterSnapshot[]> {
  const snapshots: TwitterSnapshot[] = [];
  const now = new Date();
  
  for (let i = 0; i < days; i++) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    const dateStr = date.toISOString().split('T')[0];
    const path = `snapshots/${competitorId}_${dateStr}.json`;
    const snapshot = await readJSON<TwitterSnapshot>(path);
    if (snapshot) snapshots.push(snapshot);
  }
  
  return snapshots;
}
