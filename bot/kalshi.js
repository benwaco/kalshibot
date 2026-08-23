const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const N = require('./kalshi-normalize');

function buildSigningMessage(timestampMs, method, apiPath) {
  return `${timestampMs}${method.toUpperCase()}${apiPath.split('?')[0]}`;
}

class KalshiClient {
  constructor(config, state) {
    this.config = config;
    this.state = state;
    this.privateKeyPem = null;
    this.baseUrl = (config.KALSHI_API_BASE || 'https://external-api.kalshi.com').replace(/\/$/, '').replace(/\/trade-api\/v2$/, '');
  }

  loadPrivateKey() {
    if (!this.privateKeyPem) {
      // Support base64-encoded key from env var (for Vercel/serverless)
      if (process.env.KALSHI_PRIVATE_KEY_BASE64) {
        this.privateKeyPem = Buffer.from(process.env.KALSHI_PRIVATE_KEY_BASE64, 'base64').toString('utf8');
      } else {
        const keyPath = this.config.KALSHI_PRIVATE_KEY_PATH || './kalshi_private_key.pem';
        if (!fs.existsSync(keyPath)) {
          throw new Error(`Private key not found: ${keyPath}. Set KALSHI_PRIVATE_KEY_BASE64 env var for serverless deployments.`);
        }
        this.privateKeyPem = fs.readFileSync(keyPath, 'utf8');
      }
    }
    return this.privateKeyPem;
  }

  generateAuth(method, apiPath) {
    const pem = this.loadPrivateKey();
    const timestampMs = Date.now().toString();
    const message = buildSigningMessage(timestampMs, method, apiPath);

    const sign = crypto.createSign('RSA-SHA256');
    sign.update(message);
    sign.end();

    const signature = sign.sign({
      key: pem,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    }, 'base64');

    return {
      headers: {
        'Content-Type': 'application/json',
        'KALSHI-ACCESS-KEY': this.config.KALSHI_API_KEY,
        'KALSHI-ACCESS-SIGNATURE': signature,
        'KALSHI-ACCESS-TIMESTAMP': timestampMs,
      },
    };
  }

  async get(apiPath) {
    return this.request('GET', apiPath);
  }

  async post(apiPath, body) {
    return this.request('POST', apiPath, body);
  }

  async delete(apiPath) {
    return this.request('DELETE', apiPath);
  }

  async request(method, apiPath, body) {
    const auth = this.generateAuth(method, apiPath);
    try {
      return await axios({ method, url: `${this.baseUrl}${apiPath}`, data: body, ...auth, timeout: 8000 });
    } catch (error) {
      const data = error.response?.data || {};
      const detail = data.error || data;
      const code = detail.code || 'unknown';
      const message = detail.message || error.message;
      console.error(`[Kalshi] ${method} ${apiPath.split('?')[0]} failed: HTTP ${error.response?.status || 'network'} | code=${code} | message=${message}`);
      throw error;
    }
  }

  async fetchBalance() {
    try {
      const resp = await this.get('/trade-api/v2/portfolio/balance');
      const balance = N.normalizeBalance(resp.data);

      this.state.updateBalance(balance);
      this.state.updateKalshiConnection(true);
      return balance;
    } catch (error) {
      this.state.updateKalshiConnection(false);
      throw error;
    }
  }

  async discoverMarkets(seriesTicker) {
    const apiPath = `/trade-api/v2/markets?series_ticker=${seriesTicker}&limit=20&status=open`;
    const resp = await this.get(apiPath);
    return (resp.data.markets || []).map(N.normalizeMarket);
  }

  async fetchMarket(ticker) {
    try {
      const resp = await this.get(`/trade-api/v2/markets/${ticker}`);
      return N.normalizeMarket(resp.data.market);
    } catch (error) {
      if (error.response?.status === 404) return null;
      throw error;
    }
  }

  async placeOrder(orderData) {
    const resp = await this.post('/trade-api/v2/portfolio/events/orders', orderData);
    return N.normalizePlacement(resp.data.order || resp.data);
  }

  async getOrder(orderId) {
    const resp = await this.get(`/trade-api/v2/portfolio/orders/${encodeURIComponent(orderId)}`);
    return N.normalizeOrder(resp.data.order);
  }

  async cancelOrder(orderId) {
    const resp = await this.delete(`/trade-api/v2/portfolio/events/orders/${encodeURIComponent(orderId)}`);
    return resp.data;
  }

  // Fetch actual positions from Kalshi (for reconciliation on startup)
  async fetchPositions(seriesTicker) {
    try {
      // Fetch ALL unsettled positions (ticker filter requires exact market ticker, not series)
      const all = []; let cursor = '';
      do {
        const apiPath = `/trade-api/v2/portfolio/positions?settlement_status=unsettled&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const resp = await this.get(apiPath); all.push(...(resp.data.market_positions || [])); cursor = resp.data.cursor || '';
      } while (cursor);
      return all.map(N.normalizePosition).filter(p => p.ticker && (p.ticker === seriesTicker || p.ticker.startsWith(`${seriesTicker}-`)));
    } catch (error) {
      console.error('[Kalshi] Failed to fetch positions:', error.message);
      return [];
    }
  }

  // Sell existing position (for take-profit before settlement)
  buildOrder(intent) { return N.intentToV2(intent); }

  async sellPosition(ticker, side, count, priceDecimal) {
    return this.placeOrder(this.buildOrder({ ticker, action: 'sell', outcomeSide: side, count, priceDecimal,
      clientOrderId: `sell-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }));
  }
}

module.exports = KalshiClient;
module.exports.buildSigningMessage = buildSigningMessage;
