export interface Competitor {
    id: string;
    name: string;
    handles: {
        x?: string;
        discord?: string;
    };
    addresses?: string[];
    defillama_slug?: string;
    last_checked?: string;
}
export interface CompetitorSnapshot {
    competitor_id: string;
    date: string;
    tvl?: number;
    tvl_change_24h?: number;
    recent_tweets: TweetSnapshot[];
    alerts: Alert[];
}
export interface TweetSnapshot {
    id: string;
    text: string;
    likes: number;
    retweets: number;
    timestamp: string;
}
export interface Alert {
    type: 'tvl_spike' | 'new_product' | 'partnership' | 'funding';
    severity: 'info' | 'important' | 'urgent';
    message: string;
    timestamp: string;
}
//# sourceMappingURL=types.d.ts.map