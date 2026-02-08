// injected.js — Runs in the OnlyFans page context (NOT the content script sandbox).
// Monkey-patches fetch and XMLHttpRequest to intercept API responses.

(function () {
  'use strict';

  const MSG_TYPE = '__MYFANS_INTERCEPTED__';

  // ── Rate Limiting Configuration ─────────────────────────────────────
  const RATE_LIMIT_CONFIG = {
    enabled: true,
    minDelay: 200,  // milliseconds
    maxDelay: 800,  // milliseconds
  };
  let lastRequestTime = 0;

  // ── Endpoint patterns to intercept ──────────────────────────────────
  const PATTERNS = [
    // OnlyFans
    { pattern: '/api2/v2/earnings', category: 'earnings' },
    { pattern: '/api2/v2/payouts', category: 'payouts' },
    { pattern: '/api2/v2/payout-requests', category: 'payouts' },
    { pattern: '/api2/v2/subscriptions', category: 'subscribers' },
    { pattern: '/api2/v2/subscribers', category: 'subscribers' },
    { pattern: '/api2/v2/lists', category: 'subscribers' },
    { pattern: '/api2/v2/statistics', category: 'analytics' },
    { pattern: '/api2/v2/chart', category: 'analytics' },
    { pattern: '/api2/v2/posts', category: 'content' },
    { pattern: '/api2/v2/media', category: 'content' },
    { pattern: '/api2/v2/stories', category: 'content' },
    { pattern: '/api2/v2/vaults', category: 'content' },
    { pattern: '/api2/v2/chats', category: 'messages' },
    { pattern: '/api2/v2/messages', category: 'messages' },
    { pattern: '/api2/v2/users/me', category: 'profile' },
    { pattern: '/api2/v2/users/', category: 'profile' },
    { pattern: '/api2/v2/transactions', category: 'transactions' },
    // Reddit
    { pattern: '/svc/shreddit/', category: 'reddit-feed' },
    { pattern: '/api/v1/me', category: 'reddit-profile' },
    { pattern: '/api/v1/', category: 'reddit-api' },
    { pattern: '/r/', category: 'reddit-subreddit' },
    { pattern: '/comments/', category: 'reddit-comments' },
    { pattern: '/search', category: 'reddit-search' },
  ];

  // For Reddit, also match cross-origin gateway calls
  const CROSS_ORIGIN_PATTERNS = [
    { host: 'gql.reddit.com', category: 'reddit-graphql' },
    { host: 'gateway.reddit.com', category: 'reddit-gateway' },
    { host: 'oauth.reddit.com', category: 'reddit-api' },
  ];

  // ── Blacklist Filtering Strategy ────────────────────────────────────
  // NEW APPROACH: Allow ALL requests on target sites EXCEPT known noise
  // This ensures we capture posts, comments, individual post clicks, analytics, etc.

  // Endpoints to ALWAYS skip (noise reduction)
  const SKIP_ENDPOINTS = [
    // Reddit noise
    '/svc/shreddit/events',           // Analytics pings (just "OK")
    '/svc/shreddit/header-action',    // UI badges
    '/svc/shreddit/partial/',         // UI partials (HTML)
    '/svc/shreddit/token',            // Auth token refresh
    '/svc/shreddit/reddit-chat',      // Chat widget
    '/svc/shreddit/user-drawer',      // User avatar
    '/svc/shreddit/devvit',           // Gaming widgets
    '/svc/shreddit/update-recaptcha', // Captcha
    '/svc/shreddit/styling',          // CSS/styling
    '/svc/shreddit/left-nav',         // Navigation HTML
    '/svc/shreddit/right-sidebar',    // Sidebar widgets
    // Twitter/X noise
    '/1.1/jot/',                      // Analytics
    '/1.1/live_pipeline/',            // Real-time updates
    // Generic noise (images and assets)
    '.jpg', '.png', '.gif', '.webp',  // Images
    '.css', '.woff', '.ttf',          // Assets
  ];

  /**
   * Domain-based blacklist filtering
   * Allows ALL requests on target sites EXCEPT known noise
   */
  function shouldIntercept(url) {
    try {
      const urlObj = new URL(url, location.origin);

      // Skip known noise endpoints
      if (SKIP_ENDPOINTS.some(endpoint => urlObj.pathname.includes(endpoint))) {
        return false;
      }

      // Allow ALL API requests on target sites
      const hostname = location.hostname;
      if (hostname.includes('reddit.com')) return true;
      if (hostname.includes('onlyfans.com')) return true;
      if (hostname.includes('x.com') || hostname.includes('twitter.com')) return true;

      return false;
    } catch (_) {
      return false;
    }
  }

  // ── Smart Data Parsers (Backend-Ready Format) ───────────────────────
  function parseRedditPost(body, pathname) {
    try {
      // 1. HTML feed (server-side rendered) 
      if (typeof body === 'string' && body.includes('shreddit-post')) {
        const postMatches = body.match(/data-post-id="(t3_[^"]+)"/g) || [];
        const posts = postMatches.map(match => {
          const id = match.match(/t3_[^"]+/)[0];
          return { postId: id, platform: 'reddit', viewedAt: new Date().toISOString() };
        });
        return posts.length > 0 ? { type: 'post_views', posts } : null;
      }

      // 2. JSON API response (old Reddit API)
      if (body && typeof body === 'object') {
        // Reddit listings (api/v1/* endpoints)
        if (body.data && Array.isArray(body.data.children)) {
          const posts = body.data.children
            .filter(child => child.kind === 't3')  // t3 = post
            .map(child => ({
              postId: child.data.id,
              title: child.data.title,
              author: child.data.author,
              subreddit: child.data.subreddit,
              score: child.data.score,
              commentCount: child.data.num_comments,
              platform: 'reddit',
              viewedAt: new Date().toISOString(),
            }));
          return posts.length > 0 ? { type: 'post_views', posts } : null;
        }

        // Single post detail
        if (body.data && body.data.id && body.kind === 't3') {
          return {
            type: 'post_detail',
            postId: body.data.id,
            title: body.data.title,
            author: body.data.author,
            subreddit: body.data.subreddit,
            score: body.data.score,
            commentCount: body.data.num_comments,
            platform: 'reddit',
            viewedAt: new Date().toISOString(),
          };
        }

        // GraphQL post data
        if (body.data && body.data.post) {
          const post = body.data.post;
          return {
            type: 'post_detail',
            postId: post.id,
            title: post.title,
            author: post.author?.name,
            subreddit: post.subreddit?.name,
            score: post.score,
            commentCount: post.numComments,
            platform: 'reddit',
            viewedAt: new Date().toISOString(),
          };
        }
      }
    } catch (e) { /* Parsing failed, return null */ }
    return null;
  }

  function parseTwitterPost(body, pathname) {
    try {
      // X/Twitter GraphQL responses
      if (body.data && body.data.threaded_conversation_with_injections_v2) {
        const instructions = body.data.threaded_conversation_with_injections_v2.instructions;
        const posts = [];

        instructions.forEach(inst => {
          if (inst.entries) {
            inst.entries.forEach(entry => {
              const tweet = entry.content?.itemContent?.tweet_results?.result;
              if (tweet && tweet.legacy) {
                posts.push({
                  postId: tweet.rest_id,
                  text: tweet.legacy.full_text?.substring(0, 100),
                  author: tweet.core?.user_results?.result?.legacy?.screen_name,
                  likes: tweet.legacy.favorite_count,
                  retweets: tweet.legacy.retweet_count,
                  replies: tweet.legacy.reply_count,
                  platform: 'twitter',
                  viewedAt: new Date().toISOString(),
                });
              }
            });
          }
        });

        return posts.length > 0 ? { type: 'post_views', posts } : null;
      }
    } catch (e) { /* Parsing failed */ }
    return null;
  }

  function parseOnlyFansPost(body, pathname) {
    try {
      // OnlyFans returns posts as arrays
      if (Array.isArray(body)) {
        const posts = body
          .filter(item => item && item.id)  // Valid posts have IDs
          .map(post => ({
            postId: post.id.toString(),
            author: post.author?.username || post.author?.name,
            authorId: post.author?.id,
            mediaCount: post.media?.length || 0,
            mediaTypes: post.media?.map(m => m.type) || [],
            text: post.text?.substring(0, 100),
            price: post.price || 0,
            isLocked: post.canPurchase || false,
            likesCount: post.likesCount || 0,
            commentsCount: post.commentsCount || 0,
            tipsAmount: post.tipsAmount || 0,
            platform: 'onlyfans',
            viewedAt: new Date().toISOString(),
          }));
        return posts.length > 0 ? { type: 'post_views', posts } : null;
      }

      // Single post response
      if (body && body.id && body.author) {
        return {
          type: 'post_detail',
          postId: body.id.toString(),
          author: body.author.username || body.author.name,
          authorId: body.author.id,
          mediaCount: body.media?.length || 0,
          mediaTypes: body.media?.map(m => m.type) || [],
          text: body.text,
          price: body.price || 0,
          platform: 'onlyfans',
          viewedAt: new Date().toISOString(),
        };
      }
    } catch (e) { /* Parsing failed */ }
    return null;
  }

  function parseOnlyFansAnalytics(body, pathname) {
    try {
      // Statistics endpoint
      if (body && (body.totalEarnings || body.subscribersCount || body.revenue)) {
        return {
          type: 'analytics',
          platform: 'onlyfans',
          metrics: {
            totalEarnings: body.totalEarnings || body.revenue || 0,
            subscribersCount: body.subscribersCount || body.subscribers || 0,
            activeSubscribers: body.activeSubscribers || 0,
            totalViews: body.totalViews || 0,
            totalLikes: body.totalLikes || 0,
            totalTips: body.totalTips || 0,
          },
          period: body.period || 'all-time',
          collectedAt: new Date().toISOString(),
        };
      }

      // Earnings endpoint
      if (pathname.includes('/earnings') && body) {
        return {
          type: 'analytics',
          platform: 'onlyfans',
          dataType: 'earnings',
          earnings: body,
          collectedAt: new Date().toISOString(),
        };
      }
    } catch (e) { /* Parsing failed */ }
    return null;
  }

  function parseOnlyFansPostStatistics(body, pathname) {
    try {
      // Individual post statistics endpoint: /api2/v2/posts/{id}/stats
      if (body && (body.likeCount !== undefined || body.lookCount !== undefined)) {
        // Extract post ID from pathname
        const postIdMatch = pathname.match(/\/posts\/(\d+)\/stats/);
        const postId = postIdMatch ? postIdMatch[1] : 'unknown';

        // Calculate totals from chart data
        const sumChart = (chart) => {
          if (!chart || !Array.isArray(chart)) return 0;
          return chart.reduce((sum, item) => sum + (item.count || 0), 0);
        };

        return {
          type: 'post_statistics',
          postId: postId,
          platform: 'onlyfans',

          // Engagement metrics
          engagement: {
            likes: body.likeCount || 0,
            comments: body.commentCount || 0,
            favorites: sumChart(body.favoriteChart),
            likeTimeline: body.likeChart,
            commentTimeline: body.commentChart,
          },

          // View/reach metrics
          views: {
            total: body.lookCount || 0,
            unique: body.uniqueLookCount || 0,
            avgDuration: body.lookDurationAverage || 0,
            totalDuration: body.lookDuration || 0,
            viewTimeline: body.lookChart,
            uniqueTimeline: body.uniqueLookChart,
          },

          // Revenue metrics
          revenue: {
            purchases: body.purchasedCount || 0,
            purchaseRevenue: body.purchasedSumm || 0,
            tips: body.tipCount || 0,
            tipRevenue: body.tipSum || 0,
            purchaseTimeline: body.purchasesChart,
            tipTimeline: body.tipChart,
            tipRevenueTimeline: body.tipSumChart,
          },

          // Video-specific metrics (if applicable)
          video: body.hasVideo ? {
            hasAudio: body.hasAudio,
            plays: body.videoPlayCount || 0,
            avgPlayDuration: body.videoPlayDurationAverage || 0,
            totalPlayDuration: body.videoPlayDuration || 0,
          } : null,

          // Calculated performance metrics
          performance: {
            engagementRate: body.lookCount > 0
              ? ((body.likeCount + body.commentCount) / body.lookCount * 100).toFixed(2) + '%'
              : '0%',
            conversionRate: body.lookCount > 0
              ? (body.purchasedCount / body.lookCount * 100).toFixed(2) + '%'
              : '0%',
            revenuePerView: body.lookCount > 0
              ? ((body.purchasedSumm + body.tipSum) / body.lookCount).toFixed(2)
              : 0,
            revenuePerPurchase: body.purchasedCount > 0
              ? (body.purchasedSumm / body.purchasedCount).toFixed(2)
              : 0,
          },

          metadata: {
            hasStats: body.hasStats,
            isAvailable: body.isAvailable,
            hasVideo: body.hasVideo,
            hasAudio: body.hasAudio,
          },

          collectedAt: new Date().toISOString(),
        };
      }
    } catch (e) {
      console.error('[myFans] Post stats parsing error:', e);
    }
    return null;
  }

  function parseAnalytics(body, category) {
    try {
      // OnlyFans analytics
      if (category === 'analytics' && body) {
        return {
          type: 'analytics',
          platform: 'onlyfans',
          metrics: {
            views: body.views || body.totalViews,
            likes: body.likes || body.likesCount,
            earnings: body.earnings || body.total,
            subscribers: body.subscribers || body.subscribersCount,
          },
          collectedAt: new Date().toISOString(),
        };
      }

      // Reddit analytics (from user profile)
      if (category === 'reddit-profile' && body.karma) {
        return {
          type: 'analytics',
          platform: 'reddit',
          metrics: {
            postKarma: body.karma.post,
            commentKarma: body.karma.comment,
            totalKarma: body.karma.total,
          },
          collectedAt: new Date().toISOString(),
        };
      }
    } catch (e) { /* Parsing failed */ }
    return null;
  }

  function matchURL(url) {
    // First check if we should even intercept this
    if (!shouldIntercept(url)) return null;

    try {
      const urlObj = new URL(url, location.origin);
      // Check cross-origin hosts (Reddit GraphQL, gateway, etc.)
      for (const { host, category } of CROSS_ORIGIN_PATTERNS) {
        if (urlObj.hostname === host) return category;
      }
      // Check pathname patterns
      for (const { pattern, category } of PATTERNS) {
        if (urlObj.pathname.includes(pattern)) return category;
      }
    } catch (_) { /* ignore malformed URLs */ }
    return null;
  }

  function buildPayload(method, url, status, body, via) {
    let parsed;
    try {
      parsed = typeof body === 'string' ? JSON.parse(body) : body;
    } catch (_) {
      parsed = body;
    }

    const urlObj = new URL(url, location.origin);
    const sizeBytes = typeof body === 'string'
      ? new Blob([body]).size
      : JSON.stringify(parsed).length;

    const category = matchURL(url);

    // ── Smart Data Extraction (Backend-Ready) ───────────────────────────
    let extractedData = null;

    // Reddit posts and comments
    if (category === 'reddit-feed' || category === 'reddit-graphql' || category.includes('reddit')) {
      extractedData = parseRedditPost(parsed, urlObj.pathname);
      if (!extractedData && category === 'reddit-profile') {
        extractedData = parseAnalytics(parsed, category);
      }
    }
    // Twitter/X  
    else if (category.includes('twitter') || category.includes('x-')) {
      extractedData = parseTwitterPost(parsed, urlObj.pathname);
    }
    // OnlyFans individual post statistics
    else if (urlObj.pathname.includes('/posts/') && urlObj.pathname.includes('/stats')) {
      extractedData = parseOnlyFansPostStatistics(parsed, urlObj.pathname);
    }
    // OnlyFans posts list/feed
    else if (category.includes('posts') || urlObj.pathname.includes('/api2/v2/posts')) {
      extractedData = parseOnlyFansPost(parsed, urlObj.pathname);
    }
    // OnlyFans analytics/earnings/statistics
    else if (category === 'statistics' || category === 'earnings' ||
      category === 'analytics' || urlObj.pathname.includes('/statistics') ||
      urlObj.pathname.includes('/earnings')) {
      extractedData = parseOnlyFansAnalytics(parsed, urlObj.pathname);
    }

    return {
      timestamp: new Date().toISOString(),
      method: method.toUpperCase(),
      url: urlObj.href,
      category: category,
      pathname: urlObj.pathname,
      queryParams: urlObj.search,
      status: status,
      responseBody: parsed,
      interceptedVia: via,
      responseSizeBytes: sizeBytes,
      extractedData: extractedData,  // Backend-ready parsed data
    };
  }

  function send(payload) {
    window.postMessage({ type: MSG_TYPE, payload }, '*');
  }

  // ── Rate Limiting Helper ────────────────────────────────────────────
  async function applyRateLimit() {
    if (!RATE_LIMIT_CONFIG.enabled) return;

    const now = Date.now();
    const timeSinceLastRequest = now - lastRequestTime;
    const randomDelay = RATE_LIMIT_CONFIG.minDelay +
      Math.random() * (RATE_LIMIT_CONFIG.maxDelay - RATE_LIMIT_CONFIG.minDelay);

    if (timeSinceLastRequest < randomDelay) {
      await new Promise(resolve =>
        setTimeout(resolve, randomDelay - timeSinceLastRequest)
      );
    }

    lastRequestTime = Date.now();
  }

  // ── Patch fetch ─────────────────────────────────────────────────────
  const origFetch = window.fetch;

  window.fetch = async function (...args) {
    const request = args[0];
    const url = typeof request === 'string' ? request : (request.url || '');
    const method = (args[1] && args[1].method) || (request.method) || 'GET';

    // Apply rate limiting before making request
    if (matchURL(url)) {
      await applyRateLimit();
    }

    const response = await origFetch.apply(this, args);

    if (matchURL(url)) {
      try {
        const clone = response.clone();
        clone.text().then(text => {
          send(buildPayload(method, url, clone.status, text, 'fetch'));
        });
      } catch (_) { /* never break the page */ }
    }

    return response;
  };

  // ── Patch XMLHttpRequest ────────────────────────────────────────────
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this._myfans_method = method;
    this._myfans_url = url;
    return origOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    const url = this._myfans_url || '';
    const method = this._myfans_method || 'GET';

    if (matchURL(url)) {
      this.addEventListener('load', function () {
        try {
          send(buildPayload(method, url, this.status, this.responseText, 'xhr'));
        } catch (_) { /* never break the page */ }
      });
    }

    return origSend.apply(this, args);
  };

  console.log('[MyFans] Interceptor injected — monitoring API calls on', location.hostname);
})();
